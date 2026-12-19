/**
 * Live sync between paired devices: each one serves its peer inbox (an opaque segment store) to
 * the devices linked to it, and syncs with theirs. Segments arrive and leave sealed with the vault
 * key, which never crosses this channel; the host authenticates both ends with its own link trust.
 */
import { isSyncObjectKey, SyncOfflineError } from "./engine.ts";
import type { SyncObjectInfo, SyncTransport } from "./types.ts";

/** Where a host serves its peer inbox, relative to its origin. */
export const PEER_SYNC_ROUTE = "/api/links/memory";
/** A full segment of short ops is well under this; anything bigger is not a segment. */
export const PEER_OBJECT_LIMIT = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const ENDPOINT_REUSE_MS = 60_000;

export interface PeerEndpoint {
  /** The peer's origin, already verified by the host to answer as that peer. */
  readonly url: string;
  /** The link's bearer token at the peer. */
  readonly token: string;
}

export interface PeerTransportOptions {
  /** The peer's name, for status. */
  readonly label: string;
  /** Where the peer answers now; null when it is offline. Throws only for a broken link. */
  readonly connect: () => Promise<PeerEndpoint | null>;
  /** Every reply from the peer, e.g. to record a renewed link expiry. */
  readonly onReply?: ((response: Response) => void) | undefined;
  readonly fetch?: typeof fetch | undefined;
}

const refusal = async (response: Response) => {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? ` (${body.error})` : "";
};

export const createPeerTransport = (options: PeerTransportOptions): SyncTransport => {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  let endpoint: { readonly value: PeerEndpoint; readonly at: number } | null = null;

  const request = async (path: string, init: RequestInit = {}): Promise<Response> => {
    if (endpoint === null || Date.now() - endpoint.at > ENDPOINT_REUSE_MS) {
      const value = await options.connect();
      if (value === null) throw new SyncOfflineError(`${options.label} is offline`);
      endpoint = { value, at: Date.now() };
    }
    const { url, token } = endpoint.value;
    let response: Response;
    try {
      response = await doFetch(`${url.replace(/\/+$/, "")}${PEER_SYNC_ROUTE}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (cause) {
      endpoint = null;
      throw new SyncOfflineError(`${options.label} did not answer`, { cause });
    }
    options.onReply?.(response);
    // A tunnel or proxy answering for a peer that is down or restarting.
    if (response.status >= 500) {
      endpoint = null;
      throw new SyncOfflineError(`${options.label} answered HTTP ${response.status}`);
    }
    if (response.status === 401 || response.status === 403) {
      endpoint = null;
      throw new Error(
        `${options.label} refused memory sync: HTTP ${response.status}${await refusal(response)}`,
      );
    }
    return response;
  };

  const objectPath = (key: string) => {
    if (!isSyncObjectKey(key)) throw new Error(`Invalid sync object key ${JSON.stringify(key)}`);
    return `/object?key=${encodeURIComponent(key)}`;
  };

  return {
    kind: "peer",
    label: options.label,
    list: async (prefix) => {
      const response = await request(`/list?prefix=${encodeURIComponent(prefix)}`);
      // A peer from before live sync has no such route: nothing to sync with it yet.
      if (response.status === 404) {
        throw new SyncOfflineError(`${options.label} does not offer memory sync`);
      }
      if (!response.ok) throw new Error(`list failed: HTTP ${response.status}`);
      const body: unknown = await response.json();
      if (!Array.isArray(body)) throw new Error("list did not return an array");
      return body.flatMap((item: unknown): Array<SyncObjectInfo> => {
        if (typeof item !== "object" || item === null) return [];
        const entry = item as Record<string, unknown>;
        if (typeof entry.key !== "string" || !entry.key.startsWith(prefix)) return [];
        return [
          {
            key: entry.key,
            size: typeof entry.size === "number" ? entry.size : 0,
            modifiedAt: typeof entry.modifiedAt === "number" ? entry.modifiedAt : null,
          },
        ];
      });
    },
    get: async (key) => {
      const response = await request(objectPath(key));
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`get ${key} failed: HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    put: async (key, body) => {
      const response = await request(objectPath(key), {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array(body),
      });
      if (!response.ok) throw new Error(`put ${key} failed: HTTP ${response.status}`);
    },
  };
};

export interface PeerSyncRequest {
  readonly method: string;
  /** The path after `PEER_SYNC_ROUTE`, e.g. `/list`. */
  readonly path: string;
  readonly query: URLSearchParams;
  readonly contentLength?: number | undefined;
  readonly body: () => Promise<Uint8Array | null>;
}

export type PeerSyncReply =
  | { readonly status: number; readonly json: unknown }
  | { readonly status: number; readonly bytes: Uint8Array }
  | { readonly status: 204 };

const PREFIX = /^(?:(?:ops|devices)\/(?:[A-Za-z0-9_.-]+\/)?)?$/;

/**
 * The serving side, after the host has authenticated the link: list, read and write opaque
 * segment objects in `inbox`. Only sync object names are accepted, so a peer cannot leave
 * anything else on this disk.
 */
export const servePeerSync = async (
  inbox: SyncTransport,
  request: PeerSyncRequest,
): Promise<PeerSyncReply> => {
  if (request.path === "/list") {
    if (request.method !== "GET") return { status: 405, json: { error: "method_not_allowed" } };
    const prefix = request.query.get("prefix") ?? "";
    if (!PREFIX.test(prefix)) return { status: 400, json: { error: "invalid_prefix" } };
    const items = await inbox.list(prefix);
    return { status: 200, json: items.filter((item) => isSyncObjectKey(item.key)) };
  }
  if (request.path !== "/object") return { status: 404, json: { error: "unknown_route" } };
  const key = request.query.get("key") ?? "";
  if (!isSyncObjectKey(key)) return { status: 400, json: { error: "invalid_key" } };
  if (request.method === "GET") {
    const body = await inbox.get(key);
    return body === null
      ? { status: 404, json: { error: "not_found" } }
      : { status: 200, bytes: body };
  }
  if (request.method !== "PUT") return { status: 405, json: { error: "method_not_allowed" } };
  if ((request.contentLength ?? 0) > PEER_OBJECT_LIMIT) {
    return { status: 413, json: { error: "too_large" } };
  }
  const body = await request.body();
  if (body === null || body.byteLength > PEER_OBJECT_LIMIT) {
    return { status: 413, json: { error: "too_large" } };
  }
  await inbox.put(key, body);
  return { status: 204 };
};
