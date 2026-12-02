// Vixi AI for Work E0.2: orgs, roles/permissions, invites + seats, groups, domains + auto-join, offboarding, JWT claims.
import { ROLE_PERMISSIONS, mergeRolePermissions, type OrgCurrent, type Role } from "@hermes/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeVerifier } from "../../edge/src/auth";
import { audit, devices, invites, memberships, orgSso, orgs, refreshTokens, spaceMembers, spaces, users } from "../src/db/schema";
import { setTxtResolver } from "../src/routes/orgs";
import { deviceInfo, magicSignin, makeApp, MutableClock, newKey, signup, TEST_JWT_PUBLIC, TEST_SECRETS, type TestApp } from "./helpers";

let t: TestApp;
type Who = Awaited<ReturnType<typeof signup>>;
let owner: Who;
let org: OrgCurrent;
const txt = new Map<string, string[][]>();

beforeAll(async () => {
  // Real time: the edge verifier checks expiry against the wall clock.
  t = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000", EDU_CLASSES_ENABLED: "1" }, clock: new MutableClock(Date.now()) });
  setTxtResolver(async (d) => txt.get(d) ?? []);
  owner = await signup(t, { email: "owner@acme.test" });
  const res = await t.app.inject({ method: "POST", url: "/v1/orgs", headers: owner.headers, payload: { name: "Acme Inc", domain: "acme.test" } });
  expect(res.statusCode).toBe(201);
  org = res.json();
});
afterAll(async () => { setTxtResolver(null); await t?.close(); });

const setSeats = (n: number) => t.ctx.db.update(orgs).set({ seats: n }).where(eq(orgs.id, org.org.id));
const inject = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, who: Who, payload?: unknown) =>
  t.app.inject({ method, url, headers: who.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });

/** Invites `email` with `role` and accepts as a freshly signed-up user. */
async function join(email: string, role: Role = "member", groupIds: string[] = []): Promise<Who> {
  const inv = await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role, groupIds });
  expect(inv.statusCode, inv.body).toBe(201);
  const url = t.email.invites.get(email)!.url;
  const who = await signup(t, { email });
  const acc = await inject("POST", `/v1/invites/${new URL(url).searchParams.get("token")}/accept`, who);
  expect(acc.statusCode, acc.body).toBe(200);
  return who;
}

describe("org creation", () => {
  it("makes the caller owner with a company Space, a personal Space and a system agent", async () => {
    expect(org.org).toMatchObject({ name: "Acme Inc", slug: "acme-inc", kind: "company", plan: "team", seats: 1 });
    expect(org.membership.role).toBe("owner");
    expect(org.permissions).toEqual(expect.arrayContaining(["org.manage", "billing.manage", "members.manage"]));
    expect(org.seats).toEqual({ total: 1, used: 1, available: 0 });
    expect(org.usage).toMatchObject({ members: 1, agents: 1, viewers: 0 });
    const sp = await t.ctx.db.select().from(spaces).where(eq(spaces.orgId, org.org.id));
    expect(sp.map((s) => s.kind).sort()).toEqual(["company", "personal"]);
    const company = sp.find((s) => s.kind === "company")!;
    const sm = await t.ctx.db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, company.id));
    expect(sm).toEqual(expect.arrayContaining([expect.objectContaining({ principalType: "org", principalId: org.org.id, role: "reader" })]));
    expect(sp.find((s) => s.kind === "personal")).toMatchObject({ ownerId: owner.auth.user.id, discoverable: false });
    const [agent] = await t.ctx.db.select().from(users).where(and(eq(users.orgId, org.org.id), eq(users.kind, "agent")));
    expect(agent!.email).toBe(`acme-inc-system.acme-inc@${t.ctx.env.AGENT_EMAIL_DOMAIN}`);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.create"), eq(audit.orgId, org.org.id)));
    expect(a).toBeTruthy();
  });

  it("refuses a second org, school roles in a company org, and accepts kind=school", async () => {
    expect((await inject("POST", "/v1/orgs", owner, { name: "Other" })).statusCode).toBe(409);
    const bad = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["kid@acme.test"], role: "student" });
    expect(bad.statusCode).toBe(400);
    const p = await signup(t, { email: "principal@school.test" });
    const s = await inject("POST", "/v1/orgs", p, { name: "Maple School", kind: "school" });
    expect(s.statusCode).toBe(201);
    expect(s.json().org.kind).toBe("school");
    const st = await inject("POST", "/v1/orgs/current/invites", p, { emails: ["pupil@school.test"], role: "guardian" });
    expect(st.statusCode, st.body).toBe(201);
  });

  it("GET /orgs/current needs an org", async () => {
    const lone = await signup(t);
    expect((await inject("GET", "/v1/orgs/current", lone)).statusCode).toBe(403);
  });
});

describe("JWT claims", () => {
  it("access tokens carry org + kind and still verify at the edge", async () => {
    const key = newKey();
    const res = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "owner@acme.test", password: "correct horse battery", device: deviceInfo(key) } });
    const tok = res.json().accessToken as string;
    expect(decodeJwt(tok)).toMatchObject({ org: org.org.id, kind: "person", typ: "access" });
    expect(decodeProtectedHeader(tok)).toMatchObject({ alg: "EdDSA", kid: expect.any(String) });
    // The edge verifies with the public key only (no secret it could mint tokens with).
    const p = await makeVerifier({ publicKeys: [TEST_JWT_PUBLIC] })(tok);
    expect(p).toMatchObject({ userId: owner.auth.user.id });
    const lone = await signup(t);
    expect(decodeJwt(lone.auth.accessToken)).toMatchObject({ org: null, kind: "person" });
  });
});

describe("invites and seats", () => {
  it("blocks paid invites without free seats, allows free viewers", async () => {
    const r = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["a@acme.test"], role: "member" });
    expect(r.statusCode).toBe(402);
    expect(r.json().error.code).toBe("upgrade_required");
    // Structured, so the dialog can offer "Add a seat and invite" instead of sending the owner to Billing.
    expect(r.json().error.details).toEqual({ reason: "seats", used: 1, total: 1, needed: 1, plan: "team" });
    const v = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["viewer1@acme.test"], role: "viewer" });
    expect(v.statusCode).toBe(201);
  });

  it("invites by email with a /app/work/join link; accept needs the invited email; seats are held", async () => {
    await setSeats(3);
    const r = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["bob@acme.test", "bob@acme.test", "owner@acme.test"], role: "member" });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.invited).toHaveLength(1);
    expect(body.skipped).toEqual([{ email: "owner@acme.test", reason: "already_member" }]);
    const mail = t.email.invites.get("bob@acme.test")!;
    expect(mail.url).toMatch(/^https:\/\/www\.test\/app\/work\/join\?token=/);
    expect(mail.orgName).toBe("Acme Inc");
    expect(body.invited[0]).toMatchObject({ url: mail.url, emailed: true }); // admins can always copy the link
    const cur = (await inject("GET", "/v1/orgs/current", owner)).json() as OrgCurrent;
    expect(cur.seats.used).toBe(2);
    const token = new URL(mail.url).searchParams.get("token")!;
    const eve = await signup(t, { email: "eve@evil.test" });
    expect((await inject("POST", `/v1/invites/${token}/accept`, eve)).statusCode).toBe(403);
    const bob = await signup(t, { email: "bob@acme.test" });
    const acc = await inject("POST", `/v1/invites/${token}/accept`, bob);
    expect(acc.statusCode).toBe(200);
    expect(acc.json().membership.role).toBe("member");
    expect((await inject("POST", `/v1/invites/${token}/accept`, bob)).statusCode).toBe(404);
    const after = (await inject("GET", "/v1/orgs/current", owner)).json() as OrgCurrent;
    expect(after.seats.used).toBe(2);
    // agents never count: two agents exist? one system agent; still 2 used
    expect(after.usage.agents).toBe(1);
  });

  it("without an email provider (or when the send fails) the inviter gets the accept link to share", async () => {
    await setSeats(5);
    const realName = t.email.name;
    try {
      Object.defineProperty(t.email, "name", { value: "log", configurable: true });
      const r = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["nolink@acme.test"], role: "member" });
      expect(r.statusCode).toBe(201);
      const inv = r.json().invited[0];
      expect(inv.url).toBe(t.email.invites.get("nolink@acme.test")!.url);
      Object.defineProperty(t.email, "name", { value: realName, configurable: true });
      const orig = t.email.sendInvite.bind(t.email);
      t.email.sendInvite = async () => { throw new Error("smtp down"); };
      const f = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["failmail@acme.test"], role: "member" });
      t.email.sendInvite = orig;
      expect(f.json().invited[0].url).toMatch(/\/app\/work\/join\?token=/);
      const who = await signup(t, { email: "nolink@acme.test" });
      expect((await inject("POST", `/v1/invites/${new URL(inv.url).searchParams.get("token")}/accept`, who)).statusCode).toBe(200);
    } finally {
      Object.defineProperty(t.email, "name", { value: realName, configurable: true });
    }
  });

  it("expired invites can't be accepted and free their seat", async () => {
    await setSeats(10);
    await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["late@acme.test"], role: "member" });
    const token = new URL(t.email.invites.get("late@acme.test")!.url).searchParams.get("token")!;
    t.clock.advance(8 * 86_400_000);
    const late = await signup(t, { email: "late@acme.test" });
    expect((await inject("POST", `/v1/invites/${token}/accept`, late)).statusCode).toBe(404);
    // the owner's access token expired with the clock jump; sign in again
    const res = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "owner@acme.test", password: "correct horse battery", device: deviceInfo(owner.key) } });
    owner.headers = { authorization: `Bearer ${res.json().accessToken}` };
  });
});

describe("permissions per role", () => {
  const people: Partial<Record<Role, Who>> = {};
  beforeAll(async () => {
    await setSeats(50);
    for (const r of ["admin", "security_admin", "billing_admin", "member", "guest", "viewer"] as Role[]) people[r] = await join(`${r}@acme.test`, r);
  });

  it("GET /orgs/current returns each role's permissions", async () => {
    for (const [role, who] of Object.entries(people) as Array<[Role, Who]>) {
      const cur = (await inject("GET", "/v1/orgs/current", who)).json() as OrgCurrent;
      expect(cur.membership.role).toBe(role);
      expect(cur.permissions.sort()).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
    expect(ROLE_PERMISSIONS.viewer).not.toContain("chat.personal");
  });

  it("guards routes by permission", async () => {
    const matrix: Array<[string, "GET" | "POST" | "PATCH", string, unknown, Role[]]> = [
      ["patch org", "PATCH", "/v1/orgs/current", { name: "Acme Inc" }, ["admin"]],
      ["list members", "GET", "/v1/orgs/current/members", undefined, ["admin", "security_admin", "billing_admin", "member"]],
      ["list invites", "GET", "/v1/orgs/current/invites", undefined, ["admin"]],
      ["billing", "GET", "/v1/orgs/current/billing", undefined, ["billing_admin"]],
      ["domains", "GET", "/v1/orgs/current/domains", undefined, ["admin"]],
    ];
    for (const [name, method, url, payload, allowed] of matrix) {
      for (const [role, who] of Object.entries(people) as Array<[Role, Who]>) {
        const res = await inject(method, url, who, payload);
        const want = allowed.includes(role);
        expect([name, role, want ? res.statusCode < 400 || res.statusCode === 501 : res.statusCode === 403]).toEqual([name, role, true]);
      }
    }
  });

  it("no self-escalation: admins can't grant billing_admin/owner or touch owners", async () => {
    const admin = people.admin!;
    const member = people.member!;
    const r1 = await inject("PATCH", `/v1/orgs/current/members/${member.auth.user.id}`, admin, { role: "billing_admin" });
    expect(r1.statusCode).toBe(403);
    const r2 = await inject("PATCH", `/v1/orgs/current/members/${owner.auth.user.id}`, admin, { role: "member" });
    expect(r2.statusCode).toBe(403);
    const r3 = await inject("PATCH", `/v1/orgs/current/members/${member.auth.user.id}`, admin, { role: "viewer" });
    expect(r3.statusCode).toBe(200);
    const r4 = await inject("PATCH", `/v1/orgs/current/members/${owner.auth.user.id}`, owner, { role: "admin" });
    expect(r4.statusCode).toBe(409); // last owner
  });

  it("requirePermission reads the merged map (edu hook)", async () => {
    mergeRolePermissions({ guest: ["members.read"] });
    try {
      expect((await inject("GET", "/v1/orgs/current/members", people.guest!)).statusCode).toBe(200);
    } finally { ROLE_PERMISSIONS.guest.splice(ROLE_PERMISSIONS.guest.indexOf("members.read"), 1); }
  });
});

describe("groups", () => {
  it("nest, reject cycles and duplicate names, set members", async () => {
    const eng = (await inject("POST", "/v1/orgs/current/groups", owner, { name: "Engineering" })).json();
    const plat = await inject("POST", "/v1/orgs/current/groups", owner, { name: "Platform", parentId: eng.id });
    expect(plat.statusCode).toBe(201);
    expect((await inject("POST", "/v1/orgs/current/groups", owner, { name: "Engineering" })).statusCode).toBe(409);
    expect((await inject("PATCH", `/v1/orgs/current/groups/${eng.id}`, owner, { parentId: plat.json().id })).statusCode).toBe(400);
    const put = await inject("PUT", `/v1/orgs/current/groups/${plat.json().id}/members`, owner, { userIds: [owner.auth.user.id] });
    expect(put.json().memberIds).toEqual([owner.auth.user.id]);
    const stranger = await signup(t);
    expect((await inject("PUT", `/v1/orgs/current/groups/${eng.id}/members`, owner, { userIds: [stranger.auth.user.id] })).statusCode).toBe(400);
    expect((await inject("DELETE", `/v1/orgs/current/groups/not-a-uuid`, owner)).statusCode).toBe(404);
  });
});

describe("domains and auto-join", () => {
  it("verifies via DNS TXT and auto-joins new sign-ups (member while seats last, then viewer)", async () => {
    const list = (await inject("GET", "/v1/orgs/current/domains", owner)).json();
    const d = list.domains.find((x: { domain: string }) => x.domain === "acme.test");
    expect(d.verifiedAt).toBeNull();
    expect(d.txtRecord).toMatch(/^vixi-verify=/);
    const fail = await inject("POST", "/v1/orgs/current/domains/acme.test/verify", owner);
    expect(fail.statusCode).toBe(400);
    expect(fail.json().error.code).toBe("not_verified");
    expect(fail.json().error.message).not.toMatch(/tavix/i);
    // Clients localise by the reason; not_verified is also used for invites and payments.
    expect(fail.json().error.details).toMatchObject({ reason: "dns_txt_missing", domain: "acme.test" });
    // a squatter can add but never verify the same domain once Acme has it
    txt.set("acme.test", [["v=spf1 -all"], [d.txtRecord.slice(0, 10), d.txtRecord.slice(10)]]);
    const ok = await inject("POST", "/v1/orgs/current/domains/acme.test/verify", owner);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().verifiedAt).toBeTruthy();
    expect((await inject("POST", "/v1/orgs/current/domains", owner, { domain: "gmail.com" })).statusCode).toBe(400);
    // A record published under the retired prefix still verifies.
    const legacy = (await inject("POST", "/v1/orgs/current/domains", owner, { domain: "legacy.test" })).json();
    txt.set("legacy.test", [[`tavix-verify=${legacy.txtRecord.split("=")[1]}`]]);
    expect((await inject("POST", "/v1/orgs/current/domains/legacy.test/verify", owner)).statusCode).toBe(200);

    const cur = (await inject("GET", "/v1/orgs/current", owner)).json() as OrgCurrent;
    await setSeats(cur.seats.used + 1);
    const n1 = await magicSignin(t, "newbie@acme.test");
    expect(decodeJwt(n1.auth.accessToken)).toMatchObject({ org: org.org.id });
    expect((await inject("GET", "/v1/orgs/current", n1)).json().membership.role).toBe("member");
    const n2 = await magicSignin(t, "newbie2@acme.test");
    expect((await inject("GET", "/v1/orgs/current", n2)).json().membership.role).toBe("viewer");
    // A password sign-up on the domain proves nothing about the address, so it must not land in the org.
    const pw = await signup(t, { email: "pw@acme.test", unverified: true });
    expect(decodeJwt(pw.auth.accessToken).org).toBeNull();
    const other = await signup(t, { email: "x@other.test" });
    expect(decodeJwt(other.auth.accessToken).org).toBeNull();
  });

  it("an invited person on the verified domain joins by the invite (its role), not by auto-join", async () => {
    await setSeats(100);
    const inv = await inject("POST", "/v1/orgs/current/invites", owner, { emails: ["boss@acme.test"], role: "admin", groupIds: [] });
    expect(inv.statusCode).toBe(201);
    const who = await magicSignin(t, "boss@acme.test");
    expect(decodeJwt(who.auth.accessToken).org).toBeNull();
    const token = new URL(t.email.invites.get("boss@acme.test")!.url).searchParams.get("token");
    const acc = await inject("POST", `/v1/invites/${token}/accept`, who);
    expect(acc.statusCode, acc.body).toBe(200);
    expect((acc.json() as OrgCurrent).membership.role).toBe("admin");
  });
});

describe("offboarding", () => {
  it("DELETE member suspends, drops groups, revokes delegations, audits; the token loses org", async () => {
    await setSeats(100);
    const leaver = await join("leaver@contractor.test");
    // A delegation from the leaver to a teammate (0012) is revoked on offboarding.
    const agent = await inject("POST", "/v1/agents", owner, { name: "Leaver helper", job: "help" });
    expect(agent.statusCode).toBe(201);
    await t.ctx.db.execute(sql`insert into delegations (org_id, grantor_id, agent_id, tools, expires_at) values (${org.org.id}, ${leaver.auth.user.id}, ${agent.json().id}, '{connected_api}', now() + interval '1 day')`);
    const res = await inject("DELETE", `/v1/orgs/current/members/${leaver.auth.user.id}`, owner);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "suspended", delegationsRevoked: 1 });
    const [m] = await t.ctx.db.select().from(memberships).where(and(eq(memberships.orgId, org.org.id), eq(memberships.userId, leaver.auth.user.id)));
    expect(m!.status).toBe("suspended");
    // Removed by an admin: every session of theirs is revoked (the access token stops working at once, refresh too).
    expect((await inject("GET", "/v1/orgs/current", leaver)).statusCode).toBe(401);
    const live = await t.ctx.db.select({ id: refreshTokens.id }).from(refreshTokens).innerJoin(devices, eq(devices.id, refreshTokens.deviceId))
      .where(and(eq(devices.userId, leaver.auth.user.id), isNull(refreshTokens.revokedAt)));
    expect(live).toHaveLength(0);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.member.offboard"), eq(audit.target, leaver.auth.user.id)));
    expect(a!.orgId).toBe(org.org.id);
    expect((a!.meta as { sessionsRevoked: number }).sessionsRevoked).toBe(1);
    const relog = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "leaver@contractor.test", password: "correct horse battery", device: deviceInfo(newKey()) } });
    expect(decodeJwt(relog.json().accessToken).org).toBeNull();
    // the last owner can't be removed
    expect((await inject("DELETE", `/v1/orgs/current/members/${owner.auth.user.id}`, owner)).statusCode).toBe(409);
  });
});

describe("TST-sw0-w-007: suspending a member offboards them", () => {
  it("PATCH status=suspended revokes sessions and drops the org from their token, like DELETE", async () => {
    await setSeats(100);
    const m = await join(`suspend-${Date.now()}@contractor.test`);
    const r = await inject("PATCH", `/v1/orgs/current/members/${m.auth.user.id}`, owner, { status: "suspended" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ userId: m.auth.user.id, status: "suspended" });
    expect((await inject("GET", "/v1/orgs/current", m)).statusCode).toBe(401);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.member.offboard"), eq(audit.target, m.auth.user.id)));
    expect(a!.meta).toMatchObject({ via: "suspend" });
    // suspending the last owner is still refused
    expect((await inject("PATCH", `/v1/orgs/current/members/${owner.auth.user.id}`, owner, { status: "suspended" })).statusCode).toBe(409);
  });

  it("an admin can bring back a suspended member only while they belong to no other organization", async () => {
    await setSeats(100);
    const m = await join(`back-${Date.now()}@contractor.test`);
    const patch = (status: string) => inject("PATCH", `/v1/orgs/current/members/${m.auth.user.id}`, owner, { status });
    expect((await patch("suspended")).statusCode).toBe(200);
    expect((await patch("active")).statusCode).toBe(200);
    expect((await patch("suspended")).statusCode).toBe(200);
    const [other] = await t.ctx.db.insert(orgs).values({ name: "Elsewhere", slug: `elsewhere-${Date.now()}`, kind: "company", plan: "team" } as any).returning();
    await t.ctx.db.insert(memberships).values({ orgId: other!.id, userId: m.auth.user.id, role: "member", status: "active" } as any);
    const r = await patch("active");
    expect(r.statusCode).toBe(409);
    const [still] = await t.ctx.db.select().from(memberships).where(and(eq(memberships.orgId, org.org.id), eq(memberships.userId, m.auth.user.id)));
    expect(still!.status).toBe("suspended");
  });
});

describe("leaving an organization", () => {
  it("a member leaves on their own (even under SSO enforcement); the last owner can't", async () => {
    await setSeats(50);
    const viewer = await join(`leaver-${Date.now()}@example.com`, "viewer");
    const coOwner = await join(`co-owner-${Date.now()}@example.com`, "member");
    await inject("PATCH", `/v1/orgs/current/members/${coOwner.auth.user.id}`, owner, { role: "owner" });
    await t.ctx.db.insert(orgSso).values({ orgId: org.org.id, kind: "oidc", enforce: true }).onConflictDoUpdate({ target: orgSso.orgId, set: { enforce: true } });
    try {
      // no members.manage needed
      const r = await inject("POST", "/v1/orgs/current/leave", viewer);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ userId: viewer.auth.user.id, status: "suspended", delegationsRevoked: 0 });
      expect((await inject("GET", "/v1/orgs/current", viewer)).statusCode).toBe(403);
      expect((await inject("POST", "/v1/orgs/current/leave", viewer)).statusCode).toBe(403);
      const [u] = await t.ctx.db.select().from(users).where(eq(users.id, viewer.auth.user.id));
      expect(u!.orgId).toBeNull();
      const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.member.offboard"), eq(audit.target, viewer.auth.user.id)));
      expect(a).toMatchObject({ userId: viewer.auth.user.id, orgId: org.org.id });
      expect(a!.meta).toMatchObject({ via: "leave", role: "viewer" });
      // with two owners one may leave; then the remaining owner is the last and can't
      expect((await inject("POST", "/v1/orgs/current/leave", coOwner)).statusCode).toBe(200);
      const last = await inject("POST", "/v1/orgs/current/leave", owner);
      expect(last.statusCode).toBe(409);
      expect(last.json().error.code).toBe("conflict");
    } finally {
      await t.ctx.db.update(orgSso).set({ enforce: false }).where(eq(orgSso.orgId, org.org.id));
    }
  });
});

describe("invite links, resend and my invites", () => {
  const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;
  const fresh = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  it("keeps the link copyable: create and list return the same url", async () => {
    await setSeats(100);
    const email = fresh("inv1");
    const r = await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role: "member" });
    expect(r.statusCode, r.body).toBe(201);
    const inv = r.json().invited[0];
    expect(inv).toMatchObject({ email, emailed: true, url: t.email.invites.get(email)!.url });
    const [row] = await t.ctx.db.select().from(invites).where(eq(invites.id, inv.id));
    expect(row!.tokenSealed).toBeTruthy();
    expect(row!.tokenSealed).not.toContain(tokenOf(inv.url)); // sealed, never plain
    const list = (await inject("GET", "/v1/orgs/current/invites", owner)).json().invites as Array<{ id: string; url: string | null; invitedByName: string | null }>;
    expect(list.find((x) => x.id === inv.id)).toMatchObject({ url: inv.url });
  });

  it("resend keeps the link and moves the expiry, is throttled, and rotates legacy links", async () => {
    const email = fresh("inv2");
    const inv = (await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role: "member" })).json().invited[0];
    expect((await inject("POST", `/v1/orgs/current/invites/${inv.id}/resend`, owner)).statusCode).toBe(409); // just sent
    await t.ctx.db.update(invites).set({ lastSentAt: new Date(t.clock.now() - 120_000), expiresAt: new Date(t.clock.now() + 86_400_000) }).where(eq(invites.id, inv.id));
    t.email.invites.delete(email);
    const r = await inject("POST", `/v1/orgs/current/invites/${inv.id}/resend`, owner);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ url: inv.url, emailed: true });
    expect(Date.parse(r.json().expiresAt)).toBeGreaterThan(t.clock.now() + 6 * 86_400_000);
    expect(t.email.invites.get(email)!.url).toBe(inv.url);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.invite.resend"), eq(audit.target, inv.id)));
    expect(a!.meta).toMatchObject({ rotated: false });

    // A legacy invite (no sealed token) can't be copied; Resend gives it a new link that works.
    await t.ctx.db.update(invites).set({ tokenSealed: null, lastSentAt: new Date(t.clock.now() - 120_000) }).where(eq(invites.id, inv.id));
    const legacy = ((await inject("GET", "/v1/orgs/current/invites", owner)).json().invites as Array<{ id: string; url: string | null }>).find((x) => x.id === inv.id)!;
    expect(legacy.url).toBeNull();
    const rot = (await inject("POST", `/v1/orgs/current/invites/${inv.id}/resend`, owner)).json();
    expect(rot.url).not.toBe(inv.url);
    expect((await inject("POST", `/v1/invites/${tokenOf(inv.url)}/accept`, await signup(t, { email }))).statusCode).toBe(404);
  });

  it("lists invites for my verified email and accepts by id", async () => {
    const email = fresh("inv3");
    const inv = (await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role: "member" })).json().invited[0];
    const unverified = await signup(t, { email, unverified: true });
    expect((await inject("GET", "/v1/invites/mine", unverified)).json().invites).toEqual([]);
    const tok = await inject("POST", `/v1/invites/${tokenOf(inv.url)}/accept`, unverified);
    expect(tok.statusCode).toBe(403);
    expect(tok.json().error.message).toBe("Confirm your email address first, then accept the invite.");
    await t.ctx.db.update(users).set({ emailVerifiedAt: new Date(t.clock.now()) }).where(eq(users.id, unverified.auth.user.id));
    const mine = (await inject("GET", "/v1/invites/mine", unverified)).json().invites;
    expect(mine).toEqual([expect.objectContaining({ id: inv.id, orgId: org.org.id, orgName: "Acme Inc", role: "member" })]);
    expect(mine[0]).not.toHaveProperty("url");
    const other = await signup(t, { email: fresh("someone") });
    expect((await inject("POST", `/v1/invites/mine/${inv.id}/accept`, other)).statusCode).toBe(403);
    const acc = await inject("POST", `/v1/invites/mine/${inv.id}/accept`, unverified);
    expect(acc.statusCode, acc.body).toBe(200);
    expect(acc.json().org.id).toBe(org.org.id);
    expect((await inject("GET", "/v1/invites/mine", unverified)).json().invites).toEqual([]);
  });

  it("an invitee who signed up with a password confirms the address in place, then the link joins", async () => {
    const email = fresh("inv4");
    const inv = (await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role: "member" })).json().invited[0];
    const pw = await signup(t, { email, unverified: true });
    expect((await inject("GET", "/v1/me", pw)).json().user).toMatchObject({ email, emailVerified: false });
    const blocked = await inject("POST", `/v1/invites/${tokenOf(inv.url)}/accept`, pw);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toMatchObject({ code: "not_verified", details: { email } });
    expect((await inject("POST", "/v1/auth/email/verify/start", pw, {})).statusCode).toBe(200);
    const code = t.email.sent.get(email)!;
    const wrong = await inject("POST", "/v1/auth/email/verify", pw, { code: code === "000000" ? "111111" : "000000" });
    expect(wrong.statusCode).toBe(401); // a wrong emailed code is 401 everywhere (email-verified.test.ts, auth-password.test.ts)
    const ok = await inject("POST", "/v1/auth/email/verify", pw, { code });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().user).toMatchObject({ email, emailVerified: true });
    // Same session, password kept.
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "correct horse battery", device: deviceInfo(newKey()) } })).statusCode).toBe(200);
    expect((await inject("POST", "/v1/auth/email/verify", pw, { code })).json().user.emailVerified).toBe(true); // idempotent
    const acc = await inject("POST", `/v1/invites/${tokenOf(inv.url)}/accept`, pw);
    expect(acc.statusCode, acc.body).toBe(200);
  });

  it("names the invited address when the wrong account accepts", async () => {
    const email = fresh("inv5");
    const inv = (await inject("POST", "/v1/orgs/current/invites", owner, { emails: [email], role: "member" })).json().invited[0];
    const r = await inject("POST", `/v1/invites/${tokenOf(inv.url)}/accept`, await signup(t, { email: fresh("someone") }));
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatchObject({ code: "forbidden", details: { email } });
  });
});
