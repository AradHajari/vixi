// Vixi AI for Work mock: every client.work method against the stateful Acme Robotics scenario.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesApiError, HermesClient, deviceKeyFromSeed, isDryRun, memoryStore } from "@hermes/client";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1 });
let urls: { apiUrl: string; edgeUrl: string };
let n = 40;
async function signedIn(seed: "owner" | "member" | "viewer" | null = "owner") {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(n++));
  const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" } });
  const email = `work-${n}@example.com`;
  await c.signup(email, "password123", `Tester ${n}`);
  if (seed) await fetch(`${urls.apiUrl}/__mock/work/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role: seed }) });
  return { c, w: c.work, email };
}
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as HermesApiError; } throw new Error("expected an error"); };

beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("work mock: org", () => {
  it("no org → null; POST /orgs creates one with a company and a personal space", async () => {
    const { w } = await signedIn(null);
    // GET /v1/orgs/mine answers 200 { org: null } (no 404 fallback to /orgs/current).
    const seen: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => { const r = await orig(u, i); if (String(u).includes("/v1/orgs/")) seen.push(`${r.status} ${new URL(String(u)).pathname}`); return r; }) as typeof fetch;
    try { expect(await w.currentOrg()).toBeNull(); } finally { globalThis.fetch = orig; }
    expect(seen).toEqual(["200 /v1/orgs/mine"]);
    const cur = await w.createOrg({ name: "Globex", domain: "globex.example" });
    expect(cur.membership.role).toBe("owner");
    expect(cur.seats).toEqual({ total: 1, used: 1, available: 0 });
    expect((await w.spaces()).map((s) => s.kind).sort()).toEqual(["company", "personal"]);
    expect((await w.domains())[0]).toMatchObject({ domain: "globex.example", verifiedAt: null, txtRecord: expect.stringMatching(/^vixi-verify=/) });
    expect((await fails(w.invite({ emails: ["a@globex.example"], role: "member" }))).status).toBe(402);
    expect((await w.invite({ emails: ["v@globex.example"], role: "viewer" })).invited).toHaveLength(1);
  });

  it("Acme: 40 people, full seats → 402 with the seat message; viewers are free; join by token", async () => {
    const { w } = await signedIn();
    const cur = (await w.currentOrg())!;
    expect(cur.org.name).toBe("Acme Robotics");
    expect(cur.seats).toEqual({ total: 40, used: 40, available: 0 });
    const people = (await w.members()).filter((m) => m.kind === "person");
    expect(people).toHaveLength(40);
    expect((await w.groups()).map((g) => g.name)).toEqual(expect.arrayContaining(["Sales", "Eng", "Finance", "People"]));
    const e = await fails(w.invite({ emails: ["new.hire@acme-robotics.com"], role: "member" }));
    expect(e).toMatchObject({ status: 402, code: "upgrade_required" });
    expect(e.message).toMatch(/No free seats \(40 of 40 in use\)/);
    const other = await signedIn(null);
    await w.invite({ emails: [other.email], role: "viewer" });
    const token = ((await (await fetch(`${urls.apiUrl}/__mock/work/invite-token?email=${encodeURIComponent(other.email)}`)).json()) as { token: string }).token;
    const joined = await other.w.acceptInvite(token);
    expect(joined.membership.role).toBe("viewer");
    expect(joined.permissions).toEqual(["knowledge.ask"]);
    expect((await fails(other.w.audit())).status).toBe(403);
  });

  it("domains, SSO validation, SCIM token once, billing seats, kill switch", async () => {
    const { w } = await signedIn();
    expect((await fails(w.verifyDomain("acmerobotics.io"))).code).toBe("not_verified");
    expect((await w.verifyDomain((await w.addDomain("acme.example")).domain)).verifiedAt).toBeTruthy();
    expect((await fails(w.saveSso({ kind: "oidc", enforce: false, config: { issuer: "http://insecure", clientId: "x", clientSecret: "y" } }))).message).toMatch(/https/);
    expect((await fails(w.saveSso({ kind: "saml", enforce: false, config: { idpIssuer: "e", entryPoint: "https://idp.example/sso", certs: ["nope"] } }))).message).toMatch(/BEGIN CERTIFICATE/);
    const sso = await w.saveSso({ kind: "oidc", enforce: true, config: { issuer: "https://acme.okta.com", clientId: "0oa1", clientSecret: "s3cret" } });
    expect(sso).toMatchObject({ kind: "oidc", enforce: true, config: { hasClientSecret: true } });
    expect(JSON.stringify(sso)).not.toContain("s3cret");
    const t1 = await w.rotateScimToken();
    expect(t1).toMatchObject({ token: expect.stringMatching(/^tvx_scim_/), baseUrl: expect.stringMatching(/\/scim\/v2$/) });
    expect(JSON.stringify(await w.sso())).not.toContain(t1.token);
    const b = await w.billing();
    expect(b).toMatchObject({ plan: "business", seats: 40, seatsUsed: 40, pooledCreditsCents: 100_000, interval: "year", seatPriceCents: 50_400 });
    await w.checkout({ plan: "business", seats: 45, interval: "year" });
    expect((await w.currentOrg())!.seats.available).toBe(5);
    const agents = await w.agents();
    const scout = agents.find((a) => a.name === "Scout")!;
    expect(await w.kill("agent", scout.id)).toMatchObject({ target: "agent", id: scout.id, resumed: false, affected: 1 });
    expect((await w.agent(scout.id)).stage).toBe("paused");
    await w.kill("agent", scout.id, { resume: true });
    expect((await w.agent(scout.id)).stage).toBe("shadow");
  });
});

describe("work mock: knowledge", () => {
  it("cited answer with [n], conflict note, verified answer", async () => {
    const { w } = await signedIn();
    const a = await w.answer("What's the travel per diem?");
    expect(a.answer_md).toMatch(/\[1\]/);
    expect(a.citations[0]).toMatchObject({ n: 1, title: "Travel & Expense Policy 2026", owner: "Daniel Novak", space: "Acme Robotics" });
    expect(a.conflictNote).toMatch(/2025/);
    // …and the laptop disagreement shows on the laptop answer, where it's relevant.
    expect((await w.answer("How fast do new laptops arrive?")).conflictNote).toMatch(/Laptop delivery/);
    expect(a.verifiedAnswerId).toBeTruthy();
    expect(a.confidence).toBe(0.95);
  });

  it("restricted hint → access request; Board content never leaks", async () => {
    const { w } = await signedIn();
    const a = await w.answer("What's the FY27 budget for engineering?");
    expect(a.restrictedHints).toEqual([{ ownerName: "Priya Raman", ownerId: expect.any(String), documentTitleRedacted: true, documentId: expect.any(String) }]);
    // The handbook's laptop disagreement has nothing to do with the budget: no note.
    expect(a.conflictNote).toBeNull();
    expect(JSON.stringify(a)).not.toContain("FY27 budget model");
    const r = await w.requestAccess(a.restrictedHints[0]!.documentId, "Planning Q1 hiring");
    expect(r).toMatchObject({ status: "pending", ownerId: a.restrictedHints[0]!.ownerId });
    expect((await w.accessRequests()).mine[0]!.id).toBe(r.id);
    const board = await w.answer("What did the board decide about the acquisition?");
    expect(board.restrictedHints).toEqual([]);
    expect(board.gapId).toBeTruthy();
    expect((await w.search("board deck")).map((x) => x.title)).not.toContain("Q3 board deck");
    const spaces = await w.spaces();
    expect(spaces.find((s) => s.name === "Board")).toBeUndefined();
  });

  it("spaces + upload + Drive source sync, answer from the upload, save + verify, gap draft, exposure fix", async () => {
    const { w } = await signedIn();
    const sp = await w.createSpace({ name: "Robotics R&D", kind: "team", classification: "confidential" });
    const up = await w.uploadFile(sp.id, { name: "gripper.md", contentBase64: Buffer.from("The gripper torque limit is 12 Nm on the R2 arm.").toString("base64") });
    expect(up.document).toMatchObject({ title: "gripper.md", indexed: true, classification: "confidential" });
    const ans = await w.answer("What is the gripper torque limit?");
    expect(ans.citations[0]).toMatchObject({ documentId: up.document.id, space: "Robotics R&D" });
    expect((await fails(w.addSource(sp.id, { provider: "web", config: { url: "https://docs.acme.example" } }))).status).toBe(400);
    const src = await w.addSource(sp.id, { provider: "drive", connectionRef: "user:google", config: { folderIds: ["1AbCdEfGhIjK"] } });
    expect(src.status).toBe("syncing");
    await new Promise((r) => setTimeout(r, 1700));
    const detail = await w.space(sp.id);
    expect(detail.sources.find((x) => x.id === src.id)).toMatchObject({ status: "idle", documents: 48 });
    expect(detail.members).toEqual([expect.objectContaining({ principalType: "user", role: "owner" })]);
    const saved = await w.saveAnswer({ question: "Gripper torque?", answer_md: "12 Nm [1].", citations: [{ n: 1, documentId: up.document.id }], spaceId: sp.id });
    expect((await w.verifyAnswer(saved.id)).status).toBe("verified");
    const gap = (await w.gaps())[0]!;
    expect(await w.draftGap(gap.id)).toMatchObject({ status: "draft", question: gap.question });
    const f = (await w.exposureFindings()).find((x) => x.status === "open")!;
    expect((await w.fixExposure(f.id)).status).toBe("fixed");
  });
});

describe("work mock: teammates, workflows, approvals, audit", () => {
  it("kit → draft → shadow (10 proposals) → promotion blocked → accept all → supervised", async () => {
    const { w, c } = await signedIn();
    const kits = await w.templates();
    expect(kits).toHaveLength(10);
    const kit = kits.find((k) => k.id === "weekly-status")!;
    const me = (await w.currentOrg())!.membership.userId;
    const a = await w.createAgent({ name: "Quill", template: kit.id, ownerId: me });
    expect(a).toMatchObject({ stage: "shadow", job: kit.agentTemplate.job, budgetCentsMonth: kit.agentTemplate.budgetCentsMonth, stats: { waiting: 10 } });
    const proposals = (await w.tasks(a.id)).filter((t) => t.proposal && t.accepted === null);
    expect(proposals).toHaveLength(10);
    expect((await fails(w.setStage(a.id, "supervised"))).message).toMatch(/at least 10 reviewed proposals/);
    expect((await w.tasks(a.id, { proposals: true })).length).toBe(10);
    for (const t of proposals) await w.acceptTask(a.id, t.id);
    expect((await w.scorecard(a.id)).promotion.eligible).toBe(true);
    expect((await w.setStage(a.id, "supervised")).stage).toBe("supervised");
    void c;
  });

  it("delegations, digest settings", async () => {
    const { w } = await signedIn();
    const penny = (await w.agents()).find((a) => a.name === "Penny")!;
    expect(penny.stats).toMatchObject({ tasksDone: expect.any(Number), lastTask: expect.objectContaining({ title: expect.any(String) }) });
    expect((await fails(w.delegate({ agentId: penny.id, tools: ["gmail.send"], resources: {}, expiresAt: new Date(Date.now() - 1000).toISOString() }))).message).toMatch(/future/);
    const d = await w.delegate({ agentId: penny.id, tools: ["gmail.send"], resources: {}, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    await w.revokeDelegation(d.id);
    expect((await w.delegations(penny.id)).find((x) => x.id === d.id)!.revokedAt).toBeTruthy();
    expect((await w.updateAgent(penny.id, { digest: { cadence: "weekly", channel: "slack" } })).digest?.cadence).toBe("weekly");
    expect((await w.updateAgent(penny.id, { budget: 20_000 })).budgetCentsMonth).toBe(20_000);
  });

  it("compile → save → estimate → dry run (no side effects) → turn on → live run waits for approval → approve → replay", async () => {
    const { w } = await signedIn();
    const g = await w.compileWorkflow("Every Friday at 3pm, summarize this week's Linear issues, Mia approves, then post to #eng-weekly");
    expect(g.graph.nodes[0]!.config).toMatchObject({ kind: "schedule", cron: "0 15 * * 5" });
    expect(g.graph.nodes.map((x) => x.type)).toEqual(["trigger", "fetch", "agent", "approval", "notify"]);
    expect(g.estimate.perRunCents).toBeGreaterThan(0);
    const wf = await w.createWorkflow({ name: g.name, description: g.description, graph: g.graph });
    expect(wf).toMatchObject({ status: "draft", version: 1, trigger: { kind: "schedule" } });
    expect((await w.estimate(wf.id)).perRunCents).toBeGreaterThan(0);
    const dry = await w.startRun(wf.id, { mode: "dry" });
    if (!isDryRun(dry)) throw new Error("expected a dry run");
    expect(dry.run.status).toBe("succeeded");
    expect(dry.wouldDo.map((x) => x.nodeId)).toEqual([g.graph.nodes[4]!.id]);
    await w.updateWorkflow(wf.id, { status: "paused" });
    expect((await fails(w.startRun(wf.id, { mode: "live" }))).status).toBe(409);
    expect((await w.updateWorkflow(wf.id, { status: "active" })).status).toBe("active");
    const live = await w.startRun(wf.id, { mode: "live" });
    if (isDryRun(live)) throw new Error("expected a live run");
    expect(live.status).toBe("waiting");
    const apr = (await w.approvals({ status: "pending" })).find((a) => a.runRef.workflowRunId === live.id)!;
    await w.decideApproval(apr.id, { approve: true });
    expect((await w.run(live.id)).status).toBe("succeeded");
    const again = await w.replayRun(dry.run.id);
    expect(isDryRun(again) && again.run.replayOf).toBe(dry.run.id);
    const kit = await w.fromKit({ kitId: "weekly-status" });
    expect(kit.agent.stage).toBe("shadow");
    expect(kit.workflows[0]).toMatchObject({ status: "draft", source: { kit: "weekly-status" } });
  });

  it("approvals: tainted approve; money needs a passkey proof", async () => {
    const { w } = await signedIn();
    const list = await w.approvals({ status: "pending" });
    expect(list).toHaveLength(4);
    const tainted = list.find((a) => a.tainted)!;
    expect(tainted.risk.reach).toBe(3);
    expect((await w.decideApproval(tainted.id, { approve: true, note: "Checked the answers" })).status).toBe("approved");
    const money = list.find((a) => a.requiresPasskey)!;
    expect(await fails(w.decideApproval(money.id, { approve: true }))).toMatchObject({ status: 403, code: "reauth_required" });
    expect((await w.decideApproval(money.id, { approve: false })).status).toBe("denied");
    const audit = await w.audit({ action: "approval.*" });
    expect(audit.events[0]).toMatchObject({ action: "approval.deny", target: money.id, meta: expect.objectContaining({ tool: "quickbooks.pay_bill" }) });
  });

  it("audit has screenshot evidence; policies enforce the org ceiling; analytics", async () => {
    const { w } = await signedIn();
    const ev = (await w.audit()).events.find((e) => e.evidenceRef)!;
    const blob = await w.auditEvidence(ev.evidenceRef!);
    expect(blob.type).toBe("image/svg+xml");
    expect((await fails(w.savePolicy({ scope: "org", rules: { mode: "smart", browser: { allow: [] } } as never }))).status).toBe(400);
    expect((await fails(w.savePolicy({ scope: "agent", scopeId: "00000000-0000-4000-8000-000000000000", rules: { mode: "auto" } }))).message).toMatch(/Unknown agent/);
    expect((await w.savePolicy({ scope: "role", scopeId: "member", rules: { mode: "manual", deny: ["gmail.send"] } })).rules.mode).toBe("manual");
    const ov = await w.analytics();
    expect(ov.adoption.members).toBe(40);
    expect(ov.spend.byAgent.map((x) => x.name)).toEqual(["Penny", "Scout", "Ivy"]);
    expect(ov.series).toHaveLength(30);
    const x = await w.addAuditExport({ kind: "webhook", config: { url: "https://hooks.acme.example/audit", secret: "abcdef1234567890" } });
    expect(x.config).toEqual({ url: "https://hooks.acme.example/audit" });
    await w.removeAuditExport(x.id);
  });

  it("member role cannot read audit or analytics", async () => {
    const { w } = await signedIn("member");
    expect((await fails(w.audit())).status).toBe(403);
    expect((await fails(w.analytics())).status).toBe(403);
    expect((await w.approvals()).length).toBe(6);
  });
});

describe("work mock: SSO sign-in", () => {
  it("discover by verified domain → start (JIT member) → callback exchange → signed in", async () => {
    const { c, w } = await signedIn();
    await w.saveSso({ kind: "oidc", enforce: false, config: { issuer: "https://acme.okta.com", clientId: "0oa1", clientSecret: "s3cret" } });
    const d = await c.ssoDiscover("Pat.New@Acme-Robotics.com");
    expect(d).toMatchObject({ sso: true, orgName: "Acme Robotics", kind: "oidc", enforce: false });
    expect(await c.ssoDiscover("pat@unverified.example")).toEqual({ sso: false });
    if (!d.sso) throw new Error("unreachable");
    const mkClient = () => { const k = deviceKeyFromSeed(new Uint8Array(32).fill(n++)); return new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => k, device: { name: "vitest", platform: "web" } }); };
    const fresh = mkClient();
    const start = await fresh.ssoStartUrl(d.slug, "pat.new@acme-robotics.com", d.startUrl);   // carries THIS device's public key
    const r = await fetch(start, { redirect: "manual", headers: { referer: "http://web.test/signin" } });
    expect(r.status).toBe(303);
    const back = new URL(r.headers.get("location")!);
    expect(back.origin + back.pathname).toBe("http://web.test/auth/callback");
    // login CSRF (security review H1): a different device presenting this exchange is refused and does not use it up
    expect((await fails(mkClient().oauthExchange(back.searchParams.get("exchange")!))).status).toBe(401);
    await fresh.oauthExchange(back.searchParams.get("exchange")!);
    expect((await fresh.me()).user.email).toBe("pat.new@acme-robotics.com");
    expect((await fresh.work.currentOrg())?.membership.role).toBe("member");
    expect((await fails(fresh.oauthExchange(back.searchParams.get("exchange")!))).status).toBe(401); // single use
  });

  it("a sign-in must start from the device that finishes it: no public key at start is refused", async () => {
    const { c, w } = await signedIn();
    await w.saveSso({ kind: "oidc", enforce: false, config: { issuer: "https://acme.okta.com", clientId: "0oa1", clientSecret: "s3cret" } });
    const d = await c.ssoDiscover("pat.new@acme-robotics.com");
    if (!d.sso) throw new Error("unreachable");
    const u = new URL(d.startUrl);
    u.searchParams.set("login_hint", "pat.new@acme-robotics.com");
    const r = await fetch(u, { redirect: "manual", headers: { referer: "http://web.test/signin" } });
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("Please update Vixi AI to sign in.");
    const j = await fetch(`${u}&format=json`);
    expect(j.status).toBe(426);
    expect((await j.json()).error.code).toBe("client_update_required");
  });
});
