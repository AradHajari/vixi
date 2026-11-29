// Vixi AI for Work E2.2 approvals: created by policy evaluate with risk + args preview, routed to the requester or an
// agent's owner, notified, deduplicated, expiring after 24 h, decided on the web (passkey for money), always audited.
import { deviceKeyFromSeed } from "@hermes/client";
import { approvalProofString, type ApprovalDto } from "@hermes/protocol";
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, approvals, audit, users } from "../src/db/schema";
import { expireApprovals } from "../src/services/approvals";
import { setPushSender, type PushMessage } from "../src/services/notify";
import { makeApp, type TestApp } from "./helpers";
import { SoftAuthenticator } from "./soft-authenticator";
import { addMember, agentInstance, createAgent, makeOrg, personInstance, type Person } from "./work-helpers";
import { redisKey } from "../src/lib/redis";

let t: TestApp;
let owner: Person, member: Person, admin: Person;
let orgId: string;
const pushes: PushMessage[] = [];

const evaluate = (headers: Record<string, string>, tool: string, args: Record<string, unknown>, context: Record<string, unknown> = {}) =>
  t.app.inject({ method: "POST", url: "/internal/policy/evaluate", headers, payload: { tool, args, context: { tainted: false, runRef: { sessionId: "sess-1", taskId: null }, mode: "manual", ...context } } });
const poll = (headers: Record<string, string>, id: string) => t.app.inject({ method: "GET", url: `/internal/policy/approvals/${id}`, headers });
const decide = (by: Person, id: string, body: Record<string, unknown>) => t.app.inject({ method: "POST", url: `/v1/approvals/${id}/decide`, headers: by.headers, payload: body });

beforeAll(async () => {
  t = await makeApp();
  setPushSender(async (_ctx, m) => { pushes.push(m); });
  const o = await makeOrg(t, "Approvco");
  owner = o.owner; orgId = o.org.org.id;
  member = await addMember(t, orgId, "member");
  admin = await addMember(t, orgId, "security_admin");
  // The org itself asks for approval (a person's own mode alone is asked in chat, see "a member's own mode" below).
  await t.app.inject({ method: "PUT", url: "/v1/policies", headers: owner.headers, payload: { scope: "org", rules: { mode: "manual" } } });
});
afterAll(async () => { setPushSender(null); await t?.close(); });

describe("approvals", () => {
  let first: string;

  it("evaluate → approval routed to the requester, with risk + args preview, notified by email, push and realtime", async () => {
    const r = await evaluate(personInstance(t, member.id), "write_file", { path: "/work/plan.md", content: "draft" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ decision: "approve", risk: { score: 1 } });
    first = r.json().approvalId;
    const [a] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, first));
    expect(a).toMatchObject({ requesterId: member.id, approverId: member.id, tool: "write_file", status: "pending", argsPreview: { path: "/work/plan.md", content: "draft" } });
    expect(a!.expiresAt.getTime() - t.clock.now()).toBe(24 * 3600_000);
    expect(t.email.notices.find((n) => n.to === member.email && n.kind === "approval")?.url).toContain(`/app/work/approvals?id=${first}`);
    expect(pushes.find((p) => p.userId === member.id && p.kind === "approval")).toBeTruthy();
    expect((await poll(personInstance(t, member.id), first)).json()).toEqual({ status: "pending" });
    // the same call in the same run reuses the pending approval
    expect((await evaluate(personInstance(t, member.id), "write_file", { path: "/work/plan.md", content: "draft" })).json().approvalId).toBe(first);
    // someone else's instance can't read it
    expect((await poll(personInstance(t, owner.id), first)).statusCode).toBe(404);
  });

  it("decide accepts {decision} as an alias for {approve}; nothing else", async () => {
    const mk = async (path: string) => (await evaluate(personInstance(t, member.id), "write_file", { path, content: "x" })).json().approvalId as string;
    const a = await mk("/work/alias-a.md");
    expect((await decide(owner, a, {})).statusCode).toBe(400);
    expect((await decide(owner, a, { decision: "maybe" })).statusCode).toBe(400);
    expect((await decide(owner, a, { decision: "approve" })).json()).toMatchObject({ status: "approved" });
    const b = await mk("/work/alias-b.md");
    expect((await decide(owner, b, { decision: "deny" })).json()).toMatchObject({ status: "denied" });
  });

  it("only the approver (or a policy admin) decides; every decision is audited", async () => {
    expect((await decide(owner, first, { approve: true })).statusCode).toBe(200); // owner has policy.manage: fallback approver
    const r2 = await evaluate(personInstance(t, member.id), "write_file", { path: "/work/other.md" });
    const id2 = r2.json().approvalId as string;
    const outsider = await addMember(t, orgId, "member");
    expect((await decide(outsider, id2, { approve: true })).statusCode).toBe(403);
    const d = await decide(member, id2, { approve: false, note: "not now" });
    expect(d.statusCode).toBe(200);
    expect((d.json() as ApprovalDto)).toMatchObject({ status: "denied", note: "not now", decidedBy: member.id });
    expect((await poll(personInstance(t, member.id), id2)).json()).toEqual({ status: "denied", note: "not now" });
    expect((await decide(member, id2, { approve: true })).statusCode).toBe(409);
    expect((await poll(personInstance(t, member.id), first)).json().status).toBe("approved");
    const rows = await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId)));
    expect(rows.filter((x) => x.action === "approval.approve" && x.target === first)).toHaveLength(1);
    expect(rows.filter((x) => x.action === "approval.deny" && x.target === id2)).toHaveLength(1);
    expect(rows.filter((x) => x.action === "approval.request").length).toBeGreaterThanOrEqual(2);
  });

  it("a teammate's approvals go to its owner", async () => {
    const a = await createAgent(t, member, { name: "Helper", job: "help" });
    await t.ctx.db.update(agents).set({ stage: "supervised" }).where(eq(agents.userId, a.id));
    const h = await agentInstance(t, a.id);
    const r = await evaluate(h, "write_file", { path: "/x" }, { mode: null });
    expect(r.json().decision).toBe("approve");
    const [row] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, r.json().approvalId));
    expect(row).toMatchObject({ requesterId: a.id, approverId: member.id });
    const list = await t.app.inject({ method: "GET", url: "/v1/approvals?status=pending", headers: member.headers });
    expect((list.json().approvals as ApprovalDto[]).some((x) => x.id === row!.id)).toBe(true);
    const adminAll = await t.app.inject({ method: "GET", url: "/v1/approvals?status=pending&all=true", headers: admin.headers });
    expect((adminAll.json().approvals as ApprovalDto[]).some((x) => x.id === row!.id)).toBe(true);
    const adminMine = await t.app.inject({ method: "GET", url: "/v1/approvals?status=pending", headers: admin.headers });
    expect((adminMine.json().approvals as ApprovalDto[]).some((x) => x.id === row!.id)).toBe(false);
    expect((await decide(admin, row!.id, { approve: true, note: "covering" })).json()).toMatchObject({ status: "approved", decidedBy: admin.id });
    expect((await poll(h, row!.id)).json()).toEqual({ status: "approved", note: "covering" });
  });

  it("expires after 24 h (lazily on poll and by the job)", async () => {
    const a = (await evaluate(personInstance(t, member.id), "write_file", { path: "/exp1" })).json().approvalId as string;
    const b = (await evaluate(personInstance(t, member.id), "write_file", { path: "/exp2" })).json().approvalId as string;
    t.clock.advance(24 * 3600_000 + 1000);
    expect((await poll(personInstance(t, member.id), a)).json()).toEqual({ status: "expired" });
    expect(await expireApprovals(t.ctx)).toBeGreaterThanOrEqual(1);
    const [rb] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, b));
    expect(rb!.status).toBe("expired");
    const ex = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.expire"), eq(audit.target, b)));
    expect(ex).toHaveLength(1);
    t.clock.advance(-(24 * 3600_000 + 1000)); // back, so access tokens are valid again
    expect((await decide(member, b, { approve: true })).statusCode).toBe(409);
  });

  it("an org approval TTL policy shortens expiry", async () => {
    await t.app.inject({ method: "PUT", url: "/v1/policies", headers: owner.headers, payload: { scope: "org", rules: { mode: "manual", approvalTtlHours: 2 } } });
    const id = (await evaluate(personInstance(t, member.id), "write_file", { path: "/ttl" })).json().approvalId as string;
    const [row] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, id));
    expect(row!.expiresAt.getTime() - t.clock.now()).toBe(2 * 3600_000);
    await t.app.inject({ method: "PUT", url: "/v1/policies", headers: owner.headers, payload: { scope: "org", rules: { mode: "manual" } } });
  });

  it("money actions need a passkey assertion to approve", async () => {
    const member = await addMember(t, orgId, "member"); // fresh sign-in (adding a passkey needs one)
    await t.ctx.orchestrator.idle();
    const r = await evaluate(personInstance(t, member.id), "request_payment", { merchant: "Acme Air", amount: 120, currency: "USD" }, { mode: "auto" });
    expect(r.json().decision).toBe("approve");
    const id = r.json().approvalId as string;
    const [row] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, id));
    expect(row!.requiresPasskey).toBe(true);
    const no = await decide(member, id, { approve: true });
    expect(no.statusCode).toBe(403);
    expect(no.json().error.code).toBe("reauth_required");
    // register a passkey (fresh sign-in on this device) and approve with an assertion bound to this approval
    const auth = new SoftAuthenticator("https://www.test", "www.test");
    const o = await t.app.inject({ method: "POST", url: "/v1/passkeys/register/options", headers: member.headers, payload: { name: "Laptop" } });
    expect(o.statusCode).toBe(200);
    expect((await t.app.inject({ method: "POST", url: "/v1/passkeys/register/verify", headers: member.headers, payload: { response: auth.register(o.json()) } })).statusCode).toBe(200);
    const opts = await t.app.inject({ method: "POST", url: `/v1/approvals/${id}/passkey-options`, headers: member.headers });
    expect(opts.statusCode).toBe(200);
    // a wrong authenticator is refused
    const evil = new SoftAuthenticator("https://www.test", "www.test");
    expect((await decide(member, id, { approve: true, proof: { kind: "passkey", response: evil.assert(opts.json()) } })).statusCode).toBe(403);
    const opts2 = await t.app.inject({ method: "POST", url: `/v1/approvals/${id}/passkey-options`, headers: member.headers });
    const ok = await decide(member, id, { approve: true, proof: { kind: "passkey", response: auth.assert(opts2.json()) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe("approved");
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.approve"), eq(audit.target, id)));
    expect((au!.meta as { via: string }).via).toBe("passkey");
    // denying never needs a passkey
    const r2 = await evaluate(personInstance(t, member.id), "request_payment", { merchant: "Acme Air", amount: 80, currency: "USD" }, { mode: "auto" });
    expect((await decide(member, r2.json().approvalId, { approve: false })).json().status).toBe("denied");
  });

  it("phones approve money actions with a device-key signature (fresh, single use, this device's key, audited)", async () => {
    const m = await addMember(t, orgId, "member"); // fresh sign-in: registering a payment key needs one
    await t.ctx.orchestrator.idle();
    const ask = async (amount: number) => {
      const r = await evaluate(personInstance(t, m.id), "request_payment", { merchant: "Acme Air", amount, currency: "USD" }, { mode: "auto" });
      expect(r.json().decision).toBe("approve");
      return r.json().approvalId as string;
    };
    const id = await ask(150);
    const key = deviceKeyFromSeed(randomBytes(32));
    const now = () => Math.floor(t.clock.now() / 1000);
    const proof = (approvalId: string, ts = now(), k = key, userId = m.id) => ({ kind: "device", sig: k.sign(approvalProofString(approvalId, userId, ts)), ts });
    const code = async (body: Record<string, unknown>) => { const r = await decide(m, id, body); return [r.statusCode, r.json().error?.code ?? r.json().status]; };

    // no payment key registered on this device yet
    expect(await code({ approve: true, proof: proof(id) })).toEqual([403, "reauth_required"]);
    expect((await t.app.inject({ method: "POST", url: "/v1/devices/payment-key", headers: m.headers, payload: { publicKey: key.publicKey } })).statusCode).toBe(200);
    // wrong key, wrong user in the string, another approval's string, stale and future timestamps
    expect(await code({ approve: true, proof: proof(id, now(), deviceKeyFromSeed(randomBytes(32))) })).toEqual([403, "reauth_required"]);
    expect(await code({ approve: true, proof: proof(id, now(), key, owner.id) })).toEqual([403, "reauth_required"]);
    expect(await code({ approve: true, proof: proof("00000000-0000-4000-8000-000000000000") })).toEqual([403, "reauth_required"]);
    expect(await code({ approve: true, proof: proof(id, now() - 121) })).toEqual([403, "reauth_required"]);
    expect(await code({ approve: true, proof: proof(id, now() + 121) })).toEqual([403, "reauth_required"]);
    expect(await code({ approve: true, proof: { kind: "device", sig: "short", ts: now() } })).toEqual([400, "invalid"]);
    const fails = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.device_failed"), eq(audit.target, id)));
    expect(fails.map((f) => (f.meta as { reason: string }).reason).sort()).toEqual(["bad_signature", "bad_signature", "bad_signature", "no_payment_key", "stale_timestamp", "stale_timestamp"]);

    // a valid signature approves, audited with via=device and the device
    const good = proof(id, now() - 100);
    const ok = await decide(m, id, { approve: true, proof: good });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: "approved", requesterName: expect.any(String), requesterKind: "person", onBehalfOfName: null });
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.approve"), eq(audit.target, id)));
    expect(au!.meta).toMatchObject({ via: "device", deviceId: m.auth.device.id });
    expect(au!.actor).toBe(`device:${m.auth.device.id}`);

    // single use: replaying on the decided approval is a 409; a signature already seen is refused on a pending one
    expect((await decide(m, id, { approve: true, proof: good })).statusCode).toBe(409);
    const id2 = await ask(60);
    const ts2 = now();
    const sig2 = key.sign(approvalProofString(id2, m.id, ts2));
    await t.ctx.redis.set(redisKey("approval", "sig", createHash("sha256").update(sig2).digest("hex")), "x", "EX", 60);
    const replay = await decide(m, id2, { approve: true, proof: { kind: "device", sig: sig2, ts: ts2 } });
    expect(replay.statusCode).toBe(403);
    const [rp] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.device_failed"), eq(audit.target, id2)));
    expect((rp!.meta as { reason: string }).reason).toBe("replayed");
    // a fresh signature still works, and the passkey path is unchanged (covered above)
    const ts3 = now() - 1; // Ed25519 is deterministic: a different ts gives a different (unused) signature
    expect((await decide(m, id2, { approve: true, proof: { kind: "device", sig: key.sign(approvalProofString(id2, m.id, ts3)), ts: ts3 } })).json().status).toBe("approved");
  });

  it("approvals name the requester (person or teammate) and whom a teammate acts for", async () => {
    const r = await t.app.inject({ method: "GET", url: "/v1/approvals?all=true", headers: owner.headers });
    const list = r.json().approvals as ApprovalDto[];
    expect(list.length).toBeGreaterThan(0);
    for (const a of list) {
      expect(a.requesterName).toBeTruthy();
      expect(["person", "agent"]).toContain(a.requesterKind);
    }
    const agentAsk = list.find((a) => a.requesterKind === "agent")!;
    expect(agentAsk.requesterName).toBe("Helper");
    expect(agentAsk.onBehalfOfName).toBeNull();
    // a teammate acting for a person carries that person's name
    await t.ctx.db.update(approvals).set({ onBehalfOf: member.id }).where(eq(approvals.id, agentAsk.id));
    const [mu] = await t.ctx.db.select().from(users).where(eq(users.id, member.id));
    const again = (await t.app.inject({ method: "GET", url: "/v1/approvals?all=true", headers: owner.headers })).json().approvals as ApprovalDto[];
    expect(again.find((a) => a.id === agentAsk.id)!.onBehalfOfName).toBe(mu!.name);
  });
});

describe("a member's own mode", () => {
  it("alone does not open an org approval: the plugin asks in chat (userModeOnly); an org rule still does", async () => {
    const o = await makeOrg(t, "Modeco");
    const m = await addMember(t, o.org.org.id, "member");
    const r = await evaluate(personInstance(t, m.id), "write_file", { path: "/work/a.md", content: "x" });
    expect(r.json()).toMatchObject({ decision: "approve", userModeOnly: true });
    expect(r.json().approvalId).toBeUndefined();
    expect(await t.ctx.db.select().from(approvals).where(eq(approvals.requesterId, m.id))).toHaveLength(0);
    const rule = await t.app.inject({ method: "PUT", url: "/v1/policies", headers: o.owner.headers, payload: { scope: "org", rules: { approve: ["write_file"] } } });
    expect(rule.statusCode).toBe(200);
    const r2 = await evaluate(personInstance(t, m.id), "write_file", { path: "/work/a.md", content: "x" });
    expect(r2.json().approvalId).toBeTruthy();
    expect(r2.json().userModeOnly).toBeUndefined();
  });
});
