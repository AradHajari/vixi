// oxlint-disable effecttsgo/node-builtin-import -- the daemon is a detached Node child found through module resolution.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";

import {
  type ComputerAuditEntry,
  type ComputerConsentRequest,
  type ComputerConsentScope,
  ComputerError,
  type ComputerHost,
  type ComputerStatus,
  type ComputerStreamFrame,
  type EnvironmentId,
} from "@t3tools/contracts";
import { connectDaemon, type DaemonCall, type DaemonClient } from "@vixi/computer-use/client";
import { serve as serveDaemon } from "@vixi/computer-use/daemon";
import type {
  ComputerToolName,
  DaemonEvent,
  HealthReport,
  SetupAction,
  ToolOutcome,
} from "@vixi/computer-use/protocol";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";

export const LOCAL_COMPUTER_ID = "local";

const mentions = (value: unknown, needle: string): boolean =>
  typeof value === "string"
    ? value.toLowerCase().includes(needle)
    : Array.isArray(value)
      ? value.some((entry) => mentions(entry, needle))
      : typeof value === "object" && value !== null
        ? Object.values(value).some((entry) => mentions(entry, needle))
        : false;

/** Opens a connection to this machine's `vixi-computer serve` daemon. Tests pass a fake. */
export class DaemonConnector extends Context.Service<
  DaemonConnector,
  { readonly connect: Effect.Effect<DaemonClient, ComputerError> }
>()("t3/computer/ComputerService/DaemonConnector") {}

/** Other environments' computers, reached through peer links. Tests pass a fake. */
export class ComputerPeers extends Context.Service<
  ComputerPeers,
  {
    readonly hosts: Effect.Effect<ReadonlyArray<ComputerHost>>;
    readonly callTool: (
      computerId: string,
      name: ComputerToolName,
      args: Record<string, unknown>,
      threadId: string,
    ) => Effect.Effect<ToolOutcome, ComputerError>;
  }
>()("t3/computer/ComputerService/ComputerPeers") {}

const ComputerSettingsFile = Schema.Struct({
  enabled: Schema.Boolean,
  defaultComputerId: Schema.optional(Schema.String),
});
type ComputerSettingsFile = typeof ComputerSettingsFile.Type;
const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(ComputerSettingsFile));
const encodeSettings = Schema.encodeSync(Schema.fromJsonString(ComputerSettingsFile));

export interface CallToolOptions {
  readonly threadId: string;
  readonly computerId?: string | undefined;
  readonly label?: string | undefined;
  readonly autoApprove?: boolean | undefined;
}

export class ComputerService extends Context.Service<
  ComputerService,
  {
    readonly status: Effect.Effect<ComputerStatus>;
    readonly enabled: Effect.Effect<boolean>;
    readonly updateSettings: (input: {
      readonly enabled?: boolean | undefined;
      readonly defaultComputerId?: string | undefined;
      readonly revokeApps?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<ComputerStatus, ComputerError>;
    /** Runs a tool on the chosen computer; never moves to another one on its own. */
    readonly callTool: (
      name: ComputerToolName,
      args: Record<string, unknown>,
      options: CallToolOptions,
    ) => Effect.Effect<ToolOutcome, ComputerError>;
    readonly consent: SubscriptionRef.SubscriptionRef<ReadonlyArray<ComputerConsentRequest>>;
    readonly respondConsent: (
      requestId: string,
      scope: ComputerConsentScope,
    ) => Effect.Effect<void, ComputerError>;
    readonly waitForConsent: (requestId: string) => Effect.Effect<boolean>;
    readonly isLocalTarget: (computerId?: string | undefined) => Effect.Effect<boolean>;
    readonly stop: (input: {
      readonly threadId?: string | undefined;
      readonly computerId?: string | undefined;
    }) => Effect.Effect<void, ComputerError>;
    readonly auditTail: (
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<ComputerAuditEntry>, ComputerError>;
    /** One daemon stream per window, shared by every viewer; it ends when the last one leaves. */
    readonly streamWindow: (input: {
      readonly computerId: string;
      readonly windowId: number;
      readonly maxFps?: number | undefined;
    }) => Stream.Stream<ComputerStreamFrame, ComputerError>;
  }
>()("t3/computer/ComputerService") {}

const unavailable = (detail: string, cause?: unknown) =>
  new ComputerError({
    reason: "unavailable",
    detail: cause instanceof Error ? `${detail}: ${cause.message}` : detail,
  });

const CONSENT_WAIT = "5 minutes";

function normalizeAuditEntry(raw: unknown): ComputerAuditEntry | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const entry = raw as Record<string, unknown>;
  const atRaw = entry.at;
  const at =
    typeof atRaw === "number" && Number.isFinite(atRaw)
      ? atRaw
      : typeof atRaw === "string"
        ? Date.parse(atRaw)
        : Number.NaN;
  if (!Number.isFinite(at)) return undefined;
  const threadId = typeof entry.threadId === "string" ? entry.threadId : "system";
  const tools = Array.isArray(entry.tools)
    ? entry.tools.filter((item): item is string => typeof item === "string").join(", ")
    : undefined;
  const type = typeof entry.type === "string" ? entry.type : "action";
  const action = typeof entry.action === "string" ? entry.action : undefined;
  const tool =
    typeof entry.tool === "string"
      ? entry.tool
      : tools
        ? `${type}:${tools}`
        : action
          ? `${type}:${action}`
          : type;
  const outcome =
    typeof entry.outcome === "string"
      ? entry.outcome
      : typeof entry.scope === "string"
        ? entry.scope
        : typeof entry.status === "string"
          ? entry.status
          : typeof entry.ok === "boolean"
            ? entry.ok
              ? "ok"
              : "error"
            : "ok";
  return {
    at,
    threadId,
    tool,
    ...(typeof entry.appId === "string" ? { appId: entry.appId } : {}),
    outcome,
  };
}

interface SharedStream {
  readonly streamId: string;
  readonly frames: PubSub.PubSub<ComputerStreamFrame>;
  viewers: number;
}

export const make = Effect.fn("ComputerService.make")(function* (settingsPath: string) {
  const connector = yield* DaemonConnector;
  const peers = yield* ComputerPeers;
  const fs = yield* FileSystem.FileSystem;

  const initial = (yield* fs.readFileString(settingsPath).pipe(Effect.option)).pipe(
    Option.flatMap(decodeSettings),
    Option.getOrElse((): ComputerSettingsFile => ({ enabled: false })),
  );
  const settings = yield* Ref.make(initial);
  const consent = yield* SubscriptionRef.make<ReadonlyArray<ComputerConsentRequest>>([]);
  const client = yield* Ref.make<Option.Option<DaemonClient>>(Option.none());
  const connectLock = yield* Semaphore.make(1);
  const streamLock = yield* Semaphore.make(1);
  const streams = new Map<number, SharedStream>();
  const frameStreams = new Map<string, SharedStream>();
  // A first frame can arrive in the same read as the `stream.subscribe` reply, before it is registered.
  const earlyFrames = new Map<string, ComputerStreamFrame>();
  const consentWaiters = new Map<string, Deferred.Deferred<boolean>>();
  const answeredConsents = new Set<string>();
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostPlatform = platform === "win32" || platform === "linux" ? platform : "darwin";
  // Daemon callbacks arrive outside any fiber.
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

  const resolveConsentWaiter = (requestId: string, answered: boolean) => {
    const waiter = consentWaiters.get(requestId);
    if (waiter) {
      consentWaiters.delete(requestId);
      runSync(Deferred.succeed(waiter, answered));
    }
  };

  const onEvent = (event: DaemonEvent) => {
    switch (event.event) {
      case "frame": {
        const { streamId, ...frame } = event.frame;
        const shared = frameStreams.get(streamId);
        if (shared) {
          runSync(PubSub.publish(shared.frames, frame));
        } else {
          if (earlyFrames.size >= 8) earlyFrames.clear();
          earlyFrames.set(streamId, frame);
        }
        return;
      }
      case "consent": {
        const { device: _device, ...request } = event.request;
        runSync(
          SubscriptionRef.update(consent, (pending) => [
            ...pending.filter((entry) => entry.requestId !== request.requestId),
            { ...request, computerId: LOCAL_COMPUTER_ID },
          ]),
        );
        return;
      }
      case "stream.ended": {
        const shared = frameStreams.get(event.streamId);
        if (shared) runSync(PubSub.shutdown(shared.frames));
        return;
      }
    }
  };

  const daemon = connectLock.withPermits(1)(
    Effect.gen(function* () {
      const existing = yield* Ref.get(client);
      if (Option.isSome(existing)) return existing.value;
      const connected = yield* connector.connect;
      connected.onEvent(onEvent);
      connected.onClose(() => {
        runSync(Ref.set(client, Option.none()));
        for (const shared of frameStreams.values()) runSync(PubSub.shutdown(shared.frames));
        frameStreams.clear();
        streams.clear();
        for (const [id, waiter] of consentWaiters) {
          consentWaiters.delete(id);
          runSync(Deferred.succeed(waiter, false));
        }
      });
      yield* Ref.set(client, Option.some(connected));
      return connected;
    }),
  );

  const request = (call: DaemonCall) =>
    daemon.pipe(
      Effect.flatMap((connected) =>
        Effect.tryPromise({
          try: () => connected.request(call),
          catch: (cause) =>
            new ComputerError({
              reason: "failed",
              detail: cause instanceof Error ? cause.message : String(cause),
            }),
        }),
      ),
    );

  const localHost = Effect.gen(function* () {
    const health = (yield* request({ method: "health" })) as HealthReport & {
      readonly actions?: ReadonlyArray<SetupAction>;
    };
    return {
      computerId: LOCAL_COMPUTER_ID,
      label: "This computer",
      platform: health.platform,
      local: true,
      reachable: true,
      ready: health.ok,
      missing: health.missing,
      actions: health.actions ?? [],
      ...(health.driverVersion === undefined ? {} : { driverVersion: health.driverVersion }),
    } satisfies ComputerHost;
  }).pipe(
    Effect.orElseSucceed((): ComputerHost => ({
      computerId: LOCAL_COMPUTER_ID,
      label: "This computer",
      platform: hostPlatform,
      local: true,
      reachable: false,
      ready: false,
      missing: ["driver"],
      actions: [],
    })),
  );

  const allowedApps = request({ method: "grants.list" }).pipe(
    Effect.map((result) =>
      Array.isArray(result)
        ? result.filter((entry): entry is string => typeof entry === "string")
        : [],
    ),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );

  const status = Effect.gen(function* () {
    const current = yield* Ref.get(settings);
    const existingClient = yield* Ref.get(client);
    // Avoid spawning the daemon or probing peers on every chat mount while computer use is off.
    if (!current.enabled && Option.isNone(existingClient)) {
      return {
        enabled: false,
        ...(current.defaultComputerId === undefined
          ? {}
          : { defaultComputerId: current.defaultComputerId }),
        computers: [
          {
            computerId: LOCAL_COMPUTER_ID,
            label: "This computer",
            platform: hostPlatform,
            local: true,
            reachable: false,
            ready: false,
            missing: [],
            actions: [],
          },
        ],
        allowedApps: [],
      } satisfies ComputerStatus;
    }
    const [local, grants, remote] = yield* Effect.all([localHost, allowedApps, peers.hosts], {
      concurrency: 3,
    });
    return {
      enabled: current.enabled,
      ...(current.defaultComputerId === undefined
        ? {}
        : { defaultComputerId: current.defaultComputerId }),
      computers: [local, ...remote],
      allowedApps: grants,
    } satisfies ComputerStatus;
  }).pipe(Effect.withSpan("ComputerService.status"));

  const callOn = (
    computerId: string,
    name: ComputerToolName,
    args: Record<string, unknown>,
    options: CallToolOptions,
  ): Effect.Effect<ToolOutcome, ComputerError> =>
    computerId === LOCAL_COMPUTER_ID
      ? request({
          method: "tool.call",
          params: {
            name,
            args,
            caller: {
              threadId: options.threadId,
              ...(options.label === undefined ? {} : { label: options.label }),
              ...(options.autoApprove === undefined ? {} : { autoApprove: options.autoApprove }),
            },
          },
        }).pipe(Effect.map((result) => result as ToolOutcome))
      : peers.callTool(computerId, name, args, options.threadId);

  const hasApp = (outcome: ToolOutcome, appId: string) =>
    outcome.status === "ok" && mentions(outcome.result, appId.toLowerCase());

  const callTool = Effect.fn("ComputerService.callTool")(function* (
    name: ComputerToolName,
    args: Record<string, unknown>,
    options: CallToolOptions,
  ) {
    const current = yield* Ref.get(settings);
    const target = options.computerId ?? current.defaultComputerId ?? LOCAL_COMPUTER_ID;
    const outcome = yield* callOn(target, name, args, options);
    if (outcome.status !== "not_found" || outcome.alternatives !== undefined) return outcome;
    // Offer the user's other computers, but leave switching to the agent and user.
    const others = (yield* status).computers.filter(
      (computer) => computer.computerId !== target && computer.reachable,
    );
    const appId =
      typeof args.appId === "string"
        ? args.appId
        : typeof args.app === "string"
          ? args.app
          : undefined;
    const alternatives = yield* Effect.forEach(
      others,
      (computer) =>
        appId === undefined
          ? Effect.succeed({ computer: computer.computerId, hasApp: false })
          : callOn(computer.computerId, "computer_list", {}, options).pipe(
              Effect.map((listed) => ({
                computer: computer.computerId,
                hasApp: hasApp(listed, appId),
              })),
              Effect.orElseSucceed(() => ({ computer: computer.computerId, hasApp: false })),
            ),
      { concurrency: "unbounded" },
    );
    return { ...outcome, alternatives } satisfies ToolOutcome;
  });

  const updateSettings: ComputerService["Service"]["updateSettings"] = Effect.fn(
    "ComputerService.updateSettings",
  )(function* (input) {
    const next = yield* Ref.updateAndGet(settings, (current) => ({
      enabled: input.enabled ?? current.enabled,
      ...(input.defaultComputerId === undefined
        ? current.defaultComputerId === undefined
          ? {}
          : { defaultComputerId: current.defaultComputerId }
        : input.defaultComputerId === ""
          ? {}
          : { defaultComputerId: input.defaultComputerId }),
    }));
    yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(settingsPath, encodeSettings(next))),
      Effect.mapError((cause) => new ComputerError({ reason: "failed", detail: cause.message })),
    );
    if (input.revokeApps && input.revokeApps.length > 0) {
      yield* callOn(
        LOCAL_COMPUTER_ID,
        "computer_session",
        { action: "revoke", appIds: input.revokeApps },
        { threadId: "settings" },
      );
    }
    if (!next.enabled) {
      yield* request({ method: "stop", params: {} }).pipe(Effect.ignore);
    }
    return yield* status;
  });

  const respondConsent = Effect.fn("ComputerService.respondConsent")(function* (
    requestId: string,
    scope: ComputerConsentScope,
  ) {
    yield* request({ method: "consent.respond", params: { requestId, scope } });
    yield* SubscriptionRef.update(consent, (pending) =>
      pending.filter((entry) => entry.requestId !== requestId),
    );
    if (answeredConsents.size >= 64) answeredConsents.clear();
    answeredConsents.add(requestId);
    resolveConsentWaiter(requestId, true);
  });

  const waitForConsent = Effect.fn("ComputerService.waitForConsent")(function* (requestId: string) {
    if (answeredConsents.delete(requestId)) return true;
    let waiter = consentWaiters.get(requestId);
    if (!waiter) {
      waiter = yield* Deferred.make<boolean>();
      consentWaiters.set(requestId, waiter);
    }
    return yield* Deferred.await(waiter).pipe(
      Effect.timeoutOption(CONSENT_WAIT),
      Effect.ensuring(
        Effect.sync(() => {
          if (consentWaiters.get(requestId) === waiter) consentWaiters.delete(requestId);
        }),
      ),
      Effect.map(Option.getOrElse(() => false)),
    );
  });

  const isLocalTarget = (computerId?: string | undefined) =>
    Ref.get(settings).pipe(
      Effect.map(
        (current) =>
          (computerId ?? current.defaultComputerId ?? LOCAL_COMPUTER_ID) === LOCAL_COMPUTER_ID,
      ),
    );

  const stop: ComputerService["Service"]["stop"] = Effect.fn("ComputerService.stop")(
    function* (input) {
      if (input.computerId !== undefined && input.computerId !== LOCAL_COMPUTER_ID) {
        yield* peers.callTool(
          input.computerId,
          "computer_session",
          { action: "stop" },
          input.threadId ?? "user",
        );
        return;
      }
      yield* request({
        method: "stop",
        params: input.threadId === undefined ? {} : { threadId: input.threadId },
      });
      if (input.threadId !== undefined) {
        const dropped = (yield* SubscriptionRef.get(consent)).filter(
          (entry) => entry.threadId === input.threadId,
        );
        yield* SubscriptionRef.update(consent, (pending) =>
          pending.filter((entry) => entry.threadId !== input.threadId),
        );
        for (const entry of dropped) resolveConsentWaiter(entry.requestId, false);
      }
    },
  );

  const auditTail = Effect.fn("ComputerService.auditTail")(function* (limit?: number) {
    const current = yield* Ref.get(settings);
    const existingClient = yield* Ref.get(client);
    if (!current.enabled && Option.isNone(existingClient)) return [];
    const result = yield* request({
      method: "audit.tail",
      params: limit === undefined ? {} : { limit },
    });
    return Array.isArray(result)
      ? result.flatMap((entry) => {
          const normalized = normalizeAuditEntry(entry);
          return normalized ? [normalized] : [];
        })
      : [];
  });

  const acquireViewer = (windowId: number, maxFps: number | undefined) =>
    streamLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = streams.get(windowId);
        if (existing) {
          existing.viewers += 1;
          return existing;
        }
        const result = (yield* request({
          method: "stream.subscribe",
          params: { windowId, ...(maxFps === undefined ? {} : { maxFps }) },
        })) as { readonly streamId: string };
        const shared: SharedStream = {
          streamId: result.streamId,
          // A viewer that joins late starts from the latest frame.
          frames: yield* PubSub.sliding<ComputerStreamFrame>({ capacity: 2, replay: 1 }),
          viewers: 1,
        };
        streams.set(windowId, shared);
        frameStreams.set(shared.streamId, shared);
        const early = earlyFrames.get(shared.streamId);
        if (early) {
          earlyFrames.delete(shared.streamId);
          yield* PubSub.publish(shared.frames, early);
        }
        return shared;
      }),
    );

  const releaseViewer = (windowId: number, shared: SharedStream) =>
    streamLock.withPermits(1)(
      Effect.gen(function* () {
        shared.viewers -= 1;
        if (shared.viewers > 0) return;
        if (streams.get(windowId) === shared) streams.delete(windowId);
        frameStreams.delete(shared.streamId);
        yield* PubSub.shutdown(shared.frames);
        yield* request({
          method: "stream.unsubscribe",
          params: { streamId: shared.streamId },
        }).pipe(Effect.ignore);
      }),
    );

  const streamWindow: ComputerService["Service"]["streamWindow"] = (input) =>
    input.computerId !== LOCAL_COMPUTER_ID
      ? Stream.fail(
          new ComputerError({
            reason: "unavailable",
            detail: "Live view of a linked environment's windows opens from that environment.",
          }),
        )
      : Stream.unwrap(
          Effect.gen(function* () {
            const shared = yield* Effect.acquireRelease(
              acquireViewer(input.windowId, input.maxFps),
              (shared) => releaseViewer(input.windowId, shared),
            );
            const subscription = yield* PubSub.subscribe(shared.frames);
            return Stream.fromSubscription(subscription).pipe(
              Stream.tap((frame) =>
                request({
                  method: "stream.ack",
                  params: { streamId: shared.streamId, seq: frame.seq },
                }).pipe(Effect.ignore),
              ),
            );
          }),
        ).pipe(Stream.scoped);

  return ComputerService.of({
    status,
    enabled: Ref.get(settings).pipe(Effect.map((current) => current.enabled)),
    updateSettings,
    callTool,
    consent,
    respondConsent,
    waitForConsent,
    isLocalTarget,
    stop,
    auditTail,
    streamWindow,
  });
});

export const consentStream = (
  service: ComputerService["Service"],
): Stream.Stream<ReadonlyArray<ComputerConsentRequest>> => SubscriptionRef.changes(service.consent);

/** Connects to a running daemon, or starts `vixi-computer serve` for the server's lifetime. */
export const layerDaemonConnector = Layer.effect(
  DaemonConnector,
  Effect.gen(function* () {
    const scope = yield* Scope.Scope;
    const spawnLock = yield* Semaphore.make(1);
    let spawned = false;
    const tryConnect = Effect.tryPromise({
      try: () => connectDaemon(),
      catch: (cause) => unavailable("The computer-use daemon is not running", cause),
    });
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const startDaemon = Effect.gen(function* () {
      if (spawned) return;
      const require = NodeModule.createRequire(import.meta.url);
      const pkgDir = yield* Effect.try({
        try: () => path.dirname(require.resolve("@vixi/computer-use/package.json")),
        catch: (cause) => unavailable("The computer-use package is not installed on disk", cause),
      }).pipe(Effect.option);
      const candidates = Option.isSome(pkgDir)
        ? [path.join(pkgDir.value, "dist", "cli.mjs"), path.join(pkgDir.value, "src", "cli.ts")]
        : [];
      let cli: string | undefined;
      for (const candidate of candidates) {
        if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
          cli = candidate;
          break;
        }
      }
      if (cli !== undefined) {
        const child = NodeChildProcess.spawn(process.execPath, [cli, "serve"], {
          stdio: "ignore",
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        });
        spawned = true;
        child.once("exit", () => {
          spawned = false;
        });
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            child.kill();
          }),
        );
        return;
      }
      // Packaged desktop bundles may not have package files on disk; run the daemon in-process.
      const server = yield* Effect.tryPromise({
        try: () => serveDaemon(),
        catch: (cause) => unavailable("Unable to start the in-process computer-use daemon", cause),
      });
      if (server) {
        spawned = true;
        server.once("close", () => {
          spawned = false;
        });
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            server.close();
          }),
        );
      }
    });
    return DaemonConnector.of({
      connect: tryConnect.pipe(
        Effect.catch(() =>
          spawnLock
            .withPermits(1)(startDaemon)
            .pipe(
              Effect.andThen(
                tryConnect.pipe(
                  Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 25 }),
                ),
              ),
            ),
        ),
      ),
    });
  }),
);

const PEER_LIMITS = { runtimeMode: "full-access", interactionMode: "default" } as const;
const PeerComputerList = Schema.Struct({
  host: Schema.optional(Schema.Unknown),
});

/** Linked environments that answer `computer_list` with a host are computers here. */
export const layerPeers = Layer.effect(
  ComputerPeers,
  Effect.gen(function* () {
    const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
    const mcp = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
    if (Option.isNone(links) || Option.isNone(mcp)) {
      return ComputerPeers.of({
        hosts: Effect.succeed([]),
        callTool: Effect.fn("ComputerPeers.callTool")(function* () {
          return yield* new ComputerError({
            reason: "not_found",
            detail: "No linked environments.",
          });
        }),
      });
    }
    const callTool = Effect.fn("ComputerPeers.callTool")(function* (
      computerId: string,
      name: ComputerToolName,
      args: Record<string, unknown>,
      threadId: string,
    ) {
      const result = yield* mcp.value
        .call({
          environmentId: computerId as EnvironmentId,
          tool: name,
          arguments: { ...args, computer: LOCAL_COMPUTER_ID, callerThreadId: threadId },
          limits: PEER_LIMITS,
          success: Schema.Unknown,
        })
        .pipe(
          Effect.mapError(
            (failure) => new ComputerError({ reason: "failed", detail: failure.message }),
          ),
        );
      return result as ToolOutcome;
    });
    const hosts = links.value.list.pipe(
      Effect.map((list) => list.filter((link) => link.status === "reachable")),
      Effect.flatMap((reachable) =>
        Effect.forEach(
          reachable,
          (link) =>
            mcp.value
              .call({
                environmentId: link.environmentId,
                tool: "computer_list",
                arguments: { computer: LOCAL_COMPUTER_ID, hostOnly: true },
                limits: PEER_LIMITS,
                success: PeerComputerList,
              })
              .pipe(
                Effect.timeout("3 seconds"),
                Effect.map(({ host }) =>
                  host && typeof host === "object"
                    ? [
                        {
                          ...(host as ComputerHost),
                          computerId: link.environmentId,
                          label: link.label,
                          local: false,
                        } satisfies ComputerHost,
                      ]
                    : [],
                ),
                Effect.orElseSucceed((): ReadonlyArray<ComputerHost> => []),
              ),
          { concurrency: "unbounded" },
        ),
      ),
      Effect.map((nested) => nested.flat()),
      Effect.orElseSucceed((): ReadonlyArray<ComputerHost> => []),
    );
    return ComputerPeers.of({ hosts, callTool });
  }),
);

export const layer = Layer.effect(
  ComputerService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* make(path.join(config.stateDir, "computer", "settings.json"));
  }),
).pipe(Layer.provide(Layer.merge(layerDaemonConnector, layerPeers)));
