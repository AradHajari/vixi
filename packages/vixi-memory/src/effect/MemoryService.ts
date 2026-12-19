/**
 * Effect service over the pure core. One store per server process; SQLite calls are synchronous
 * and sub-millisecond, so each method is a plain `Effect.try` around the core.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import type { Primer } from "../core/primer.ts";
import type { RecallResult } from "../core/retrieval.ts";
import type { ScopeChain, ScopeContext } from "../core/scope.ts";
import { MemorySessions, type TurnMemory } from "../core/session.ts";
import {
  MemoryInputError,
  MemoryStore,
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

export class MemoryService extends Context.Service<
  MemoryService,
  {
    readonly deviceId: string;
    /** Bumps after every write, so open views can refresh. */
    readonly revision: SubscriptionRef.SubscriptionRef<number>;
    readonly remember: (
      input: RememberInput,
      context: ScopeContext,
      provenance?: Provenance,
    ) => Result<RememberResult>;
    readonly correct: (
      target: string,
      replacement: string,
      context: ScopeContext,
      origin: MemoryOrigin,
      provenance?: Provenance,
    ) => Result<RememberResult>;
    readonly forget: (
      target: string,
      mode: "archive" | "erase",
      context: ScopeContext,
    ) => Result<MemoryView>;
    readonly pin: (id: string, pinned: boolean) => Result<MemoryView>;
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
    /** The `<memory_context>` block for one provider turn: frozen primer once, then recall on topic shifts. */
    readonly turnContext: (input: {
      readonly sessionKey: string;
      readonly text: string;
      readonly context: ScopeContext;
    }) => Result<TurnMemory>;
    /** The primer frozen for this provider session (what `memory://primer` returns). */
    readonly sessionPrimer: (sessionKey: string, context: ScopeContext) => Result<Primer>;
  }
>()("@vixi/memory/effect/MemoryService") {}

export const make = Effect.fn("MemoryService.make")(function* (options: {
  readonly dbPath: string;
  readonly deviceId?: string | undefined;
}) {
  const store = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        MemoryStore.open({ storage: openNodeSqlite(options.dbPath), deviceId: options.deviceId }),
      catch: toError,
    }),
    (opened) => Effect.sync(() => opened.close()),
  );
  const sessions = new MemorySessions(store);
  const revision = yield* SubscriptionRef.make(0);

  const read = <A>(run: () => A): Result<A> => Effect.try({ try: run, catch: toError });
  const write = <A>(run: () => A): Result<A> =>
    read(run).pipe(Effect.tap(() => SubscriptionRef.update(revision, (value) => value + 1)));

  return MemoryService.of({
    deviceId: store.deviceId,
    revision,
    remember: Effect.fn("MemoryService.remember")((input, context, provenance) =>
      write(() => store.remember(input, context, provenance)),
    ),
    correct: Effect.fn("MemoryService.correct")(
      (target, replacement, context, origin, provenance) =>
        write(() => store.correct(target, replacement, context, origin, provenance)),
    ),
    forget: Effect.fn("MemoryService.forget")((target, mode, context) =>
      write(() => store.forget(target, mode, context)),
    ),
    pin: Effect.fn("MemoryService.pin")((id, pinned) => write(() => store.pin(id, pinned))),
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
    recall: Effect.fn("MemoryService.recall")((request) => read(() => store.recall(request))),
    explain: Effect.fn("MemoryService.explain")((request) => read(() => store.explain(request))),
    primer: Effect.fn("MemoryService.primer")((context) => read(() => store.primer(context))),
    stats: Effect.suspend(() => read(() => store.stats())).pipe(
      Effect.withSpan("MemoryService.stats"),
    ),
    turnContext: Effect.fn("MemoryService.turnContext")((input) =>
      read(() => sessions.forTurn(input)),
    ),
    sessionPrimer: Effect.fn("MemoryService.sessionPrimer")((sessionKey, context) =>
      read(() => sessions.primerFor(sessionKey, context)),
    ),
  });
});

export const layer = (options: {
  readonly dbPath: string;
  readonly deviceId?: string | undefined;
}) => Layer.effect(MemoryService, make(options));
