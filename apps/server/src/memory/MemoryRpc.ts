import {
  MemoryError,
  WS_METHODS,
  type MemoryActivityInput,
  type MemoryBootstrapInput,
  type MemoryCheckupAction,
  type MemoryConnectInput,
  type MemoryGraphInput,
  type MemoryOpType,
  type MemoryPlaceEntitiesInput,
  type MemoryScopeInput,
  type MemoryUndoCaptureInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as MemoryService from "@vixi/memory/effect";
import { scopeChain, type MemoryView, type OpType, type ScopeContext } from "@vixi/memory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as MemoryBootstrap from "./MemoryBootstrap.ts";
import * as MemoryCapture from "./MemoryCapture.ts";

const ACTIVITY_LIMIT = 500;

const toMemoryError = (error: MemoryService.MemoryServiceError) =>
  new MemoryError({ reason: error.reason, detail: error.detail });

/** Clients reject an op type outside `MemoryOpType`, so newer ops travel as their nearest older one. */
const toWireOpType = (type: OpType): typeof MemoryOpType.Type => {
  switch (type) {
    case "use":
    case "feedback":
    case "scope.wake":
      return "reinforce";
    case "memory.compress":
      return "memory.supersede";
    case "scope.hibernate":
      return "memory.retract";
    default:
      return type;
  }
};

/** Thread and project ids to the folder whose repository scopes memory. */
export const resolveScopeContext = Effect.fn("MemoryRpc.resolveScopeContext")(function* (input: {
  readonly threadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly cwd?: string | undefined;
}) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const shell =
    input.threadId === undefined
      ? null
      : yield* threads.getThreadShell(input.threadId).pipe(Effect.orElseSucceed(() => null));
  const projectId = input.projectId ?? shell?.projectId;
  const project =
    projectId === undefined
      ? undefined
      : Option.getOrUndefined(
          yield* projects.getById(projectId).pipe(Effect.orElseSucceed(() => Option.none())),
        );
  return {
    threadId: input.threadId,
    projectId,
    cwd: input.cwd ?? shell?.worktreePath ?? project?.workspaceRoot,
  } satisfies ScopeContext;
});

/** WebSocket handlers; each is a thin call into MemoryService. */
export const makeHandlers = Effect.gen(function* () {
  const memory = yield* MemoryService.MemoryService;
  const memoryBootstrap = yield* MemoryBootstrap.MemoryBootstrap;
  const memoryCapture = yield* MemoryCapture.MemoryCapture;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const scope = (input: MemoryScopeInput) =>
    resolveScopeContext(input).pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      Effect.provideService(ProjectService.ProjectService, projects),
    );
  const stats = memory.stats.pipe(Effect.mapError(toMemoryError));
  return {
    [WS_METHODS.memoryList]: (input: Parameters<typeof memory.list>[0]) =>
      Effect.all([memory.list(input).pipe(Effect.mapError(toMemoryError)), stats]).pipe(
        Effect.map(([result, totals]) => ({ ...result, stats: totals })),
      ),
    [WS_METHODS.memoryGet]: (input: { readonly id: string }) =>
      memory.get(input.id).pipe(
        Effect.map((detail) => ({
          ...detail,
          activity: detail.activity.map((entry) => ({ ...entry, type: toWireOpType(entry.type) })),
        })),
        Effect.mapError(toMemoryError),
      ),
    [WS_METHODS.memoryPrimer]: Effect.fn("MemoryRpc.primer")(function* (input: MemoryScopeInput) {
      const context = yield* scope(input);
      const primer = yield* memory.primer(context);
      return { ...primer, chain: scopeChain(context) };
    }, Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryExplain]: Effect.fn("MemoryRpc.explain")(function* (
      input: MemoryScopeInput & {
        readonly query: string;
        readonly budget?: number | undefined;
        readonly whyNot?: string | undefined;
      },
    ) {
      const context = yield* scope(input);
      return yield* memory.explain({
        query: input.query,
        context,
        budget: input.budget,
        whyNot: input.whyNot,
      });
    }, Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryRemember]: Effect.fn("MemoryRpc.remember")(function* (
      input: MemoryScopeInput & {
        readonly statement: string;
        readonly kind?: Parameters<typeof memory.remember>[0]["kind"];
        readonly scope?: string | undefined;
        readonly about?: ReadonlyArray<string> | undefined;
        readonly pin?: boolean | undefined;
        readonly sensitivity?: number | undefined;
        readonly explicit?: boolean | undefined;
      },
    ) {
      const context = yield* scope(input);
      return yield* memory.remember(
        {
          statement: input.statement,
          origin: "user",
          kind: input.kind,
          scope: input.scope,
          about: input.about,
          pin: input.pin,
          sensitivity: input.sensitivity,
          explicit: input.explicit,
        },
        context,
        { sourceKind: "ui" },
      );
    }, Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryCorrect]: (input: { readonly id: string; readonly statement: string }) =>
      memory
        .correct(input.id, input.statement, {}, "user", { sourceKind: "ui" })
        .pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryAction]: (input: {
      readonly id: string;
      readonly action: "pin" | "unpin" | "boost" | "decay" | "archive" | "restore" | "erase";
    }) => {
      const run = ((): Effect.Effect<MemoryView | null, MemoryService.MemoryServiceError> => {
        switch (input.action) {
          case "pin":
            return memory.pin(input.id, true);
          case "unpin":
            return memory.pin(input.id, false);
          case "boost":
            return memory.boost(input.id);
          case "decay":
            return memory.decay(input.id);
          case "archive":
            return memory.archive(input.id);
          case "restore":
            return memory.restore(input.id);
          case "erase":
            return memory.erase(input.id).pipe(Effect.as(null));
        }
      })();
      return run.pipe(
        Effect.map((item) => ({ memory: item })),
        Effect.mapError(toMemoryError),
      );
    },
    [WS_METHODS.subscribeMemoryRevision]: (_input: Record<string, never>) =>
      SubscriptionRef.changes(memory.revision).pipe(Stream.changes),
    [WS_METHODS.memoryGraph]: (input: MemoryGraphInput) =>
      memory.graph({ history: input.history }).pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryActivity]: (input: MemoryActivityInput) =>
      memory
        .activity(
          Math.min(Math.max(1, input.limit ?? ACTIVITY_LIMIT), ACTIVITY_LIMIT),
          input.beforeHlc,
        )
        .pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryPlaceEntities]: (input: MemoryPlaceEntitiesInput) =>
      memory.placeEntities(input.positions).pipe(Effect.as({}), Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryConnect]: (input: MemoryConnectInput) =>
      memory.connect(input, { sourceKind: "ui" }).pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memorySyncStatus]: (_input: Record<string, never>) =>
      memory.syncStatus().pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memorySyncNow]: (_input: Record<string, never>) =>
      memory.syncNow().pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryConsolidate]: (_input: Record<string, never>) =>
      memory.consolidate().pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryUndoCapture]: (input: MemoryUndoCaptureInput) =>
      memory.undoCapture(input.items).pipe(Effect.as({}), Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryCheckup]: (_input: Record<string, never>) =>
      memory.checkup.pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryResolveCheckup]: (input: MemoryCheckupAction) =>
      memory.resolveCheckup(input).pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryBootstrap]: (input: MemoryBootstrapInput) =>
      memoryBootstrap.scan(input).pipe(Effect.mapError(toMemoryError)),
    [WS_METHODS.memorySaveLocalLayout]: (input: MemoryPlaceEntitiesInput) =>
      memory.saveLocalLayout(input.positions).pipe(Effect.as({}), Effect.mapError(toMemoryError)),
    [WS_METHODS.memoryResetLocalLayout]: (_input: Record<string, never>) =>
      memory.resetLocalLayout.pipe(Effect.as({}), Effect.mapError(toMemoryError)),
    [WS_METHODS.subscribeMemoryCaptures]: (_input: Record<string, never>) => memoryCapture.events,
  };
});
