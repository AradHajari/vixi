// The model key matches the plan at the first turn after an upgrade (2026-11-19: the first turn after a Pro upgrade got
// 403 key_model_access_denied in 2 of ~8 local runs). Key creation and plan changes run under one per-user lock
// (litellm.ts withKeyLock), so plan_state.key_plan, which the instance follows, always describes the key LiteLLM really
// has. The fake LiteLLM below can hold a key/generate or key/update open, which replays each race deterministically.
import type { AuthResult } from "@hermes/protocol";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planState, users } from "../src/db/schema";
import { applyEntitlements } from "../src/services/entitlements";
import { LITELLM_SERVICE } from "../src/services/litellm";
import { planModels } from "../src/services/plan";
import { FakeProcessor } from "../src/services/processor";
import { deviceInfo, instanceToken, instHeaders, json, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
/** LiteLLM's side: the models each key has right now. */
const keyModels = new Map<string, string[]>();
/** Holds the next call to `path` open until released (a slow LiteLLM, or a request it processes late). */
const holds = new Map<string, { entered: () => void; release: Promise<void> }>();
function hold(path: "/key/generate" | "/key/update") {
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => { entered = r; });
  holds.set(path, { entered, release: new Promise<void>((r) => { release = r; }) });
  return { reached, release };
}

beforeAll(async () => {
  t = await makeApp({
    processor: new FakeProcessor("whsec_test_secret"),
    env: { MODEL_PROXY_URL: "http://litellm.internal:4000", LITELLM_MASTER_KEY: "sk-master-test", PAYMENTS_RATE_LIMIT_MAX: "10000", MAX_AWAKE_INSTANCES: "1000" },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(String(init.body ?? "{}")) as { key?: string; models?: string[] };
      const h = holds.get(path);
      if (h) { holds.delete(path); h.entered(); await h.release; }
      if (path === "/key/generate") { const key = `sk-virtual-${randomBytes(4).toString("hex")}`; keyModels.set(key, body.models ?? []); return json(200, { key }); }
      if (path === "/key/update") { if (body.models) keyModels.set(body.key!, body.models); return json(200, {}); }
      return json(404, {});
    },
  });
});
afterAll(async () => { await t?.close(); });

const keyOf = async (userId: string) => (await t.ctx.vault.findSystem(userId, LITELLM_SERVICE))!.values.key!;
const keyPlan = async (userId: string) => (await t.ctx.db.select().from(planState).where(eq(planState.userId, userId)))[0]?.keyPlan ?? null;
const instanceSettings = async (userId: string) =>
  (await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: instHeaders(instanceToken(t, userId)) })).json() as { model: string; models: string[] };
/** Settles with `p`, or after `ms` when `p` is (correctly) still waiting for the key lock. */
const settledOrWaiting = (p: Promise<unknown>, ms = 300) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);
async function until(fn: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 250; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out waiting for ${what}`);
}

/** The key holds every model the instance is told to use, and the plan's: what the first turn needs. */
async function expectKeyFollowsPlan(userId: string, plan: "free" | "pro") {
  const key = await keyOf(userId);
  const s = await instanceSettings(userId);
  expect(await keyPlan(userId)).toBe(plan);
  expect(keyModels.get(key)).toEqual(expect.arrayContaining([...planModels(plan).allowed]));
  expect(s.model).toBe(planModels(plan).default);
  for (const m of [s.model, ...s.models]) expect(keyModels.get(key), `instance model ${m} is on the key`).toContain(m);
}

describe("model key vs plan changes", () => {
  it("a Pro upgrade that lands while provisioning still generates the key: the key gets Pro, the first turn's model is on it", async () => {
    const gen = hold("/key/generate");
    // Sign-up provisions in the background: ensureModelKey reads the Free grant and LiteLLM is slow to answer.
    const email = `race-${randomBytes(4).toString("hex")}@example.com`;
    const res = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email, password: "correct horse battery", name: "Race", device: deviceInfo(newKey(), "web") } });
    expect(res.statusCode, res.body).toBe(201);
    const auth = res.json() as AuthResult;
    const userId = auth.user.id;
    await t.ctx.db.update(users).set({ emailVerifiedAt: new Date(t.clock.now()) }).where(eq(users.id, userId));
    await gen.reached;
    // Meanwhile the person subscribes to Pro (fake processor), exactly like evals/swarm/tree_local.py does.
    const api = (url: string, payload: unknown) => t.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${auth.accessToken}` }, payload: payload as never });
    const si = await api("/v1/payment-methods/setup", { surface: "web", usage: "off_session" });
    expect(si.statusCode, si.body).toBe(200);
    expect((await api("/v1/payment-methods/sync", { setupIntentId: si.json().setupIntentId, fakeCard: "visa" })).statusCode).toBe(200);
    const sub = api("/v1/billing/subscribe", { plan: "pro", interval: "month", acceptNoTrial: true });
    await until(async () => (await t.ctx.db.select().from(planState).where(eq(planState.userId, userId)))[0]?.plan === "pro", "the Pro plan applied");
    // Before the fix the upgrade's key update found no key yet, did nothing and recorded key_plan "pro" right here.
    await settledOrWaiting(sub);
    gen.release();
    expect((await sub).statusCode).toBe(200);
    await t.ctx.orchestrator.idle();
    await expectKeyFollowsPlan(userId, "pro");
  });

  it("two plan syncs racing (a Free one still in flight at LiteLLM, then Pro) end on Pro, not on the late Free update", async () => {
    const u = await signup(t, { platform: "web" }); // provisioned: a Free key, no plan_state yet
    const userId = u.auth.user.id;
    const upd = hold("/key/update");
    // e.g. the instance's settings read applies the Free plan; LiteLLM processes that update late.
    const free = applyEntitlements(t.ctx, userId, "system:settings");
    await upd.reached;
    // Meanwhile the account becomes Pro (complimentary here; a subscription takes the same path) and that is applied.
    await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
    const pro = applyEntitlements(t.ctx, userId, "system:promote_admin");
    await settledOrWaiting(pro);
    upd.release();
    await Promise.all([free, pro]);
    await expectKeyFollowsPlan(userId, "pro");
  });

  it("a key generated after the upgrade committed is Pro from the start (no update needed)", async () => {
    const u = await signup(t, { platform: "web" });
    const userId = u.auth.user.id;
    await applyEntitlements(t.ctx, userId);
    await expectKeyFollowsPlan(userId, "free");
    // No key yet (e.g. the vault item was lost): the Pro change records "pro", and the key made later carries it.
    const [item] = await t.ctx.vault.listSystem(userId, LITELLM_SERVICE);
    await t.ctx.vault.delete(userId, item!.id, ["system"]);
    await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
    await applyEntitlements(t.ctx, userId);
    expect(await keyPlan(userId)).toBe("pro");
    await t.ctx.orchestrator.sleep(userId, { force: true, wait: true });
    await t.ctx.orchestrator.wake(userId);
    await t.ctx.orchestrator.idle();
    await expectKeyFollowsPlan(userId, "pro");
  });
});
