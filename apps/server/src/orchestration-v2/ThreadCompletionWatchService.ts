import {
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { forkParked } from "../serverActivation.ts";
import { runOutcome } from "./RestartBackgroundNote.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const NOTICE_WAIT_MS = 24 * 60 * 60 * 1000;
const REMOTE_WAIT_SLICE_MS = 45_000;
const RETRY_MAX_BACKOFF = Duration.seconds(60);

/** How a remote watcher backs off on transient errors; tests override for instant retries. */
export const WatchRetrySchedule = Context.Reference<Schedule.Schedule<unknown>>(
  "t3/orchestration-v2/ThreadCompletionWatchService/WatchRetrySchedule",
  {
    defaultValue: () =>
      Schedule.exponential(Duration.seconds(2)).pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.min(duration, RETRY_MAX_BACKOFF)),
        ),
      ),
  },
);

/** Pause between timed-out remote wait slices; tests override for instant polls. */
export const RemotePollDelay = Context.Reference<Duration.Duration>(
  "t3/orchestration-v2/ThreadCompletionWatchService/RemotePollDelay",
  { defaultValue: () => Duration.seconds(1) },
);

export type ThreadCompletionWatchSource = "launch" | "send";

export interface WatchThreadCompletionInput {
  readonly callerThreadId: ThreadId;
  readonly callerProviderInstanceId?: ProviderInstanceId | undefined;
  readonly targetEnvironmentId?: EnvironmentId | undefined;
  readonly targetProjectId?: ProjectId | undefined;
  readonly targetThreadId: ThreadId;
  readonly targetRunId: RunId;
  readonly targetLink?: string | undefined;
  readonly source: ThreadCompletionWatchSource;
}

interface PersistedWatchRow {
  readonly watch_id: string;
  readonly caller_thread_id: string;
  readonly caller_provider_instance_id: string | null;
  readonly target_environment_id: string | null;
  readonly target_project_id: string | null;
  readonly target_thread_id: string;
  readonly target_run_id: string;
  readonly target_link: string | null;
  readonly source: string;
  readonly created_at: string;
  readonly expires_at: string;
}

interface WatchRecord {
  readonly watchId: string;
  readonly callerThreadId: ThreadId;
  readonly callerProviderInstanceId: ProviderInstanceId | null;
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly targetProjectId: ProjectId | null;
  readonly targetThreadId: ThreadId;
  readonly targetRunId: RunId;
  readonly targetLink: string | null;
  readonly source: ThreadCompletionWatchSource;
  readonly expiresAt: string;
}

const toWatchRecord = (row: PersistedWatchRow): WatchRecord => ({
  watchId: row.watch_id,
  callerThreadId: ThreadId.make(row.caller_thread_id),
  callerProviderInstanceId:
    row.caller_provider_instance_id === null
      ? null
      : ProviderInstanceId.make(row.caller_provider_instance_id),
  targetEnvironmentId:
    row.target_environment_id === null ? null : EnvironmentId.make(row.target_environment_id),
  targetProjectId: row.target_project_id === null ? null : ProjectId.make(row.target_project_id),
  targetThreadId: ThreadId.make(row.target_thread_id),
  targetRunId: RunId.make(row.target_run_id),
  targetLink: row.target_link,
  source: row.source === "send" ? "send" : "launch",
  expiresAt: row.expires_at,
});

const watchKeyFor = (input: {
  readonly callerThreadId: ThreadId;
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly targetThreadId: ThreadId;
  readonly targetRunId: RunId;
}) =>
  `${input.targetEnvironmentId ?? "here"}:${input.callerThreadId}:${input.targetThreadId}:${input.targetRunId}`;

const isPermanentFailure = (error: OrchestratorMcpFailure) =>
  error.code === "capability_denied" ||
  error.code === "thread_not_found" ||
  error.code === "run_not_found";

/**
 * Durable completion notifications for `t3_thread_launch` and `t3_thread_send` (`notifyOnCompletion`).
 * Watches survive server restarts and transient peer-link drops and deliver once via idempotent command ids.
 */
export class ThreadCompletionWatchService extends Context.Service<
  ThreadCompletionWatchService,
  {
    readonly watch: (input: WatchThreadCompletionInput) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadCompletionWatchService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const retrySchedule = yield* WatchRetrySchedule;
  const remotePollDelay = yield* RemotePollDelay;
  const watchers = yield* Scope.Scope;

  const hereId = Option.isSome(serverEnvironment)
    ? yield* serverEnvironment.value.getEnvironmentId
    : EnvironmentId.make("local");

  const activeWatches = new Map<string, Fiber.Fiber<void>>();

  const forkWatch = Effect.fn("ThreadCompletionWatchService.forkWatch")(function* (
    record: WatchRecord,
  ) {
    if (activeWatches.has(record.watchId)) return;
    const fiber = yield* watchOne(record).pipe(Effect.forkIn(watchers));
    activeWatches.set(record.watchId, fiber);
  });

  const deleteWatch = Effect.fn("ThreadCompletionWatchService.deleteWatch")(function* (
    watchId: string,
  ) {
    yield* sql`DELETE FROM thread_completion_watches WHERE watch_id = ${watchId}`.pipe(
      Effect.ignoreCause({ log: true }),
    );
  });

  const loadLiveCaller = Effect.fn("ThreadCompletionWatchService.loadLiveCaller")(function* (
    callerThreadId: ThreadId,
  ) {
    return yield* threads.getThreadRecords(callerThreadId, []).pipe(
      Effect.map(({ thread }) => (thread.archivedAt === null ? thread : undefined)),
      Effect.orElseSucceed(() => undefined),
    );
  });

  const isPermanentRemoteFailure = Effect.fn(
    "ThreadCompletionWatchService.isPermanentRemoteFailure",
  )(function* (environmentId: EnvironmentId, error: OrchestratorMcpFailure) {
    if (isPermanentFailure(error)) return true;
    if (error.code !== "invalid_request") return false;
    if (Option.isNone(links)) return true;
    const link = yield* links.value
      .get(environmentId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isNone(link);
  });

  const waitLocal = Effect.fn("ThreadCompletionWatchService.waitLocal")(function* (
    record: WatchRecord,
    remainingMs: number,
  ) {
    const projectId =
      record.targetProjectId ??
      (yield* threads.getThreadRecords(record.targetThreadId, []).pipe(
        Effect.map(({ thread }) => thread.projectId),
        Effect.orElseSucceed(() => undefined),
      ));
    if (projectId === undefined) return undefined;
    const result = yield* threads
      .waitForThread({
        projectId,
        threadId: record.targetThreadId,
        runId: record.targetRunId,
        timeoutMs: remainingMs,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (result === undefined || result.timedOut) return undefined;
    const run = result.resultRun ?? result.run;
    return run === null ? undefined : runOutcome(run);
  });

  const waitRemote = Effect.fn("ThreadCompletionWatchService.waitRemote")(function* (
    record: WatchRecord,
    callerProviderInstanceId: ProviderInstanceId,
  ) {
    if (Option.isNone(forwarding) || record.targetEnvironmentId === null) return undefined;
    const environmentId = record.targetEnvironmentId;
    const scope: McpInvocationContext.McpThreadInvocationScope = {
      environmentId: hereId,
      requestNamespace: `thread-watch:${record.callerThreadId}`,
      thread: {
        threadId: record.callerThreadId,
        providerSessionId: `thread-watch:${record.targetThreadId}`,
        providerInstanceId: callerProviderInstanceId,
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
    };
    const expiresAtMs = Date.parse(record.expiresAt);
    const stepRetry = yield* Schedule.toStepWithSleep(retrySchedule);
    let consecutiveFailures = 0;

    while (true) {
      const nowMs = yield* Clock.currentTimeMillis;
      const remainingMs = expiresAtMs - nowMs;
      if (remainingMs <= 0) return undefined;

      const outcome = yield* forwarding.value
        .waitForThread(scope, environmentId, {
          threadId: record.targetThreadId,
          runId: record.targetRunId,
          timeoutMs: Math.min(REMOTE_WAIT_SLICE_MS, remainingMs),
          untilDelegatedWorkSettled: true,
        })
        .pipe(
          Effect.map((result) => ({ _tag: "ok" as const, result })),
          Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
        );

      if (outcome._tag === "ok") {
        consecutiveFailures = 0;
        if (!outcome.result.timedOut) {
          return outcome.result.resultRun?.status ?? outcome.result.status;
        }
        const caller = yield* loadLiveCaller(record.callerThreadId);
        if (caller === undefined) return undefined;
        if (Duration.toMillis(remotePollDelay) > 0) {
          yield* Effect.sleep(remotePollDelay);
        }
        continue;
      }

      if (yield* isPermanentRemoteFailure(environmentId, outcome.error)) {
        return undefined;
      }

      const caller = yield* loadLiveCaller(record.callerThreadId);
      if (caller === undefined) return undefined;

      consecutiveFailures += 1;
      yield* Effect.logDebug("thread-completion-watch.remote-retry", {
        watchId: record.watchId,
        environmentId,
        attempt: consecutiveFailures,
        code: outcome.error.code,
      });
      const done = yield* stepRetry(undefined).pipe(
        Effect.as(false),
        Effect.orElseSucceed(() => true),
      );
      if (done) return undefined;
    }
  });

  const watchOne = Effect.fn("ThreadCompletionWatchService.watchOne")(function* (
    record: WatchRecord,
  ) {
    yield* Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const remainingMs = Date.parse(record.expiresAt) - nowMs;
      if (remainingMs <= 0) {
        yield* deleteWatch(record.watchId);
        return;
      }

      const initialCaller = yield* loadLiveCaller(record.callerThreadId);
      if (initialCaller === undefined) {
        yield* deleteWatch(record.watchId);
        return;
      }

      if (record.targetEnvironmentId !== null && Option.isNone(forwarding)) {
        return;
      }

      const status =
        record.targetEnvironmentId === null
          ? yield* waitLocal(record, remainingMs)
          : yield* waitRemote(
              record,
              record.callerProviderInstanceId ?? initialCaller.modelSelection.instanceId,
            );

      if (status === undefined) {
        yield* deleteWatch(record.watchId);
        return;
      }

      const caller = yield* loadLiveCaller(record.callerThreadId);
      if (caller === undefined) {
        yield* deleteWatch(record.watchId);
        return;
      }

      const key = `${record.targetEnvironmentId ?? "here"}:${record.targetThreadId}:${record.targetRunId}`;
      const prefix = record.source === "launch" ? "launch-notice" : "send-notice";
      const where =
        record.targetEnvironmentId === null ? "" : ` environmentId ${record.targetEnvironmentId}`;
      const verb = record.source === "launch" ? "launched" : "messaged";
      const summaryLabel = record.source === "launch" ? "Launched thread" : "Messaged thread";

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:${prefix}:${key}`),
        threadId: record.callerThreadId,
        messageId: MessageId.make(`message:${prefix}:${key}`),
        text: `The thread you ${verb}, ${record.targetLink ?? record.targetThreadId}, ended: ${status}. Read it with t3_thread_read threadId ${record.targetThreadId}${where}.`,
        notification: {
          source: { kind: "system" },
          outcome:
            status === "completed" || status === "failed"
              ? status
              : status === "cancelled" || status === "interrupted"
                ? "cancelled"
                : "unknown",
          summary: `${summaryLabel} ${status}`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      yield* deleteWatch(record.watchId);
    }).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(
        Effect.sync(() => {
          activeWatches.delete(record.watchId);
        }),
      ),
    );
  });

  const watch: ThreadCompletionWatchService["Service"]["watch"] = Effect.fn(
    "ThreadCompletionWatchService.watch",
  )(function* (input) {
    const now = yield* DateTime.now;
    const createdAt = DateTime.formatIso(now);
    const expiresAt = DateTime.formatIso(
      DateTime.addDuration(now, Duration.millis(NOTICE_WAIT_MS)),
    );
    const targetEnvironmentId = input.targetEnvironmentId ?? null;
    const watchId = watchKeyFor({
      callerThreadId: input.callerThreadId,
      targetEnvironmentId,
      targetThreadId: input.targetThreadId,
      targetRunId: input.targetRunId,
    });
    const record: WatchRecord = {
      watchId,
      callerThreadId: input.callerThreadId,
      callerProviderInstanceId: input.callerProviderInstanceId ?? null,
      targetEnvironmentId,
      targetProjectId: input.targetProjectId ?? null,
      targetThreadId: input.targetThreadId,
      targetRunId: input.targetRunId,
      targetLink: input.targetLink ?? null,
      source: input.source,
      expiresAt,
    };
    yield* sql`
      INSERT OR IGNORE INTO thread_completion_watches (
        watch_id,
        caller_thread_id,
        caller_provider_instance_id,
        target_environment_id,
        target_project_id,
        target_thread_id,
        target_run_id,
        target_link,
        source,
        created_at,
        expires_at
      ) VALUES (
        ${record.watchId},
        ${record.callerThreadId},
        ${record.callerProviderInstanceId},
        ${record.targetEnvironmentId},
        ${record.targetProjectId},
        ${record.targetThreadId},
        ${record.targetRunId},
        ${record.targetLink},
        ${record.source},
        ${createdAt},
        ${record.expiresAt}
      )
    `.pipe(Effect.ignoreCause({ log: true }));
    yield* forkWatch(record);
  });

  const start: ThreadCompletionWatchService["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`DELETE FROM thread_completion_watches WHERE expires_at <= ${nowIso}`;
        const rows = yield* sql<PersistedWatchRow>`
          SELECT
            watch_id,
            caller_thread_id,
            caller_provider_instance_id,
            target_environment_id,
            target_project_id,
            target_thread_id,
            target_run_id,
            target_link,
            source,
            created_at,
            expires_at
          FROM thread_completion_watches
          ORDER BY created_at ASC
        `;
        yield* Effect.forEach(rows.map(toWatchRecord), (record) => forkWatch(record), {
          concurrency: "unbounded",
          discard: true,
        });
      }).pipe(Effect.ignoreCause({ log: true })),
    );

  const drain: ThreadCompletionWatchService["Service"]["drain"] = Effect.gen(function* () {
    while (activeWatches.size > 0) {
      const fibers = Array.from(activeWatches.values());
      yield* Effect.forEach(fibers, Fiber.await, { concurrency: "unbounded", discard: true });
    }
  });

  return ThreadCompletionWatchService.of({ watch, start, drain });
});

export const layer = Layer.effect(ThreadCompletionWatchService, make);
