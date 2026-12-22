import type { MemoryCaptureEvent, MemoryCaptureItem, ThreadId } from "@t3tools/contracts";
import {
  CAPTURE_NEARBY,
  buildCapturePrompt,
  captureGate,
  sanitizeCaptureItems,
  type LlmAdapter,
  type ScopeContext,
} from "@vixi/memory";
import * as MemoryService from "@vixi/memory/effect";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

const CAPTURE_TIMEOUT = "90 seconds";
const REASONING_TIMEOUT = "2 minutes";
const NEARBY_BUDGET = 600;

export class MemoryCapture extends Context.Service<
  MemoryCapture,
  {
    /**
     * Ends a provider turn: strengthens the memory it was given and, in the background, saves
     * lasting statements from its user message.
     */
    readonly settleTurn: (input: {
      readonly threadId: ThreadId;
      readonly runId: string;
    }) => Effect.Effect<void>;
    /** Gate, extract and remember from one user message. Null when nothing was written; never fails. */
    readonly capture: (input: {
      readonly threadId: ThreadId;
      readonly turnId: string;
      readonly text: string;
      readonly context: ScopeContext;
    }) => Effect.Effect<MemoryCaptureEvent | null>;
    readonly events: Stream.Stream<MemoryCaptureEvent>;
  }
>()("t3/memory/MemoryCapture") {}

const make = Effect.gen(function* () {
  const memory = yield* MemoryService.MemoryService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const pubsub = yield* PubSub.unbounded<MemoryCaptureEvent>();
  const scope = yield* Effect.scope;

  const extract = Effect.fn("MemoryCapture.extract")(function* (input: {
    readonly threadId: ThreadId;
    readonly turnId: string;
    readonly text: string;
    readonly context: ScopeContext;
  }) {
    const settings = yield* serverSettings.getSettings;
    if (!settings.memoryCaptureEnabled || !captureGate(input.text).ok) return null;
    const nearby = yield* memory.recall({
      query: input.text,
      context: input.context,
      budget: NEARBY_BUDGET,
    });
    // Providers run in a working directory; extraction must not read a checkout.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-memory-capture-" });
    const generated = yield* textGeneration.generateMemoryCapture({
      cwd,
      prompt: buildCapturePrompt({
        userText: input.text,
        nearby: nearby.candidates.slice(0, CAPTURE_NEARBY).map((candidate) => candidate.memory),
      }),
      modelSelection: settings.textGenerationModelSelection,
    });
    const items: Array<MemoryCaptureItem> = [];
    for (const { statement, kind } of sanitizeCaptureItems(generated.memories)) {
      // The store's novelty and slot rules decide between new, reinforced and superseding.
      const result = yield* memory
        .remember({ statement, kind, origin: "extractor" }, input.context, {
          sourceKind: "capture",
          threadId: input.threadId,
          turnId: input.turnId,
        })
        .pipe(Effect.option);
      if (Option.isNone(result) || result.value.status === "rejected") continue;
      const { status, memory: saved, superseded } = result.value;
      items.push({
        id: saved.id,
        text: saved.text,
        status: status === "created" ? "added" : status,
        supersededIds: superseded.map((old) => old.id),
      });
    }
    if (items.length === 0) return null;
    const event = {
      threadId: input.threadId,
      items,
      at: DateTime.toEpochMillis(yield* DateTime.now),
    } satisfies MemoryCaptureEvent;
    yield* PubSub.publish(pubsub, event);
    return event;
  }, Effect.scoped);

  const capture: MemoryCapture["Service"]["capture"] = (input) =>
    extract(input).pipe(
      Effect.timeoutOption(CAPTURE_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.catchCause((cause) =>
        Effect.logDebug("Memory capture skipped", { threadId: input.threadId, cause }).pipe(
          Effect.as(null),
        ),
      ),
    );

  const settleTurn = Effect.fn("MemoryCapture.settleTurn")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: string;
  }) {
    const pending = yield* memory
      .settleTurn(input.runId)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Memory turn settle failed", { cause }).pipe(Effect.as(undefined)),
        ),
      );
    if (pending === undefined) return;
    yield* Effect.forkIn(
      capture({
        threadId: input.threadId,
        turnId: input.runId,
        text: pending.text,
        context: pending.context,
      }),
      scope,
    );
  });

  const reason = Effect.fn("MemoryCapture.reason")(
    function* (prompt: string) {
      const settings = yield* serverSettings.getSettings;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-memory-reasoning-" });
      const generated = yield* textGeneration.generateMemoryReasoning({
        cwd,
        prompt,
        modelSelection: settings.textGenerationModelSelection,
      });
      return generated.text;
    },
    Effect.scoped,
    Effect.timeout(REASONING_TIMEOUT),
    Effect.tapCause((cause) => Effect.logDebug("Memory reasoning failed", { cause })),
  );
  // Consolidation treats a rejection (no provider, unsupported, timeout) as "use the heuristics".
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const llm: LlmAdapter = {
    complete: (prompt, options) => runPromise(reason(prompt), { signal: options?.signal }),
  };
  yield* memory.setLlmAdapter(llm);
  yield* Effect.addFinalizer(() => memory.setLlmAdapter(null));

  return MemoryCapture.of({ settleTurn, capture, events: Stream.fromPubSub(pubsub) });
});

export const layer = Layer.effect(MemoryCapture, make);

/** Settles each provider turn when its run completes. */
export const layerReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const memoryCapture = yield* MemoryCapture;
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? memoryCapture.settleTurn({ threadId: event.threadId, runId: event.payload.id })
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("memory turn event stream failed", { cause }),
        ),
      ),
    );
  }),
);
