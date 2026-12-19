import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadWaitResult,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadCompletionWatchService from "./ThreadCompletionWatchService.ts";

const hereId = EnvironmentId.make("env-here");
const remoteEnvId = EnvironmentId.make("env-mbp");
const callerId = ThreadId.make("thread-caller");
const targetId = ThreadId.make("thread-target");
const projectId = ProjectId.make("project-vixi");
const runId = RunId.make("run-target-1");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");

const makeShell = (
  id: ThreadId,
  archivedAt: DateTime.Utc | null = null,
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId,
    title: `Thread ${id}`,
    archivedAt,
    modelSelection: { instanceId: providerInstanceId, model: "claude-opus-5-5" },
  }) as unknown as OrchestrationV2ThreadShell;

const makeCompletedRun = (id: RunId): OrchestrationV2Run =>
  ({
    id,
    status: "completed",
  }) as unknown as OrchestrationV2Run;

const makeEnvironmentLayer = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(hereId),
} as unknown as ServerEnvironment.ServerEnvironment["Service"]);

const countWatches = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM thread_completion_watches
  `;
  return Number(rows[0]?.count ?? 0);
});

describe("ThreadCompletionWatchService", () => {
  it.effect("resumes a persisted local send watch after restart and wakes caller once", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const dispatched: Array<OrchestrationV2Command> = [];
      const notified = yield* Deferred.make<void>();
      let allowFinish = false;
      const finishGate = yield* Deferred.make<void>();

      const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadRecords: (threadId: ThreadId) =>
          Effect.succeed({
            thread: makeShell(threadId),
            runs: [],
          }),
        waitForThread: () =>
          Effect.gen(function* () {
            if (!allowFinish) {
              yield* Deferred.await(finishGate);
            }
            return {
              run: makeCompletedRun(runId),
              resultRun: makeCompletedRun(runId),
              timedOut: false,
            };
          }),
        dispatch: (command: OrchestrationV2Command) =>
          Effect.sync(() => {
            dispatched.push(command);
          }).pipe(Effect.andThen(Deferred.succeed(notified, undefined))),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const base = Layer.mergeAll(threadsLayer, makeEnvironmentLayer);

      // Process 1: register watch, then shut down scope before the target run finishes.
      const scope1 = yield* Scope.make();
      const ctx1 = yield* Layer.buildWithScope(
        ThreadCompletionWatchService.layer.pipe(Layer.provide(base)),
        scope1,
      );
      const service1 = ctx1.mapUnsafe.get(
        ThreadCompletionWatchService.ThreadCompletionWatchService.key,
      ) as ThreadCompletionWatchService.ThreadCompletionWatchService["Service"];
      yield* service1.watch({
        callerThreadId: callerId,
        callerProviderInstanceId: providerInstanceId,
        targetThreadId: targetId,
        targetRunId: runId,
        targetLink: "[Build Memory](t3-thread://v2/env-here/thread-target)",
        source: "send",
      });
      assert.strictEqual(yield* countWatches, 1);
      yield* Scope.close(scope1, undefined as never);
      assert.strictEqual(dispatched.length, 0);

      // Target finishes while server is restarting.
      allowFinish = true;

      // Process 2: fresh service instance resumes watches from SQLite via start().
      const scope2 = yield* Scope.make();
      const ctx2 = yield* Layer.buildWithScope(
        ThreadCompletionWatchService.layer.pipe(Layer.provide(base)),
        scope2,
      );
      const service2 = ctx2.mapUnsafe.get(
        ThreadCompletionWatchService.ThreadCompletionWatchService.key,
      ) as ThreadCompletionWatchService.ThreadCompletionWatchService["Service"];
      yield* Scope.provide(scope2)(service2.start());
      yield* Deferred.await(notified);
      yield* service2.drain;

      assert.strictEqual(dispatched.length, 1);
      const cmd = dispatched[0]!;
      assert.strictEqual(cmd.type, "message.dispatch");
      if (cmd.type === "message.dispatch") {
        assert.strictEqual(cmd.threadId, callerId);
        assert.strictEqual(cmd.commandId, `server:send-notice:here:${targetId}:${runId}`);
        assert.include(cmd.text, "The thread you messaged");
        assert.include(cmd.text, "ended: completed");
      }
      assert.strictEqual(yield* countWatches, 0);
      yield* Scope.close(scope2, undefined as never);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("retries remote watches across transient peer errors and timeout slices", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const dispatched: Array<OrchestrationV2Command> = [];
      const notified = yield* Deferred.make<void>();
      let remoteAttempts = 0;

      const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadRecords: (threadId: ThreadId) =>
          Effect.succeed({ thread: makeShell(threadId), runs: [] }),
        dispatch: (command: OrchestrationV2Command) =>
          Effect.sync(() => {
            dispatched.push(command);
          }).pipe(Effect.andThen(Deferred.succeed(notified, undefined))),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const forwardingLayer = Layer.succeed(PeerForwarding.PeerForwarding, {
        waitForThread: (): Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure> =>
          Effect.suspend(
            (): Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure> => {
              remoteAttempts += 1;
              if (remoteAttempts <= 2) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Peer asleep",
                  }),
                );
              }
              if (remoteAttempts === 3) {
                return Effect.succeed({
                  threadId: targetId,
                  runId,
                  status: "running",
                  timedOut: true,
                });
              }
              return Effect.succeed({
                threadId: targetId,
                runId,
                status: "completed",
                resultRun: { runId, status: "completed" },
                timedOut: false,
              });
            },
          ),
      } as unknown as PeerForwarding.PeerForwarding["Service"]);

      const linksLayer = Layer.succeed(PeerLinks.PeerLinks, {
        get: () => Effect.succeedSome({ environmentId: remoteEnvId }),
      } as unknown as PeerLinks.PeerLinks["Service"]);

      const layer = ThreadCompletionWatchService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(threadsLayer, forwardingLayer, linksLayer, makeEnvironmentLayer),
        ),
      );

      yield* Effect.gen(function* () {
        const watches = yield* ThreadCompletionWatchService.ThreadCompletionWatchService;
        yield* watches.watch({
          callerThreadId: callerId,
          callerProviderInstanceId: providerInstanceId,
          targetEnvironmentId: remoteEnvId,
          targetThreadId: targetId,
          targetRunId: runId,
          targetLink: "[Remote Memory](t3-thread://v2/env-mbp/thread-target)",
          source: "send",
        });
        yield* Deferred.await(notified);
        yield* watches.drain;
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(ThreadCompletionWatchService.WatchRetrySchedule, Schedule.recurs(10)),
        Effect.provideService(ThreadCompletionWatchService.RemotePollDelay, Duration.zero),
      );

      assert.strictEqual(remoteAttempts, 4);
      assert.strictEqual(dispatched.length, 1);
      const cmd = dispatched[0]!;
      assert.strictEqual(cmd.type, "message.dispatch");
      if (cmd.type === "message.dispatch") {
        assert.include(cmd.text, `environmentId ${remoteEnvId}`);
        assert.strictEqual(cmd.commandId, `server:send-notice:${remoteEnvId}:${targetId}:${runId}`);
      }
      assert.strictEqual(yield* countWatches, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops watch cleanly without notifying when caller thread is archived", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const dispatched: Array<OrchestrationV2Command> = [];
      const cleaned = yield* Deferred.make<void>();

      const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadRecords: (threadId: ThreadId) =>
          Effect.succeed({
            thread: makeShell(threadId, DateTime.makeUnsafe("2026-12-19T00:00:00.000Z")),
            runs: [],
          }).pipe(Effect.tap(() => Deferred.succeed(cleaned, undefined))),
        dispatch: (command: OrchestrationV2Command) =>
          Effect.sync(() => {
            dispatched.push(command);
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const layer = ThreadCompletionWatchService.layer.pipe(
        Layer.provide(Layer.mergeAll(threadsLayer, makeEnvironmentLayer)),
      );

      yield* Effect.gen(function* () {
        const watches = yield* ThreadCompletionWatchService.ThreadCompletionWatchService;
        yield* watches.watch({
          callerThreadId: callerId,
          targetThreadId: targetId,
          targetRunId: runId,
          source: "launch",
        });
        yield* Deferred.await(cleaned);
        yield* watches.drain;
      }).pipe(Effect.provide(layer));

      assert.strictEqual(dispatched.length, 0);
      assert.strictEqual(yield* countWatches, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
