// AI access gate (services/plan.ts aiGate, owner 2026-12-02): with AI_ALLOWED_EMAILS set, only those addresses get models
// (Claude Sonnet 5.5 default), @example.com accounts only with a live QA comp (Claude Haiku 5.5), everyone else a blocked key.
import { planModelTiers } from "@hermes/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { keyEntitlements } from "../src/services/litellm";
import { AI_OFF_GRANT, baseGrantId, grantModels, isGateGrantId, modelGrant, OWNER_CHAT_MODEL, TEST_CHAT_MODEL } from "../src/services/plan";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({}); });
afterAll(async () => { await t?.close(); });
afterEach(() => { delete process.env.AI_ALLOWED_EMAILS; });

const grant = (userId: string) => modelGrant(t.ctx.db, userId, t.clock.now());

describe("AI access gate", () => {
  it("unset: everyone keeps their plan's models and an unblocked key", async () => {
    const u = await signup(t);
    const g = await grant(u.auth.user.id);
    expect(g.id).toBe("free");
    expect(keyEntitlements(u.auth.user.id, g, 1).blocked).toBe(false);
  });

  it("set: the owner gets Sonnet 5.5 by default (Best) and Haiku 5.5 (Fast); everyone else a blocked key", async () => {
    const owner = await signup(t, { email: `owner-${Date.now()}@gmail.test.invalid` });
    const other = await signup(t, { email: `someone-${Date.now()}@gmail.test.invalid` });
    process.env.AI_ALLOWED_EMAILS = ` ${owner.email.toUpperCase()} , nobody@x.invalid`;

    const og = await grant(owner.auth.user.id);
    expect(og.id).toBe("free+sonnet");
    expect(og.models.default).toBe(OWNER_CHAT_MODEL);
    expect(og.models.allowed.slice(0, 2)).toEqual([OWNER_CHAT_MODEL, TEST_CHAT_MODEL]);
    expect(planModelTiers(og.models)).toMatchObject({ smart: OWNER_CHAT_MODEL, fast: TEST_CHAT_MODEL });
    expect(grantModels(og.id)).toEqual(og.models); // the instance settings route rebuilds the models from key_plan
    const oe = keyEntitlements(owner.auth.user.id, og, 1);
    expect(oe.blocked).toBe(false);
    expect(oe.models).toContain(OWNER_CHAT_MODEL);

    const xg = await grant(other.auth.user.id);
    expect(xg.id).toBe(AI_OFF_GRANT);
    const xe = keyEntitlements(other.auth.user.id, xg, 1);
    expect(xe.blocked).toBe(true);
    expect(xe.models.length).toBeGreaterThan(0); // never [] (LiteLLM: empty = every model)
    expect(xe.models).not.toContain(OWNER_CHAT_MODEL);
    expect(grantModels(AI_OFF_GRANT)).toEqual(grantModels("free"));
  });

  it("gate grant ids map back to their plan for budgets and are never 'pending' for reconcile", () => {
    expect(baseGrantId("pro+sonnet")).toBe("pro");
    expect(baseGrantId("org:team+haiku")).toBe("org:team");
    expect(baseGrantId(AI_OFF_GRANT)).toBe("free");
    expect(baseGrantId("plus")).toBe("plus");
    for (const id of [AI_OFF_GRANT, "pro+sonnet", "free+haiku"]) expect(isGateGrantId(id)).toBe(true);
    for (const id of ["pro", "org:team", null]) expect(isGateGrantId(id)).toBe(false);
  });
});
