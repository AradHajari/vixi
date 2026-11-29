// Plan entitlements + usage against a REAL LiteLLM proxy (same version as production, mock model responses, no
// provider credentials). Skipped unless LITELLM_TEST_URL is set, e.g.:
//   docker run -d --rm --name hc-billing-litellm -p 54000:4000 -v $PWD/config.yaml:/app/config.yaml:ro \
//     -e DATABASE_URL=postgresql://… ghcr.io/berriai/litellm:v1.104.3 --config /app/config.yaml --port 4000
//   (config: the three model names with `mock_response`, master_key sk-local-master-test)
//   LITELLM_TEST_URL=http://127.0.0.1:54000 LITELLM_TEST_MASTER=sk-local-master-test npx vitest run test/litellm-local.test.ts
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planState } from "../src/db/schema";
import { LITELLM_SERVICE } from "../src/services/litellm";
import { grantPlan, makeApp, signup, type TestApp } from "./helpers";

const url = process.env.LITELLM_TEST_URL;
const master = process.env.LITELLM_TEST_MASTER ?? "sk-local-master-test";
const live = describe.skipIf(!url);

live("LiteLLM (real proxy): plan models on the key, no budget, usage from spend logs", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await makeApp({ env: { MODEL_PROXY_URL: url!, LITELLM_MASTER_KEY: master }, fetch: (u, init) => fetch(u, init) });
  }, 60_000);
  afterAll(async () => { await t?.close(); });

  const info = async (key: string) => {
    const r = await fetch(`${url}/key/info?key=${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${master}` } });
    expect(r.status).toBe(200);
    return ((await r.json()) as { info: Record<string, unknown> }).info;
  };
  const chat = (key: string, model: string) => fetch(`${url}/v1/messages`, {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model, max_tokens: 20, messages: [{ role: "user", content: "Say hello" }] }),
  });

  it("Free key → Plus (live update) → models enforced by LiteLLM; budget removed; usage counted", async () => {
    t.clock.set(new Date().toISOString()); // spend logs carry real timestamps
    const s = await signup(t);
    const userId = s.auth.user.id;
    const key = (await t.ctx.vault.findSystem(userId, LITELLM_SERVICE))!.values.key!;
    let i = await info(key);
    expect(i.models).toEqual(["gemini-3.8-flash", "gemini-nano-banana-2.1", "embed"]);
    expect(i.max_budget ?? null).toBeNull();
    expect(i.metadata).toMatchObject({ userId, plan: "free" });
    expect((await chat(key, "gemini-3.8-flash")).status).toBe(200);
    const denied = await chat(key, "gemini-4-neon");
    expect(denied.status).toBeGreaterThanOrEqual(400);

    // An old key with a budget (pre-billing) loses it when the plan is applied.
    await fetch(`${url}/key/update`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${master}` }, body: JSON.stringify({ key, max_budget: 20, budget_duration: "30d" }) });
    expect((await info(key)).max_budget).toBe(20);
    await grantPlan(t, userId, "plus");
    i = await info(key);
    expect(i.models).toEqual(["gemini-4-carbon", "gemini-3.8-flash", "gemini-nano-banana-2.1", "embed"]);
    expect(i.max_budget ?? null).toBeNull();
    expect(i.budget_duration ?? null).toBeNull();
    expect(i.metadata).toMatchObject({ userId, plan: "plus" });
    expect((await t.ctx.db.select().from(planState).where(eq(planState.userId, userId)))[0]).toMatchObject({ plan: "plus", keyPlan: "plus" });
    expect((await chat(key, "gemini-4-carbon")).status).toBe(200);
    expect((await chat(key, "gemini-4-neon")).status).toBeGreaterThanOrEqual(400);

    // Our usage endpoint must match LiteLLM's own spend logs for this user exactly: successful requests only (the two
    // refused requests above are logged as failures with 0 tokens and must not count). Spend logs are written
    // asynchronously (and LiteLLM's mock responses don't always log), so compare against what LiteLLM has.
    const day = new Date().toISOString().slice(0, 10);
    const next = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10); // end_date is exclusive
    const direct = async () => {
      const r = await fetch(`${url}/spend/logs?start_date=${day}&end_date=${next}&summarize=false&user_id=${userId}`, { headers: { authorization: `Bearer ${master}` } });
      return (await r.json()) as Array<{ status: string; prompt_tokens: number; completion_tokens: number; user: string }>;
    };
    let rows = await direct();
    for (let n = 0; n < 12 && !rows.some((x) => x.status === "success"); n++) { await new Promise((res) => setTimeout(res, 5000)); rows = await direct(); }
    const ok = rows.filter((x) => x.status === "success" && x.user === userId);
    expect(rows.filter((x) => x.status === "failure").length).toBeGreaterThanOrEqual(2);
    const r = await t.app.inject({ method: "GET", url: "/v1/billing/usage?days=2", headers: s.headers });
    expect(r.statusCode, r.body).toBe(200);
    const totals = r.json().totals as { requests: number; inputTokens: number; outputTokens: number };
    expect(totals.requests).toBe(ok.length);
    expect(totals.outputTokens).toBe(ok.reduce((a, x) => a + x.completion_tokens, 0));
    console.log(`litellm-local: LiteLLM rows success=${ok.length} failure=${rows.length - ok.length}; Hermes usage totals ${JSON.stringify(totals)}`);
  }, 180_000);
});
