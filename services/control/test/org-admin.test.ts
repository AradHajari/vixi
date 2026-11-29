// Platform-admin org deletion (staging cleanup): admin only, slug confirmation, people detached, teammates retired.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, audit, invites, memberships, orgs, users } from "../src/db/schema";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { ADMIN_EMAILS: "ops@example.com", MAX_AWAKE_INSTANCES: "1000" } }); });
afterAll(async () => { await t?.close(); });

describe("DELETE /v1/admin/orgs/:orgId", () => {
  it("admin only, needs the slug, soft-deletes and detaches everyone", async () => {
    const admin = await signup(t, { email: "ops@example.com" });
    const owner = await signup(t);
    const inj = (method: "GET" | "POST" | "DELETE", url: string, h: Record<string, string>, payload?: object) => t.app.inject({ method, url, headers: h, payload });
    const org = (await inj("POST", "/v1/orgs", owner.headers, { name: "Eval Cleanup" })).json();
    const agent = await inj("POST", "/v1/agents", owner.headers, { name: "Scout", job: "Helps." });
    expect(agent.statusCode, agent.body).toBe(201);
    await inj("POST", "/v1/orgs/current/invites", owner.headers, { emails: ["v@example.com"], role: "viewer" });
    const url = `/v1/admin/orgs/${org.org.id}`;

    expect((await inj("DELETE", `${url}?confirm=${org.org.slug}`, owner.headers)).statusCode).toBe(403);
    expect((await inj("DELETE", `${url}?confirm=wrong`, admin.headers)).statusCode).toBe(409);
    const r = await inj("DELETE", `${url}?confirm=${org.org.slug}`, admin.headers);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ orgId: org.org.id, slug: org.org.slug });

    expect((await t.ctx.db.select().from(orgs).where(eq(orgs.id, org.org.id)))[0]!.deletedAt).not.toBeNull();
    expect((await t.ctx.db.select().from(memberships).where(eq(memberships.orgId, org.org.id))).every((m) => m.status === "suspended")).toBe(true);
    expect((await t.ctx.db.select().from(users).where(eq(users.id, owner.auth.user.id)))[0]!.orgId).toBeNull();
    expect((await t.ctx.db.select().from(agents).where(eq(agents.orgId, org.org.id))).every((a) => a.stage === "retired")).toBe(true);
    expect(await t.ctx.db.select().from(invites).where(eq(invites.orgId, org.org.id))).toEqual([]);
    expect((await t.ctx.db.select().from(audit).where(eq(audit.target, org.org.id))).some((a) => a.action === "org.delete")).toBe(true);

    expect([403, 404]).toContain((await inj("GET", "/v1/orgs/current", owner.headers)).statusCode);
    expect((await inj("DELETE", `${url}?confirm=${org.org.slug}`, admin.headers)).statusCode).toBe(409);
    // the person can start a new org
    expect((await inj("POST", "/v1/orgs", owner.headers, { name: "Fresh Start" })).statusCode).toBe(201);
  });
});
