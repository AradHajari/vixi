/**
 * Optional local embeddings: BAAI bge-small-en-v1.5 (int8 ONNX, 384-dim) on onnxruntime-node.
 * The runtime is an optional peer, loaded lazily, and the model is only fetched when the caller
 * opts in, from a pinned revision with every file checked against a pinned SHA-256.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import type * as Ort from "onnxruntime-node";

import type { EmbedAdapter } from "../core/embed.ts";
import { downloadModelFiles, missingModelFiles, type ModelFile } from "./download.ts";
import { createWordPieceTokenizer, parseVocab } from "./tokenizer.ts";

export * from "./download.ts";
export * from "./tokenizer.ts";

const BGE_REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3";

export const BGE_SMALL = {
  model: "bge-small-en-v1.5-int8",
  dim: 384,
  dirName: "bge-small-en-v1.5",
  repo: "Xenova/bge-small-en-v1.5",
  revision: BGE_REVISION,
  baseUrl: `https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/${BGE_REVISION}/`,
  maxTokens: 512,
  /** bge's retrieval instruction: prefixed to queries only, never to stored passages. */
  queryInstruction: "Represent this sentence for searching relevant passages: ",
  files: [
    {
      name: "model_quantized.onnx",
      remote: "onnx/model_quantized.onnx",
      sha256: "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
      size: 34_014_426,
    },
    {
      name: "vocab.txt",
      remote: "vocab.txt",
      sha256: "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3",
      size: 231_508,
    },
  ] satisfies ReadonlyArray<ModelFile>,
} as const;

export interface OnnxEmbedder extends EmbedAdapter {
  /** Embeds a search query with bge's query instruction. Use `embed` for stored text. */
  readonly embedQuery: (text: string) => Promise<Float32Array>;
}

const BATCH = 16;

const loadRuntime = async (): Promise<typeof Ort | null> => {
  try {
    return await import("onnxruntime-node");
  } catch {
    return null;
  }
};

const sessions = new Map<string, Promise<Ort.InferenceSession>>();

const sessionFor = (ort: typeof Ort, modelPath: string): Promise<Ort.InferenceSession> => {
  let session = sessions.get(modelPath);
  if (session === undefined) {
    // Embedding runs beside a live server; leave most cores to it.
    const threads = Math.max(1, Math.min(4, Math.floor(NodeOS.availableParallelism() / 2)));
    session = ort.InferenceSession.create(modelPath, {
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
    });
    session.catch(() => sessions.delete(modelPath));
    sessions.set(modelPath, session);
  }
  return session;
};

const normalize = (vector: Float32Array): Float32Array => {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  for (let index = 0; index < vector.length; index += 1) vector[index]! /= norm;
  return vector;
};

const embedBatch = async (
  ort: typeof Ort,
  session: Ort.InferenceSession,
  encodings: ReadonlyArray<ReadonlyArray<number>>,
): Promise<ReadonlyArray<Float32Array>> => {
  const rows = encodings.length;
  const length = Math.max(...encodings.map((ids) => ids.length));
  const inputIds = new BigInt64Array(rows * length);
  const mask = new BigInt64Array(rows * length);
  for (const [row, ids] of encodings.entries()) {
    for (const [column, id] of ids.entries()) {
      inputIds[row * length + column] = BigInt(id);
      mask[row * length + column] = 1n;
    }
  }
  const dims = [rows, length];
  const available: Record<string, Ort.Tensor> = {
    input_ids: new ort.Tensor("int64", inputIds, dims),
    attention_mask: new ort.Tensor("int64", mask, dims),
    token_type_ids: new ort.Tensor("int64", new BigInt64Array(rows * length), dims),
  };
  const feeds = Object.fromEntries(
    session.inputNames.flatMap((name) => (available[name] ? [[name, available[name]]] : [])),
  );
  const output = await session.run(feeds);
  const hidden = output.last_hidden_state ?? output[session.outputNames[0]!];
  const dim = hidden?.dims[2];
  if (hidden === undefined || dim !== BGE_SMALL.dim) {
    throw new Error(`Unexpected embedding output shape ${JSON.stringify(hidden?.dims)}.`);
  }
  const data = hidden.data as Float32Array;
  // CLS pooling: bge uses the first token's hidden state, then L2-normalizes.
  return encodings.map((_, row) =>
    normalize(data.slice(row * length * dim, row * length * dim + dim)),
  );
};

/**
 * Null when onnxruntime-node is not installed, or when the model is absent and `download` is
 * not set. With `download: true`, a failed or unverifiable download rejects.
 */
export const createOnnxEmbedder = async (options: {
  readonly modelsDir: string;
  readonly download?: boolean | undefined;
  readonly onProgress?: ((done: number, total: number) => void) | undefined;
  readonly baseUrl?: string | undefined;
}): Promise<OnnxEmbedder | null> => {
  const dir = NodePath.join(options.modelsDir, BGE_SMALL.dirName);
  const absent = missingModelFiles(dir, BGE_SMALL.files).length > 0;
  if (absent && options.download !== true) return null;
  const ort = await loadRuntime();
  if (ort === null) return null;
  if (absent) {
    await downloadModelFiles({
      dir,
      baseUrl: options.baseUrl ?? BGE_SMALL.baseUrl,
      files: BGE_SMALL.files,
      onProgress: options.onProgress,
    });
  }
  const tokenizer = createWordPieceTokenizer(
    parseVocab(NodeFS.readFileSync(NodePath.join(dir, "vocab.txt"), "utf8")),
  );
  const session = await sessionFor(ort, NodePath.join(dir, "model_quantized.onnx"));

  const embed = async (texts: ReadonlyArray<string>) => {
    const encodings = texts.map((text) => tokenizer.encode(text, BGE_SMALL.maxTokens).ids);
    // Batching similar lengths together keeps padding small.
    const order = encodings
      .map((_, index) => index)
      .sort((a, b) => encodings[a]!.length - encodings[b]!.length);
    const vectors = Array.from<Float32Array>({ length: texts.length });
    for (let start = 0; start < order.length; start += BATCH) {
      const slice = order.slice(start, start + BATCH);
      const batch = await embedBatch(
        ort,
        session,
        slice.map((index) => encodings[index]!),
      );
      for (const [position, index] of slice.entries()) vectors[index] = batch[position]!;
    }
    return vectors;
  };

  return {
    model: BGE_SMALL.model,
    dim: BGE_SMALL.dim,
    embed,
    embedQuery: async (text) => (await embed([BGE_SMALL.queryInstruction + text]))[0]!,
  };
};

/** The two store methods a backfill needs; `MemoryStore` satisfies this. */
export interface EmbeddingSink {
  readonly missingEmbeddings: (
    model: string,
    limit: number,
  ) => ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly putEmbeddings: (
    model: string,
    rows: ReadonlyArray<{ readonly id: string; readonly vector: Float32Array }>,
  ) => void;
}

/** Embeds every item the store lacks a vector for, yielding to the event loop between batches. */
export const backfillEmbeddings = async (
  store: EmbeddingSink,
  embedder: EmbedAdapter,
  options: { readonly batch?: number | undefined } = {},
): Promise<number> => {
  const size = Math.max(1, options.batch ?? 32);
  const done = new Set<string>();
  let count = 0;
  for (;;) {
    const rows = store.missingEmbeddings(embedder.model, size);
    // A store that keeps returning rows it was just given would otherwise loop forever.
    if (rows.every((row) => done.has(row.id))) return count;
    const vectors = await embedder.embed(rows.map((row) => row.text));
    store.putEmbeddings(
      embedder.model,
      rows.map((row, index) => ({ id: row.id, vector: vectors[index]! })),
    );
    for (const row of rows) {
      if (!done.has(row.id)) count += 1;
      done.add(row.id);
    }
    await NodeTimersPromises.setImmediate();
  }
};
