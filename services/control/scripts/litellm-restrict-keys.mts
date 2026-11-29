// One-off (security audit 2026-11-11): puts `allowed_routes` on the model keys made before control set it at
// key/generate (services/litellm.ts KEY_ROUTES). New keys get it when they are made, and an existing key gets it the next
// time its plan changes (updateModelKey); this script covers every other existing key now.
//
//   MODEL_PROXY_URL=http://… LITELLM_MASTER_KEY=sk-… pnpm --filter @hermes/control exec tsx scripts/litellm-restrict-keys.mts           # dry run: lists what would change
//   MODEL_PROXY_URL=http://… LITELLM_MASTER_KEY=sk-… pnpm --filter @hermes/control exec tsx scripts/litellm-restrict-keys.mts --apply
//
// Only keys control made (metadata.userId) and that have no allowed_routes yet are touched. Prints key hashes' first 8
// characters, never a key. Run it against staging first and make one model call from a user container afterwards.
const base = (process.env.MODEL_PROXY_URL ?? "").replace(/\/$/, "");
const master = process.env.LITELLM_MASTER_KEY ?? "";
if (!base || !master) throw new Error("Set MODEL_PROXY_URL and LITELLM_MASTER_KEY.");
const apply = process.argv.includes("--apply");
const routes = (process.env.LITELLM_KEY_ALLOWED_ROUTES ?? "llm_api_routes").split(",").map((r) => r.trim()).filter(Boolean);
const headers = { "content-type": "application/json", authorization: `Bearer ${master}` };

interface Key { token?: string; metadata?: { userId?: string } | null; allowed_routes?: string[] | null }
let changed = 0, skipped = 0, failed = 0;
for (let page = 1; ; page++) {
  const res = await fetch(`${base}/key/list?page=${page}&size=100&return_full_object=true`, { headers });
  if (!res.ok) throw new Error(`key/list returned ${res.status}`);
  const body = (await res.json()) as { keys?: Key[]; total_pages?: number };
  for (const k of body.keys ?? []) {
    if (!k.token || !k.metadata?.userId || k.allowed_routes?.length) { skipped++; continue; }
    if (apply) {
      const r = await fetch(`${base}/key/update`, { method: "POST", headers, body: JSON.stringify({ key: k.token, allowed_routes: routes }) });
      if (!r.ok) { failed++; console.log(`failed ${k.token.slice(0, 8)} (${r.status})`); continue; }
    }
    changed++;
    console.log(`${apply ? "restricted" : "would restrict"} ${k.token.slice(0, 8)} user ${k.metadata.userId}`);
  }
  if (!body.keys?.length || page >= (body.total_pages ?? 1)) break;
}
console.log(`${apply ? "restricted" : "would restrict"}: ${changed}, skipped: ${skipped}, failed: ${failed}, routes: ${routes.join(",")}`);
if (failed) process.exit(1);
