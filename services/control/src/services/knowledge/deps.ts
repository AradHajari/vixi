// Knowledge service dependencies, attached to the app context without widening Ctx (other modules don't need them).
import type { Ctx } from "../../context";
import type { BlobStore } from "./blobs";
import type { Connector, ConnectorEnv } from "./connectors/types";
import type { Embedder } from "./embed";
import type { Llm } from "./llm";
import type { KnowledgeQueue } from "./queue";

export interface KnowledgeDeps {
  embedder: Embedder;
  /** null when no model proxy is configured: answers/drafts return 501, search still works. */
  llm: Llm | null;
  blobs: BlobStore;
  queue: KnowledgeQueue;
  /** Connector HTTP (tests pass a fixture replayer). Defaults to ctx.fetch. */
  connectorFetch?: typeof fetch;
  /** Tests: replace a provider's connector factory. */
  connectors?: Partial<Record<string, (env: ConnectorEnv) => Connector>>;
  /** Tests: bypass the vault for connector tokens. */
  token?: (source: { id: string; provider: string; connectionRef: string | null }) => Promise<string>;
}

const registry = new WeakMap<object, KnowledgeDeps>();
export function setKnowledge(ctx: Ctx, deps: KnowledgeDeps) { registry.set(ctx, deps); }
export function kdeps(ctx: Ctx): KnowledgeDeps {
  const d = registry.get(ctx);
  if (!d) throw new Error("knowledge service not initialised");
  return d;
}
