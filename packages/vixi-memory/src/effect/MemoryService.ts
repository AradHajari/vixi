/**
 * Effect service over the pure core. One store per server process; SQLite calls are synchronous
 * and sub-millisecond, so each method is a plain `Effect.try` around the core. Background fibers
 * (external-change polling, sync, consolidation, embeddings) live in the layer's scope.
 */
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { runConsolidation, type ConsolidationReport } from "../core/consolidate.ts";
import type {
  EntityPosition,
  GraphLink,
  GraphSnapshot,
  GraphSnapshotOptions,
  MemoryActivityEntry,
} from "../core/graph.ts";
import type {
  CheckupAction,
  CheckupCard,
  CheckupResult,
  InboxCandidate,
  InboxItem,
} from "../core/inbox.ts";
import type { LlmAdapter } from "../core/llm.ts";
import type { MemoryPaths } from "../core/paths.ts";
import type { FeedbackVerdict } from "../core/ops.ts";
import type { Primer } from "../core/primer.ts";
import type { RecallResult } from "../core/retrieval.ts";
import type { ScopeChain, ScopeContext } from "../core/scope.ts";
import { MemorySessions, type TurnMemory } from "../core/session.ts";
import {
  MemoryInputError,
  MemoryStore,
  type AcceptedMemory,
  type CapturedMemory,
  type ListFilter,
  type MemoryDetail,
  type MemoryOrigin,
  type MemoryStats,
  type Provenance,
  type RecallRequest,
  type RememberInput,
  type RememberResult,
} from "../core/store.ts";
import type { MemoryView } from "../core/views.ts";
import type { OnnxEmbedder } from "../embed-onnx/index.ts";
import type { SyncHub, SyncPeer } from "../sync/hub.ts";
import type { MemorySyncStatus, SyncTransport } from "../sync/types.ts";

export class MemoryServiceError extends Schema.TaggedError<MemoryServiceError>()(
  "MemoryServiceError",
  {
    reason: Schema.Literals(["invalid", "not_found", "secret", "failed"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const toError = (cause: unknown): MemoryServiceError => {
  if (cause instanceof MemoryInputError) {
    return new MemoryServiceError({
      reason:
        cause.reason === "not_found"
          ? "not_found"
          : cause.reason === "secret"
            ? "secret"
            : "invalid",
      detail: cause.message,
    });
  }
  return new MemoryServiceError({
    reason: "failed",
    detail: cause instanceof Error ? cause.message : String(cause),
  });
};

type Result<A> = Effect.Effect<A, MemoryServiceError>;

/** What a provider turn was given, kept until the turn ends. */
export interface PendingTurn {
  readonly text: string;
  readonly context: ScopeContext;
  readonly recalledIds: ReadonlyArray<string>;
}

/** One statement passive capture wrote, as sent to clients and handed back to undo it. */
export type CapturedItem = CapturedMemory;

/** The user's own statements are never turned away by admission, so theirs always has a memory. */
type RememberedAs<Origin extends MemoryOrigin> = [Origin] extends ["user"]
  ? AcceptedMemory
  : RememberResult;

const PENDING_TURN_LIMIT = 256;
const EXTERNAL_POLL = "1500 millis";
const CONSOLIDATE_FIRST = "2 minutes";
const CONSOLIDATE_EVERY = "6 hours";
const EMBED_BACKFILL_EVERY = "5 minutes";
const QUERY_EMBED_TIMEOUT = "750 millis";
/** Turn recall sits on the send path, so a cold or busy model falls back to lexical recall. */
const TURN_EMBED_TIMEOUT = "200 millis";

export class MemoryService extends Context.Service<
  MemoryService,
  {
    readonly deviceId: string;
    /** Bumps after every write, from this process or any other one sharing the database. */
    readonly revision: SubscriptionRef.SubscriptionRef<number>;
    readonly remember: <Origin extends MemoryOrigin>(
      input: RememberInput & { readonly origin: Origin },
      context: ScopeContext,
      provenance?: Provenance,
    ) => Result<RememberedAs<Origin>>;
    readonly correct: (
      target: string,
      replacement: string,
      context: ScopeContext,
      origin: MemoryOrigin,
      provenance?: Provenance,
    ) => Result<AcceptedMemory>;
    readonly forget: (
      target: string,
      mode: "archive" | "erase",
      context: ScopeContext,
    ) => Result<MemoryView>;
    /** The user's pin. Fails as `invalid`, naming the weakest pins, when every pin is taken. */
    readonly pin: (id: string, pinned: boolean) => Result<MemoryView>;
    /** Only `by: "user"` may confirm. */
    readonly feedback: (
      id: string,
      verdict: FeedbackVerdict,
      by: "user" | "agent",
    ) => Result<MemoryView>;
    /** Null when the scope was awake. */
    readonly wakeScope: (scope: string) => Result<ReturnType<MemoryStore["wakeScope"]>>;
    readonly hibernatedScopes: Result<ReturnType<MemoryStore["hibernatedScopes"]>>;
    /** Decisions only the user can make, most urgent first. */
    readonly checkup: Result<ReadonlyArray<CheckupCard>>;
    readonly resolveCheckup: (action: CheckupAction) => Result<CheckupResult>;
    /** Queues candidates on this device; returns how many were new and not dismissed before. */
    readonly addToInbox: (candidates: ReadonlyArray<InboxCandidate>) => Result<number>;
    readonly pendingInbox: (limit: number) => Result<ReadonlyArray<InboxItem>>;
    readonly boost: (id: string) => Result<MemoryView>;
    readonly decay: (id: string) => Result<MemoryView>;
    readonly archive: (id: string) => Result<MemoryView>;
    readonly restore: (id: string) => Result<MemoryView>;
    readonly erase: (id: string) => Result<void>;
    readonly list: (
      filter: ListFilter,
    ) => Result<{ readonly items: ReadonlyArray<MemoryView>; readonly total: number }>;
    readonly get: (id: string) => Result<MemoryDetail>;
    readonly recall: (request: RecallRequest) => Result<RecallResult>;
    readonly explain: (
      request: RecallRequest,
    ) => Result<RecallResult & { readonly dryRun: true; readonly chain: ScopeChain }>;
    readonly primer: (context: ScopeContext) => Result<Primer>;
    readonly stats: Result<MemoryStats>;
    readonly graph: (options?: GraphSnapshotOptions) => Result<GraphSnapshot>;
    readonly activity: (
      limit: number,
      beforeHlc?: string,
    ) => Result<ReadonlyArray<MemoryActivityEntry>>;
    /** Where the user dragged entities; syncs. Computed positions go in the local layout. */
    readonly placeEntities: (positions: ReadonlyArray<EntityPosition>) => Result<void>;
    readonly localLayout: Result<ReadonlyArray<EntityPosition>>;
    readonly saveLocalLayout: (positions: ReadonlyArray<EntityPosition>) => Result<void>;
    readonly resetLocalLayout: Result<void>;
    readonly connect: (
      input: { readonly from: string; readonly to: string; readonly predicate: string },
      provenance?: Provenance,
    ) => Result<GraphLink>;
    /** Recall strengthening and Hebbian links for memories an agent actually used. */
    readonly markUsed: (
      ids: ReadonlyArray<string>,
    ) => Result<{ readonly reinforced: number; readonly associated: number }>;
    /** Null while another process holds the consolidation lease. */
    readonly consolidate: () => Result<ConsolidationReport | null>;
    /** Model for the judgment steps of consolidation; null keeps it heuristic-only. */
    readonly setLlmAdapter: (adapter: LlmAdapter | null) => Effect.Effect<void>;
    readonly syncStatus: () => Result<MemorySyncStatus>;
    readonly syncNow: () => Result<MemorySyncStatus>;
    /** Re-reads `config.json`/env and restarts the configured sync engine if the config changed. */
    readonly reloadSync: Effect.Effect<MemorySyncStatus>;
    /** The host's live links to the user's other devices; each syncs beside the configured transport. */
    readonly setSyncPeers: (peers: ReadonlyArray<SyncPeer>) => Effect.Effect<void>;
    /** The opaque segment store linked devices read and write; null when this store does not sync. */
    readonly peerInbox: SyncTransport | null;
    /** Erases what a capture added and brings back the text of what it replaced. */
    readonly undoCapture: (items: ReadonlyArray<CapturedItem>) => Result<void>;
    /**
     * The `<memory_context>` block for one provider turn: frozen primer once, then recall on
     * topic shifts. With a `turnKey`, the turn is kept until `settleTurn`.
     */
    readonly turnContext: (input: {
      readonly sessionKey: string;
      readonly text: string;
      readonly context: ScopeContext;
      readonly turnKey?: string | undefined;
    }) => Result<TurnMemory>;
    /** Ends a turn from `turnContext`: strengthens what it recalled and returns it, once. */
    readonly settleTurn: (turnKey: string) => Result<PendingTurn | undefined>;
    /** The primer frozen for this provider session (what `memory://primer` returns). */
    readonly sessionPrimer: (sessionKey: string, context: ScopeContext) => Result<Primer>;
  }
>()("@vixi/memory/effect/MemoryService") {}

export interface MemoryServiceOptions {
  readonly paths: MemoryPaths;
  /** Defaults to `paths.db`; `:memory:` for tests. */
  readonly dbPath?: string | undefined;
  readonly deviceId?: string | undefined;
  /** Sync with the transport from env or `config.json`. Off for isolated dev and test stores. */
  readonly sync?: boolean | undefined;
  /** Download the local embedding model and keep vectors filled in, in the background. */
  readonly embeddings?: boolean | undefined;
}

const changedAnything = (report: ConsolidationReport) =>
  report.primerRebuilt ||
  report.merged +
    report.contradictions +
    report.distilled +
    report.compressed +
    report.hibernated +
    report.pinsExpired +
    report.archived +
    report.evicted +
    report.assocPruned >
    0;

export const make = Effect.fn("MemoryService.make")(function* (options: MemoryServiceOptions) {
  const store = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        MemoryStore.open({
          storage: openNodeSqlite(options.dbPath ?? options.paths.db),
          deviceId: options.deviceId,
        }),
      catch: toError,
    }),
    (opened) => Effect.sync(() => opened.close()),
  );
  const sessions = new MemorySessions(store);
  const pendingTurns = new Map<string, PendingTurn>();
  const revision = yield* SubscriptionRef.make(0);
  const bump = SubscriptionRef.update(revision, (value) => value + 1);
  // Set from the sync engine's plain callback; the poll fiber turns it into a revision bump.
  let remoteOpsArrived = false;

  const sync: SyncHub | undefined = options.sync
    ? yield* Effect.acquireRelease(
        Effect.promise(() => import("../sync/hub.ts")).pipe(
          Effect.map(({ SyncHub }) =>
            SyncHub.start({
              store,
              paths: options.paths,
              peerInbox: true,
              onRemoteOps: () => {
                remoteOpsArrived = true;
              },
            }),
          ),
        ),
        (hub) => Effect.promise(() => hub.stop()),
      )
    : undefined;

  let embedder: OnnxEmbedder | null = null;

  const read = <A>(run: () => A): Result<A> => Effect.try({ try: run, catch: toError });
  const write = <A>(run: () => A): Result<A> =>
    read(run).pipe(
      Effect.tap(() => {
        sync?.notifyLocalWrite();
        return bump;
      }),
    );

  // Empty when there is no embedder yet, or it is slow or failing: recall falls back to text search.
  const queryEmbedding = Effect.fnUntraced(function* (
    query: string,
    timeout: Duration.Input = QUERY_EMBED_TIMEOUT,
  ) {
    const current = embedder;
    if (current === null || query.trim() === "") return {};
    const vector = yield* Effect.tryPromise({
      try: () => current.embedQuery(query),
      catch: toError,
    }).pipe(
      Effect.timeoutOption(timeout),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    return vector === undefined ? {} : { queryVector: vector, embModel: current.model };
  });

  const disabledSyncStatus = (): MemorySyncStatus => ({
    enabled: false,
    transport: null,
    target: null,
    deviceId: store.deviceId,
    devices: [],
    lastSyncedAt: null,
    lastError: null,
    pendingOps: 0,
    syncing: false,
  });

  const markUsed = Effect.fn("MemoryService.markUsed")(function* (ids: ReadonlyArray<string>) {
    if (ids.length === 0) return { reinforced: 0, associated: 0 };
    const result = yield* read(() => store.markUsed(ids));
    if (result.reinforced + result.associated > 0) {
      sync?.notifyLocalWrite();
      yield* bump;
    }
    return result;
  });

  let llmAdapter: LlmAdapter | null = null;

  const consolidate = Effect.fn("MemoryService.consolidate")(function* () {
    const llm = llmAdapter;
    const report = yield* Effect.tryPromise({
      try: () => runConsolidation(store, { llm }),
      catch: toError,
    });
    if (report !== null && changedAnything(report)) {
      sync?.notifyLocalWrite();
      yield* bump;
    }
    return report;
  });

  // `PRAGMA data_version` moves only when another connection commits: the CLI, an agent's MCP
  // server, the standalone UI, or another app. Own writes bump `revision` directly.
  let lastDataVersion = store.dataVersion();
  yield* Effect.forkScoped(
    Effect.sync(() => {
      const version = store.dataVersion();
      const changed = version !== lastDataVersion || remoteOpsArrived;
      lastDataVersion = version;
      remoteOpsArrived = false;
      return changed;
    }).pipe(
      Effect.flatMap((changed) => (changed ? bump : Effect.void)),
      Effect.catchCause((cause) => Effect.logDebug("Memory change poll failed", { cause })),
      Effect.repeat(Schedule.spaced(EXTERNAL_POLL)),
    ),
  );

  yield* Effect.forkScoped(
    Effect.sleep(CONSOLIDATE_FIRST).pipe(
      Effect.andThen(
        consolidate().pipe(
          Effect.catchCause((cause) => Effect.logWarning("Memory consolidation failed", { cause })),
          Effect.repeat(Schedule.spaced(CONSOLIDATE_EVERY)),
        ),
      ),
    ),
  );

  if (options.embeddings) {
    const backfill = Effect.fnUntraced(function* (current: OnnxEmbedder) {
      const { backfillEmbeddings } = yield* Effect.promise(() => import("../embed-onnx/index.ts"));
      const filled = yield* Effect.tryPromise({
        try: () => backfillEmbeddings(store, current),
        catch: toError,
      });
      if (filled > 0) yield* Effect.logDebug("Memory embeddings backfilled", { filled });
    });
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        const { createOnnxEmbedder } = yield* Effect.promise(
          () => import("../embed-onnx/index.ts"),
        );
        const created = yield* Effect.tryPromise({
          try: () => createOnnxEmbedder({ modelsDir: options.paths.models, download: true }),
          catch: toError,
        });
        if (created === null) return;
        embedder = created;
        yield* backfill(created).pipe(Effect.repeat(Schedule.spaced(EMBED_BACKFILL_EVERY)));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Memory embeddings unavailable; recall keeps full-text search", {
            cause,
          }),
        ),
      ),
    );
  }

  return MemoryService.of({
    deviceId: store.deviceId,
    revision,
    remember: Effect.fn("MemoryService.remember")(
      <Origin extends MemoryOrigin>(
        input: RememberInput & { readonly origin: Origin },
        context: ScopeContext,
        provenance?: Provenance,
      ) => write(() => store.remember(input, context, provenance) as RememberedAs<Origin>),
    ),
    correct: Effect.fn("MemoryService.correct")(
      (target, replacement, context, origin, provenance) =>
        write(() => store.correct(target, replacement, context, origin, provenance)),
    ),
    forget: Effect.fn("MemoryService.forget")((target, mode, context) =>
      write(() => store.forget(target, mode, context)),
    ),
    pin: Effect.fn("MemoryService.pin")((id, pinned) => write(() => store.pin(id, pinned))),
    feedback: Effect.fn("MemoryService.feedback")((id, verdict, by) =>
      write(() => store.feedback(id, verdict, by)),
    ),
    wakeScope: Effect.fn("MemoryService.wakeScope")((scope) => write(() => store.wakeScope(scope))),
    hibernatedScopes: Effect.suspend(() => read(() => store.hibernatedScopes())),
    checkup: Effect.suspend(() => read(() => store.checkup())).pipe(
      Effect.withSpan("MemoryService.checkup"),
    ),
    resolveCheckup: Effect.fn("MemoryService.resolveCheckup")((action) =>
      write(() => store.resolveCheckup(action)),
    ),
    addToInbox: Effect.fn("MemoryService.addToInbox")((candidates) =>
      read(() => store.inbox.add(candidates)).pipe(
        Effect.tap((added) => (added > 0 ? bump : Effect.void)),
      ),
    ),
    pendingInbox: Effect.fn("MemoryService.pendingInbox")((limit) =>
      read(() => store.inbox.pending(limit)),
    ),
    boost: Effect.fn("MemoryService.boost")((id) =>
      write(() => store.boost(id, { sourceKind: "ui" })),
    ),
    decay: Effect.fn("MemoryService.decay")((id) => write(() => store.decay(id))),
    archive: Effect.fn("MemoryService.archive")((id) => write(() => store.archive(id))),
    restore: Effect.fn("MemoryService.restore")((id) => write(() => store.restore(id))),
    erase: Effect.fn("MemoryService.erase")((id) => write(() => store.erase(id))),
    list: Effect.fn("MemoryService.list")((filter) => read(() => store.list(filter))),
    get: Effect.fn("MemoryService.get")(function* (id) {
      const detail = yield* read(() => store.get(id));
      if (detail === undefined) {
        return yield* new MemoryServiceError({ reason: "not_found", detail: `No memory ${id}.` });
      }
      return detail;
    }),
    recall: Effect.fn("MemoryService.recall")(function* (request) {
      const vector = yield* queryEmbedding(request.query);
      return yield* read(() => store.recall({ ...request, ...vector }));
    }),
    explain: Effect.fn("MemoryService.explain")(function* (request) {
      const vector = yield* queryEmbedding(request.query);
      return yield* read(() => store.explain({ ...request, ...vector }));
    }),
    primer: Effect.fn("MemoryService.primer")((context) => read(() => store.primer(context))),
    stats: Effect.suspend(() => read(() => store.stats())).pipe(
      Effect.withSpan("MemoryService.stats"),
    ),
    graph: Effect.fn("MemoryService.graph")((options) => read(() => store.graph(options))),
    activity: Effect.fn("MemoryService.activity")((limit, beforeHlc) =>
      read(() => store.activity(limit, beforeHlc)),
    ),
    placeEntities: Effect.fn("MemoryService.placeEntities")((positions) =>
      write(() => store.placeEntities(positions)),
    ),
    localLayout: Effect.suspend(() => read(() => store.getLocalLayout())),
    // No revision bump: every open map would refetch each time one of them settles.
    saveLocalLayout: Effect.fn("MemoryService.saveLocalLayout")((positions) =>
      read(() => store.saveLocalLayout(positions)),
    ),
    resetLocalLayout: Effect.suspend(() => read(() => store.resetLocalLayout())),
    connect: Effect.fn("MemoryService.connect")((input, provenance) =>
      write(() => store.connect(input, provenance)),
    ),
    markUsed,
    consolidate,
    setLlmAdapter: Effect.fn("MemoryService.setLlmAdapter")((adapter) =>
      Effect.sync(() => {
        llmAdapter = adapter;
      }),
    ),
    syncStatus: Effect.fn("MemoryService.syncStatus")(() =>
      Effect.sync(() => {
        // One stat, so a `config.json` edit shows in Settings without waiting for the poll.
        sync?.checkConfig();
        return sync?.status() ?? disabledSyncStatus();
      }),
    ),
    reloadSync: Effect.sync(() => sync?.reload() ?? disabledSyncStatus()).pipe(
      Effect.withSpan("MemoryService.reloadSync"),
    ),
    setSyncPeers: Effect.fn("MemoryService.setSyncPeers")((peers) =>
      Effect.sync(() => sync?.setPeers(peers)),
    ),
    peerInbox: sync?.peerInbox ?? null,
    syncNow: Effect.fn("MemoryService.syncNow")(function* () {
      if (sync === undefined) return disabledSyncStatus();
      return yield* Effect.tryPromise({ try: () => sync.syncNow(), catch: toError });
    }),
    undoCapture: Effect.fn("MemoryService.undoCapture")((items) =>
      write(() => store.undoCapture(items)),
    ),
    turnContext: Effect.fn("MemoryService.turnContext")(function* (input) {
      const vector = yield* queryEmbedding(input.text, TURN_EMBED_TIMEOUT);
      const turn = yield* read(() =>
        sessions.forTurn({
          sessionKey: input.sessionKey,
          text: input.text,
          context: input.context,
          ...vector,
        }),
      );
      if (input.turnKey !== undefined) {
        pendingTurns.set(input.turnKey, {
          text: input.text,
          context: input.context,
          recalledIds: turn.recalledIds,
        });
        for (const oldest of pendingTurns.keys()) {
          if (pendingTurns.size <= PENDING_TURN_LIMIT) break;
          pendingTurns.delete(oldest);
        }
      }
      return turn;
    }),
    settleTurn: Effect.fn("MemoryService.settleTurn")(function* (turnKey) {
      const pending = pendingTurns.get(turnKey);
      if (pending === undefined) return undefined;
      pendingTurns.delete(turnKey);
      yield* markUsed(pending.recalledIds);
      return pending;
    }),
    sessionPrimer: Effect.fn("MemoryService.sessionPrimer")((sessionKey, context) =>
      read(() => sessions.primerFor(sessionKey, context)),
    ),
  });
});

export const layer = (options: MemoryServiceOptions) => Layer.effect(MemoryService, make(options));
