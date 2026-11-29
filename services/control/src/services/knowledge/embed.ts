// 1024-dim text embeddings (CONTRACT §1.2 `vector(1024)`). Production: LiteLLM `/embeddings` with the `embed` alias
// (gemini-embedding-2 at 1024 dims, services/model-proxy/config.yaml). Tests and dev without a proxy: FakeEmbedder, a
// deterministic hashed bag-of-words, so "shares words" ⇒ "similar" and semantic tests mean something.
// Exported for reuse (Education).
import { upstream } from "../../lib/errors";

export const EMBED_DIMS = 1024;
export type EmbedKind = "document" | "query";

export interface Embedder {
  readonly dims: number;
  readonly model: string;
  /** One vector per input, each of length `dims`, L2-normalized. */
  embed(texts: string[], kind?: EmbedKind): Promise<number[][]>;
}

const STOP = new Set(("a an and are as at be but by can do does for from has have how i if in into is it its me my of on or our " +
  "so that the their them then there these they this to was we were what when where which who whom why will with you your").split(" "));

/** Lowercased word tokens with a tiny suffix stemmer (plural / -ing / -ed), stopwords removed. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (raw.length < 2 || STOP.has(raw)) continue;
    let w = raw;
    if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
    else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

function fnv1a(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

export function normalize(v: number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return n ? v.map((x) => x / n) : v;
}

export function cosine(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** Deterministic: each term adds ±1 at a hashed index (plus a weaker bigram feature). Empty text → a fixed unit vector. */
export class FakeEmbedder implements Embedder {
  readonly dims = EMBED_DIMS;
  readonly model = "fake-bow-1024";
  async embed(texts: string[]): Promise<number[][]> { return texts.map((t) => this.one(t)); }
  one(text: string): number[] {
    const v = new Array<number>(EMBED_DIMS).fill(0);
    const ts = terms(text);
    const add = (feat: string, w: number) => { const h = fnv1a(feat); v[h % EMBED_DIMS]! += (h & 0x80000000 ? -1 : 1) * w; };
    for (const t of ts) add(t, 1);
    for (let i = 1; i < ts.length; i++) add(`${ts[i - 1]}_${ts[i]}`, 0.35);
    if (!ts.length) v[0] = 1;
    return normalize(v);
  }
}

/** LiteLLM `/embeddings` (OpenAI-compatible). Batches inputs; checks the dimension. */
export class LiteLLMEmbedder implements Embedder {
  readonly dims = EMBED_DIMS;
  /** inputType: send Cohere's `input_type` (search_query / search_document). Gemini via LiteLLM ignores or rejects it
   *  ("extraneous key [input_type]"; LiteLLM's drop_params doesn't remove it), so only for a Cohere `embed` alias. */
  constructor(private o: { baseUrl: string; apiKey: string; model?: string; fetch: typeof fetch; batch?: number; user?: string; inputType?: boolean }) {}
  get model() { return this.o.model ?? "embed"; }
  async embed(texts: string[], kind: EmbedKind = "document"): Promise<number[][]> {
    const out: number[][] = [];
    const size = this.o.batch ?? 32;
    for (let i = 0; i < texts.length; i += size) {
      const batch = texts.slice(i, i + size).map((t) => t.slice(0, 30_000) || " ");
      const res = await this.o.fetch(`${this.o.baseUrl.replace(/\/$/, "")}/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
        // dimensions: gemini-embedding-2 honours dimensions=1024 (outputDimensionality).
        body: JSON.stringify({ model: this.model, input: batch, dimensions: EMBED_DIMS, encoding_format: "float",
          ...(this.o.inputType ? { input_type: kind === "query" ? "search_query" : "search_document" } : {}), ...(this.o.user ? { user: this.o.user } : {}) }),
      });
      if (!res.ok) throw upstream(`Embedding service returned ${res.status}`);
      const body = (await res.json()) as { data?: Array<{ embedding: number[]; index?: number }> };
      const data = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (data.length !== batch.length) throw upstream("Embedding service returned the wrong number of vectors");
      for (const d of data) {
        if (!Array.isArray(d.embedding) || d.embedding.length !== EMBED_DIMS) throw upstream(`Embedding has ${d.embedding?.length} dims, expected ${EMBED_DIMS}`);
        out.push(normalize(d.embedding));
      }
    }
    return out;
  }
}

/** pgvector literal for a parameter: '[0.1,0.2,…]'. */
export const toVector = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? Number(x.toFixed(6)) : 0)).join(",")}]`;
