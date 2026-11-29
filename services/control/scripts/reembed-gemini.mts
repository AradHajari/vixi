// One-off ops script (Gemini migration 2026-11-23): Titan -> gemini-embedding-2 (1024 dims, same column size) for the
// control pgvector rows: knowledge chunks, answers (the question), memories, edu study_chunks. Run by the orchestrator AFTER the
// deploy that points the `embed` alias at Gemini:
//
//   DATABASE_URL=postgres://… MODEL_PROXY_URL=http://… LITELLM_MASTER_KEY=sk-… \
//     pnpm --filter @hermes/control exec tsx scripts/reembed-gemini.mts --mark-stale     # ONCE, right at deploy (see below)
//   ... same env ... tsx scripts/reembed-gemini.mts [--batch 64] [--dry-run]               # the backfill; rerun until it prints done
//
// Why --mark-stale: Titan and Gemini vectors have the same size but live in different spaces, so old rows would match
// garbage. --mark-stale sets embedding = NULL on every row (pgvector ignores NULLs: `NULL <=> q` is NULL, the row is
// skipped by similarity ranking, nothing crashes; keyword search (tsv) keeps finding the rows), so retrieval degrades to
// lexical until the backfill refills them. The backfill selects `embedding IS NULL` in id order in batches, so it is
// resumable and safe to run twice (new rows are embedded at ingest and are never NULL). Never prints keys or row text.
import postgres from "postgres";

const url = process.env.DATABASE_URL, base = (process.env.MODEL_PROXY_URL ?? "").replace(/\/$/, ""), key = process.env.LITELLM_MASTER_KEY ?? "";
if (!url || !base || !key) throw new Error("Set DATABASE_URL, MODEL_PROXY_URL and LITELLM_MASTER_KEY.");
const arg = (n: string) => process.argv.includes(n);
const batch = Number(process.argv[process.argv.indexOf("--batch") + 1]) || 64;
const sql = postgres(url, { max: 2 });
// table -> [key column, text column]
const TABLES: Array<[string, string, string]> = [["chunks", "id", "text"], ["answers", "id", "question"], ["memories", "id", "text"], ["study_chunks", "id", "text"]];

async function has(table: string): Promise<boolean> {
  const r = await sql`select 1 from information_schema.columns where table_name = ${table} and column_name = 'embedding' limit 1`;
  return r.length > 0;
}
async function embed(texts: string[]): Promise<number[][]> {
  const res = await fetch(`${base}/v1/embeddings`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: "embed", input: texts.map((t) => t.slice(0, 8000) || " "), dimensions: 1024, encoding_format: "float" }),
  });
  if (!res.ok) throw new Error(`embeddings ${res.status}`);
  const d = ((await res.json()) as { data: Array<{ embedding: number[]; index?: number }> }).data.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (d.length !== texts.length || d.some((x) => x.embedding.length !== 1024)) throw new Error("bad embedding response");
  return d.map((x) => { const n = Math.hypot(...x.embedding) || 1; return x.embedding.map((v) => v / n); });
}
const lit = (v: number[]) => `[${v.map((x) => Number(x.toFixed(6))).join(",")}]`;

if (arg("--mark-stale")) {
  for (const [t] of TABLES) if (await has(t)) { const r = await sql.unsafe(`update ${t} set embedding = null where embedding is not null`); console.log(`${t}: ${r.count} rows marked stale`); }
  await sql.end(); process.exit(0);
}
let total = 0;
for (const [t, idc, txt] of TABLES) {
  if (!(await has(t))) { console.log(`${t}: no embedding column, skipped`); continue; }
  let done = 0;
  for (;;) {
    const rows = await sql.unsafe(`select ${idc} as id, ${txt} as text from ${t} where embedding is null and ${txt} is not null order by ${idc} limit ${batch}`);
    if (!rows.length) break;
    if (arg("--dry-run")) { console.log(`${t}: ${rows.length}+ rows would be embedded`); break; }
    const vecs = await embed(rows.map((r) => String(r.text)));
    await sql.begin(async (tx) => { for (let i = 0; i < rows.length; i++) await tx.unsafe(`update ${t} set embedding = $1::vector where ${idc} = $2`, [lit(vecs[i]!), rows[i]!.id]); });
    done += rows.length;
    if (done % (batch * 10) === 0) console.log(`${t}: ${done}`);
  }
  console.log(`${t}: ${done} rows embedded`); total += done;
}
console.log(`done: ${total} rows`);
await sql.end();
