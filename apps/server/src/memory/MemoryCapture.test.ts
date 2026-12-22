import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { TextGenerationError, ThreadId } from "@t3tools/contracts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as MemoryService from "@vixi/memory/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as MemoryCapture from "./MemoryCapture.ts";
import * as MemoryLayer from "./MemoryLayer.ts";

const threadId = ThreadId.make("thread:capture");
const context = { threadId };

const layerWith = (reply: (prompt: string) => Effect.Effect<string, TextGenerationError>) => {
  const prompts: Array<string> = [];
  const textGeneration = TextGeneration.TextGeneration.of({
    ...TextGenerationOperations.fromRunner("Test", (request) =>
      Effect.fail(new TextGenerationError({ operation: request.operation, detail: "unused" })),
    ),
    generateMemoryCapture: (input) => {
      prompts.push(input.prompt);
      return reply(input.prompt).pipe(Effect.map((raw) => JSON.parse(raw)));
    },
  });
  const layer = MemoryCapture.layer.pipe(
    Layer.provideMerge(MemoryLayer.layerTest),
    Layer.provide(Layer.succeed(TextGeneration.TextGeneration, textGeneration)),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(NodeServices.layer),
  );
  return { layer, prompts };
};

const capture = (text: string) =>
  Effect.gen(function* () {
    const memoryCapture = yield* MemoryCapture.MemoryCapture;
    return yield* memoryCapture.capture({ threadId, turnId: "run:1", text, context });
  });

describe("MemoryCapture", () => {
  it.effect("skips questions and secrets without asking a model", () => {
    const { layer, prompts } = layerWith(() => Effect.succeed('{"memories":[]}'));
    return Effect.gen(function* () {
      assert.isNull(yield* capture("Should we always use pnpm in this repo?"));
      assert.isNull(
        yield* capture("I always deploy with token=ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
      );
      assert.lengthOf(prompts, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("remembers an accepted statement as extracted memory with its turn", () => {
    const { layer, prompts } = layerWith(() =>
      Effect.succeed(
        // The store turns the first one away as passing work; the second must still be saved.
        '{"memories":[{"statement":"Currently fixing PR #123 for the login page","kind":"fact"},{"statement":"Prefers pnpm over npm","kind":"preference"}]}',
      ),
    );
    return Effect.gen(function* () {
      const event = yield* capture("I always use pnpm instead of npm.");
      assert.lengthOf(prompts, 1);
      assert.include(prompts[0], "I always use pnpm instead of npm.");
      assert.deepStrictEqual(
        event?.items.map(({ text, status }) => ({ text, status })),
        [{ text: "Prefers pnpm over npm", status: "added" }],
      );
      const memory = yield* MemoryService.MemoryService;
      const detail = yield* memory.get(event!.items[0]!.id);
      assert.equal(detail.memory.origin, "extractor");
      assert.equal(detail.episodes[0]?.threadId, threadId);
      assert.equal(detail.episodes[0]?.turnId, "run:1");
    }).pipe(Effect.provide(layer));
  });

  it.effect("swallows a failed extraction", () => {
    const { layer } = layerWith(() =>
      Effect.fail(
        new TextGenerationError({
          operation: "generateMemoryCapture",
          detail: "No provider is available.",
        }),
      ),
    );
    return Effect.gen(function* () {
      assert.isNull(yield* capture("I always use pnpm instead of npm."));
      const memory = yield* MemoryService.MemoryService;
      assert.equal((yield* memory.list({})).total, 0);
    }).pipe(Effect.provide(layer));
  });
});
