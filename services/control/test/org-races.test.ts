// Concurrent org changes: two owners demoting each other at once leave one owner, and a person accepting two orgs'
// invites at once joins only one.
import type { OrgCurrent } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memberships, orgs } from "../src/db/schema";
import { activeOwners } from "../src/lib/org";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
type Who = Awaited<ReturnType<typeof signup>>;
beforeAll(async () => { t = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000" } }); });
afterAll(async () => { await t?.close(); });

const inject = (method: "POST" | "PATCH", url: string, who: Who, payload?: unknown) =>
  t.app.inject({ method, url, headers: who.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function newOrg(name: string): Promise<{ owner: Who; org: OrgCurrent }> {
  const owner = await signup(t, { email: `owner@${name}.test` });
  const r = await inject("POST", "/v1/orgs", owner, { name });
  expect(r.statusCode, r.body).toBe(201);
  const org = r.json() as OrgCurrent;
  await t.ctx.db.update(orgs).set({ seats: 10 }).where(eq(orgs.id, org.org.id));
  return { owner, org };
}
async function inviteToken(owner: Who, email: string, role = "member") {
  const inv = await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role });
  expect(inv.statusCode, inv.body).toBe(201);
  return new URL(t.email.invites.get(email)!.url).searchParams.get("token")!;
}

describe("org races", () => {
  it("two owners demoting each other at once: one wins, the org keeps an owner", async () => {
    const { owner: a, org } = await newOrg("duo");
    const b = await signup(t, { email: "b@duo.test" });
    const tok = await inviteToken(a, b.email, "admin");
    expect((await inject("POST", `/v1/invites/${tok}/accept`, b)).statusCode).toBe(200);
    expect((await inject("PATCH", `/v1/orgs/current/members/${b.auth.user.id}`, a, { role: "owner" })).statusCode).toBe(200);
    expect(await activeOwners(t.ctx.db, org.org.id)).toBe(2);
    const [r1, r2] = await Promise.all([
      inject("PATCH", `/v1/orgs/current/members/${b.auth.user.id}`, a, { role: "member" }),
      inject("PATCH", `/v1/orgs/current/members/${a.auth.user.id}`, b, { role: "member" }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409].sort());
    expect(await activeOwners(t.ctx.db, org.org.id)).toBe(1);
  });

  it("accepting two orgs' invites at once joins one org only", async () => {
    const { owner: o1, org: org1 } = await newOrg("one");
    const { owner: o2, org: org2 } = await newOrg("two");
    const email = "pat@either.test";
    const t1 = await inviteToken(o1, email);
    const t2 = await inviteToken(o2, email);
    const pat = await signup(t, { email });
    const res = await Promise.all([inject("POST", `/v1/invites/${t1}/accept`, pat), inject("POST", `/v1/invites/${t2}/accept`, pat)]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const active = await t.ctx.db.select().from(memberships).where(and(eq(memberships.userId, pat.auth.user.id), eq(memberships.status, "active")));
    expect(active).toHaveLength(1);
    expect([org1.org.id, org2.org.id]).toContain(active[0]!.orgId);
  });
});
