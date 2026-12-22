// One lazily loaded local embedder per process, shared by the CLI, the MCP server and the UI server.
// Everything works without it: every failure or delay here means plain lexical recall.
import type { MemoryStore } from "../core/store.ts";
import {
  backfillEmbeddings,
  BGE_SMALL,
  createOnnxEmbedder,
  type OnnxEmbedder,
} from "../embed-onnx/index.ts";

export const QUERY_EMBED_TIMEOUT_MS = 150;
/** Loading the model takes most of a second, once; the first query waits for it up to this long. */
const LOAD_WAIT_MS = 3_000;
/** Small batches, so a query arriving during a backfill still embeds within its timeout. */
const BACKFILL_BATCH = 8;

export interface QueryEmbedding {
  readonly queryVector?: Float32Array | undefined;
  readonly embModel?: string | undefined;
}

export interface CliEmbedder {
  /** Empty when there is no model or it is too slow: spread it into a recall request either way. */
  readonly embedQuery: (text: string) => Promise<QueryEmbedding>;
  /** Embeds whatever the store lacks. Calls during a run are coalesced; never rejects, even once the store closes. */
  readonly backfill: (store: MemoryStore) => Promise<void>;
}

const within = <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });

export const createCliEmbedder = (options: {
  readonly modelsDir: string;
  readonly timeoutMs?: number | undefined;
  readonly load?: (() => Promise<OnnxEmbedder | null>) | undefined;
}): CliEmbedder => {
  const load = options.load ?? (() => createOnnxEmbedder({ modelsDir: options.modelsDir }));
  let loading: Promise<OnnxEmbedder | null> | undefined;
  const ready = () =>
    (loading ??= load().then(
      (embedder) => {
        // The model may be downloaded later, while this process runs.
        if (embedder === null) loading = undefined;
        return embedder;
      },
      () => null,
    ));

  let running: Promise<void> | undefined;
  let again = false;
  const run = async (store: MemoryStore) => {
    do {
      again = false;
      // Cheap check first: a store with nothing to embed never loads the model.
      if (store.missingEmbeddings(BGE_SMALL.model, 1).length === 0) continue;
      const embedder = await ready();
      if (embedder === null) return;
      await backfillEmbeddings(store, embedder, { batch: BACKFILL_BATCH });
    } while (again);
  };

  return {
    embedQuery: async (text) => {
      const embedder = await within(ready(), LOAD_WAIT_MS);
      if (embedder === null) return {};
      const queryVector = await within(
        embedder.embedQuery(text),
        options.timeoutMs ?? QUERY_EMBED_TIMEOUT_MS,
      );
      return queryVector === null ? {} : { queryVector, embModel: embedder.model };
    },
    backfill: (store) => {
      again = true;
      running ??= run(store)
        .catch(() => {})
        .finally(() => {
          running = undefined;
        });
      return running;
    },
  };
};
