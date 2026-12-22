import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  scopeKind,
  type AdmissionReason,
  type MemoryView,
  type Provenance,
  type ScopeContext,
} from "@vixi/memory";
import * as MemoryService from "@vixi/memory/effect";
import * as Effect from "effect/Effect";

import { resolveScopeContext } from "../../../memory/MemoryRpc.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MemoryToolkit } from "./tools.ts";

const failure = (error: MemoryService.MemoryServiceError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "failed" ? "orchestration_error" : "invalid_request",
    message: error.detail,
  });

const line = (memory: MemoryView) => ({
  id: memory.id,
  kind: memory.kind,
  text: memory.text,
  scope: memory.scope,
  weight: Math.round(memory.weight * 100) / 100,
  pinned: memory.pinned,
});

/** The same words `@vixi/memory`'s own MCP server answers with. */
const rejectedMessage = (reason: AdmissionReason) =>
  `Not saved: ${
    reason === "transient_task"
      ? "this looks like transient or time-bound work rather than a durable fact"
      : "this does not look like a durable fact about the user or this work"
  }. Do not retry or rephrase it. If the user explicitly asked to remember it, call again with explicit: true.`;

/** The calling thread's scope chain; callers outside a thread see only personal and global memory. */
const callerContext = Effect.fn("MemoryTools.callerContext")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return { context: {} as ScopeContext, provenance: undefined };
  const context = yield* resolveScopeContext({ threadId: scope.thread.threadId });
  const provenance: Provenance = {
    sourceKind: "mcp",
    threadId: scope.thread.threadId,
    provider: scope.thread.providerInstanceId,
  };
  return { context, provenance };
});

export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  memory_recall: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const { context } = yield* callerContext();
      const result = yield* memory.recall({
        query: input.query,
        context,
        budget: input.budget ?? 400,
        aroundEntityId: input.aroundEntityId,
      });
      const included = result.included.filter(
        (candidate) =>
          input.scope === undefined || scopeKind(candidate.memory.scope) === input.scope,
      );
      // What the agent was handed counts as used: it strengthens them and links them together.
      yield* memory
        .markUsed(included.map((candidate) => candidate.memory.id))
        .pipe(Effect.orElseSucceed(() => undefined));
      return {
        memories: included.map((candidate) => line(candidate.memory)),
        text: included.map((candidate) => candidate.line).join("\n"),
        ...(input.explain === true
          ? {
              explain: {
                seeds: result.seeds.slice(0, 12).map(({ label, type, ranks }) => ({
                  label,
                  type,
                  ranks,
                })),
                ranked: result.candidates.slice(0, 20).map((candidate) => ({
                  id: candidate.memory.id,
                  final: Math.round(candidate.scores.final * 1000) / 1000,
                  rel: Math.round(candidate.scores.relNorm * 100) / 100,
                  ppr: Math.round(candidate.scores.pprNorm * 100) / 100,
                  weight: Math.round(candidate.scores.weight * 100) / 100,
                  scope: candidate.scores.scope,
                  included: candidate.included,
                  reason: candidate.reason,
                })),
                budget: result.budget,
              },
            }
          : {}),
      };
    }).pipe(Effect.mapError(failure)),
  ),
  memory_remember: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const { context, provenance } = yield* callerContext();
      const result = yield* memory.remember(
        {
          statement: input.statement,
          origin: "agent",
          kind: input.kind,
          about: input.about,
          scope: input.scope,
          pin: input.pin,
          sensitivity: input.sensitivity,
          explicit: input.explicit,
        },
        context,
        provenance,
      );
      // An ordinary answer, not a failure: agents retry failures.
      if (result.status === "rejected") {
        return { ...result, message: rejectedMessage(result.reason) };
      }
      return {
        status: result.status,
        memory: line(result.memory),
        superseded: result.superseded.map(line),
      };
    }).pipe(Effect.mapError(failure)),
  ),
  memory_correct: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const { context, provenance } = yield* callerContext();
      const result = yield* memory.correct(
        input.targetIdOrQuery,
        input.replacement,
        context,
        "agent",
        provenance === undefined ? undefined : { ...provenance, quote: input.reason },
      );
      return { memory: line(result.memory), superseded: result.superseded.map(line) };
    }).pipe(Effect.mapError(failure)),
  ),
  memory_forget: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const { context } = yield* callerContext();
      const forgotten = yield* memory.forget(input.targetIdOrQuery, input.mode, context);
      return { forgotten: line(forgotten), mode: input.mode };
    }).pipe(Effect.mapError(failure)),
  ),
});
