import type { EnvironmentId } from "@t3tools/contracts";
import * as MemoryService from "@vixi/memory/effect";
import {
  createPeerTransport,
  PEER_OBJECT_LIMIT,
  PEER_SYNC_ROUTE,
  servePeerSync,
  type PeerSyncReply,
  type SyncPeer,
  type SyncTransport,
} from "@vixi/memory/sync";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";

/**
 * Live memory sync between the user's own linked devices. Each server keeps a peer inbox of
 * sealed op-log segments; linked servers list, read and write it here with the link's session,
 * and its own sync engine reads it back. The vault key never crosses: a device without it stores
 * and forwards nothing it can read, and says so in its sync status.
 */

const LINKS_REFRESH = "1 minute";
const NO_STORE = { "cache-control": "no-store" };

class MemoryPeerSyncFailed extends Schema.TaggedError<MemoryPeerSyncFailed>()(
  "MemoryPeerSyncFailed",
  { cause: Schema.Defect() },
) {}

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * As `/mcp` admits a link: no browser origin, the link's own bearer, links not switched off by
 * policy. Memory is personal, so only a full-access link (one that already runs as this OS user,
 * which is how someone links their own machines) may carry it, even sealed.
 */
const admit = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const memory = yield* MemoryService.MemoryService;
  const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(client)) return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (client.value.access !== "full-access") return refusal(403, "memory_needs_full_access");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  if (memory.peerInbox === null) return refusal(404, "memory_sync_off");
  return { request, inbox: memory.peerInbox, linkExpiresAt: client.value.linkExpiresAt };
});

const toResponse = (reply: PeerSyncReply, linkExpiresAt: DateTime.Utc | undefined) => {
  const headers = {
    ...NO_STORE,
    ...(linkExpiresAt === undefined
      ? {}
      : { [McpInvocationContext.LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(linkExpiresAt) }),
  };
  if ("bytes" in reply) {
    return HttpServerResponse.uint8Array(reply.bytes, {
      status: reply.status,
      contentType: "application/octet-stream",
      headers,
    });
  }
  if ("json" in reply) {
    return HttpServerResponse.jsonUnsafe(reply.json, { status: reply.status, headers });
  }
  return HttpServerResponse.empty({ status: reply.status, headers });
};

const serve = Effect.fn("MemoryPeerSync.serve")(function* (path: "/list" | "/object") {
  const admitted = yield* admit;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { request, inbox, linkExpiresAt } = admitted;
  const contentLength = Number(request.headers["content-length"] ?? "0");
  const readBody = request.arrayBuffer.pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
    // Chunked uploads carry no content-length, so the reader itself is capped.
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(PEER_OBJECT_LIMIT)),
    Effect.orElseSucceed(() => null),
  );
  const context = yield* Effect.context<never>();
  const reply = yield* Effect.tryPromise({
    try: () =>
      servePeerSync(inbox, {
        method: request.method,
        path,
        query: new URL(request.url, "http://localhost").searchParams,
        contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
        body: () => Effect.runPromiseWith(context)(readBody),
      }),
    catch: (cause) => new MemoryPeerSyncFailed({ cause }),
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Memory peer sync request failed", { cause }).pipe(
        Effect.as({ status: 500, json: { error: "memory_sync_failed" } } as const),
      ),
    ),
  );
  return toResponse(reply, linkExpiresAt);
});

const routes = Layer.mergeAll(
  HttpRouter.add("GET", `${PEER_SYNC_ROUTE}/list`, serve("/list")),
  HttpRouter.add("GET", `${PEER_SYNC_ROUTE}/object`, serve("/object")),
  HttpRouter.add("PUT", `${PEER_SYNC_ROUTE}/object`, serve("/object")),
);

/**
 * Keeps one sync peer per full-access link from here. A peer that does not answer counts as
 * offline, not failed: its engine retries on its own interval and whenever a linked device
 * reaches this one.
 */
const syncLinkedPeers = Effect.gen(function* () {
  const memory = yield* MemoryService.MemoryService;
  const links = yield* PeerLinks.PeerLinks;
  if (memory.peerInbox === null) return;
  const context = yield* Effect.context<never>();
  const run = Effect.runPromiseWith(context);
  const peers = new Map<EnvironmentId, { readonly label: string; readonly peer: SyncPeer }>();

  const transportFor = (environmentId: EnvironmentId, label: string): SyncTransport =>
    createPeerTransport({
      label,
      connect: () =>
        run(
          links.resolve(environmentId).pipe(
            Effect.map((resolved) => ({ url: resolved.url, token: resolved.token })),
            Effect.catchTags({
              PeerLinkError: (error) =>
                error.reason === "unreachable" ? Effect.succeed(null) : Effect.fail(error),
            }),
          ),
        ),
      // A peer renews a link each time it is used, and says when it now ends.
      onReply: (response) => {
        const renewed = DateTime.make(
          response.headers.get(McpInvocationContext.LINK_EXPIRES_AT_HEADER) ?? "",
        );
        if (Option.isSome(renewed)) void run(links.recordExpiry(environmentId, renewed.value));
      },
    });

  const refresh = Effect.gen(function* () {
    const names = links.disabled === undefined ? yield* links.names : [];
    const wanted = new Set<EnvironmentId>();
    for (const { environmentId, label } of names) {
      const link = yield* links.get(environmentId);
      if (Option.isNone(link) || link.value.access !== "full-access") continue;
      wanted.add(environmentId);
      if (peers.get(environmentId)?.label === label) continue;
      peers.set(environmentId, {
        label,
        peer: { id: environmentId, transport: transportFor(environmentId, label) },
      });
    }
    for (const environmentId of peers.keys()) {
      if (!wanted.has(environmentId)) peers.delete(environmentId);
    }
    yield* memory.setSyncPeers([...peers.values()].map((entry) => entry.peer));
  });

  yield* Effect.forkScoped(
    refresh.pipe(
      Effect.catchCause((cause) => Effect.logDebug("Memory peer list refresh failed", { cause })),
      Effect.repeat(Schedule.spaced(LINKS_REFRESH)),
    ),
  );
});

export const layer = Layer.merge(routes, Layer.effectDiscard(syncLinkedPeers));
