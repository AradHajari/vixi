import { afterEach, describe, expect, it } from "vite-plus/test";

import { BGE_SMALL, type OnnxEmbedder } from "../embed-onnx/index.ts";
import { memoryStore, T0 } from "../core/testHelpers.ts";
import type { MemoryStore } from "../core/store.ts";
import { createCliEmbedder } from "./embedder.ts";

const stores: Array<MemoryStore> = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const vector = () => Float32Array.from({ length: BGE_SMALL.dim }, (_, index) => index + 1);
const model = (overrides: Partial<OnnxEmbedder> = {}): OnnxEmbedder => ({
  model: BGE_SMALL.model,
  dim: BGE_SMALL.dim,
  embed: async (texts) => texts.map(vector),
  embedQuery: async () => vector(),
  ...overrides,
});

describe("shared embedder", () => {
  it("falls back to lexical recall when the model is absent, broken or slow", async () => {
    const answers = await Promise.all(
      [
        async () => null,
        async () => Promise.reject(new Error("corrupt model")),
        async () => model({ embedQuery: () => new Promise(() => {}) }),
      ].map((load) => createCliEmbedder({ modelsDir: "", timeoutMs: 1, load }).embedQuery("q")),
    );
    expect(answers).toEqual([{}, {}, {}]);
  });

  it("loads once, only when needed, and gives new memories vector scores", async () => {
    let loads = 0;
    const embedder = createCliEmbedder({
      modelsDir: "",
      load: async () => {
        loads += 1;
        return model();
      },
    });
    const store = memoryStore("test", { now: T0 });
    stores.push(store);
    await embedder.backfill(store);
    expect(loads).toBe(0);

    store.remember({ statement: "I prefer pnpm over npm", origin: "user" }, {});
    await embedder.backfill(store);
    const result = store.recall({
      query: "installing dependencies",
      context: {},
      ...(await embedder.embedQuery("installing dependencies")),
    });
    expect(result.included[0]?.scores.vectorRank).toBe(1);
    expect(loads).toBe(1);
  });
});
