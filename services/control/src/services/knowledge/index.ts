// Knowledge service wiring (E1): builds the embedder, model, blob store and `knowledge` queue for an app context.
import type { Ctx } from "../../context";
import { ControlBlobAdapter } from "./blobs";
import { type KnowledgeDeps, setKnowledge } from "./deps";
import { FakeEmbedder, LiteLLMEmbedder } from "./embed";
import { runKnowledgeJob } from "./ingest";
import { LiteLLMChat } from "./llm";
import { BullKnowledgeQueue, InlineQueue } from "./queue";
import { bullPrefix } from "../../lib/redis";

export { kdeps, type KnowledgeDeps } from "./deps";
export { FakeEmbedder, LiteLLMEmbedder, EMBED_DIMS, type Embedder, cosine, terms } from "./embed";
export { FakeLlm, type Llm } from "./llm";
export { chunkText, estimateTokens } from "./chunk";
export { ControlBlobAdapter, controlKey, MemoryBlobStore, FsBlobStore, type BlobStore } from "./blobs";
export { InlineQueue, BullKnowledgeQueue, type KnowledgeQueue } from "./queue";

export function initKnowledge(ctx: Ctx, o: { jobs: boolean; overrides?: Partial<KnowledgeDeps> }): () => Promise<void> {
  const env = ctx.env;
  const ov = o.overrides ?? {};
  const proxy = env.MODEL_PROXY_URL && env.LITELLM_MASTER_KEY ? { baseUrl: env.MODEL_PROXY_URL, apiKey: env.LITELLM_MASTER_KEY } : null;
  let embedder = ov.embedder;
  if (!embedder) {
    if (proxy) embedder = new LiteLLMEmbedder({ ...proxy, model: env.KNOWLEDGE_EMBED_MODEL, fetch: ctx.fetch, inputType: env.KNOWLEDGE_EMBED_INPUT_TYPE === "1" });
    else {
      if (env.NODE_ENV === "production") ctx.log.warn("knowledge: MODEL_PROXY_URL unset, using the offline FakeEmbedder (search quality is keyword-level)");
      embedder = new FakeEmbedder();
    }
  }
  const llm = ov.llm !== undefined ? ov.llm : proxy ? new LiteLLMChat({ ...proxy, model: env.KNOWLEDGE_CHAT_MODEL, fetch: ctx.fetch }) : null;
  const run = (job: Parameters<typeof runKnowledgeJob>[1]) => runKnowledgeJob(ctx, job);
  const queue = ov.queue ?? (o.jobs || env.KNOWLEDGE_QUEUE === "bullmq"
    ? new BullKnowledgeQueue({ redisUrl: env.REDIS_URL, queueConn: ctx.bullRedis?.(), run, worker: o.jobs, prefix: bullPrefix(), log: ctx.log })
    : new InlineQueue(run, ctx.log));
  const deps: KnowledgeDeps = {
    embedder, llm, queue, blobs: ov.blobs ?? new ControlBlobAdapter(ctx.blobs),
    connectorFetch: ov.connectorFetch, connectors: ov.connectors, token: ov.token,
  };
  setKnowledge(ctx, deps);
  return () => queue.close();
}
