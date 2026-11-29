// Vixi AI for Work E2.7 DLP: detectors (parity vectors shared with the LiteLLM guardrail), verdicts from org settings,
// policy evaluate on tool payloads (block / approve / sensitivity), audit events, settings API, browser policy in the
// org context, legal hold + audit retention.
import { DEFAULT_DLP_ACTIONS, dlpVerdict, ibanValid, luhnValid, redactText, redactValue, scanText, scanValue } from "@hermes/protocol";
import vectors from "../../../packages/protocol/dlp.vectors.json" with { type: "json" };
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, orgs } from "../src/db/schema";
import { writeAudit } from "../src/services/audit";
import { decidePolicy } from "../src/services/policy";
import { purgeAuditRetention } from "../src/services/trust";
import { makeApp, type TestApp } from "./helpers";
import { addMember, agentInstance, createAgent, makeOrg, personInstance, type Person } from "./work-helpers";

describe("detectors", () => {
  it.each(vectors as Array<{ text: string; kinds: string[] }>)("$text", (v) => {
    expect([...new Set(scanText(v.text).map((f) => f.kind))].sort()).toEqual([...v.kinds].sort());
  });
  it("TST-sw5-w-002: a 200 KB run of address-like characters scans in linear time, and real addresses still match", () => {
    const t0 = Date.now();
    scanText(`${"a".repeat(200_000)} ${"a.".repeat(100_000)}`, false);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(scanText("mail me: Jo.Smith+tag@mail.example.co.uk, thanks", false).map((f) => f.kind)).toEqual(["email"]);
  });
  it("Luhn, IBAN mod 97, entropy-gated keyword secrets", () => {
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(ibanValid("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(ibanValid("GB82 WEST 1234 5698 7654 33")).toBe(false);
    expect(scanText("token = aaaaaaaaaaaaaaaa")).toEqual([]); // low entropy
    expect(scanText("token = Zx9fK2mQ7pL4vR8tYw3")[0]!.kind).toBe("secret");
  });
  it("redacts text and nested values, never touching ids", () => {
    expect(redactText("pay 4111 1111 1111 1111 or mail ann@acme.com", ["card"])).toBe("pay [REDACTED:card] or mail ann@acme.com");
    const opaque = "Zx9fK2mQ7pL4vR8tYw3nB6cD1eG5hJ0kA";
    expect(scanText(opaque).length).toBe(1); // reads as a secret in prose...
    const v = redactValue({ fileId: opaque, body: [`key ${opaque}`] });
    expect(v).toEqual({ fileId: opaque, body: ["key [REDACTED:secret]"] }); // ...but not as an id
    expect(scanValue({ a: { b: ["SSN 123-45-6789"] } })[0]).toMatchObject({ kind: "ssn", path: "a.b[0]" });
    expect(scanText("SSN 123-45-6789")[0]!.preview).not.toContain("45-67");
  });
  it("TST-sw16-w-001: structured data and known secret formats are found under id-shaped keys and in object keys", () => {
    for (const bad of [{ id: "4111 1111 1111 1111" }, { runId: "sk_live_abcdefghijklmnopqrstuv" }, { a: { fileId: "ann@acme.com" } }, { "4111 1111 1111 1111": 1 }, { "AKIAIOSFODNN7EXAMPLE": "x" }]) {
      expect(dlpVerdict(bad, { actions: { card: "block", secret: "block", email: "block" } }).action, JSON.stringify(bad)).toBe("block");
    }
    expect(redactValue({ id: "4111 1111 1111 1111", "ann@acme.com": 1 }, ["card", "email"])).toEqual({ id: "[REDACTED:card]", "[REDACTED:email]": 1 });
    expect(dlpVerdict({ id: "0b0e3c0e-6f0a-4c43-9d63-1c3a9f7f7a11", taskId: "t_123456" }).action).toBe("allow");
  });
  it("verdicts: strictest action wins, settings override defaults, classification rises", () => {
    expect(DEFAULT_DLP_ACTIONS.secret).toBe("block");
    expect(dlpVerdict({ t: "hello" })).toMatchObject({ action: "allow", findings: [] });
    const v = dlpVerdict({ t: "SSN 123-45-6789, mail ann@acme.com" });
    expect(v).toMatchObject({ action: "approve", classification: "restricted" });
    expect(v.reason).toContain("Social Security");
    expect(dlpVerdict({ t: "SSN 123-45-6789" }, { actions: { ssn: "redact" } })).toMatchObject({ action: "redact", redactKinds: ["ssn"] });
    expect(dlpVerdict({ t: "AKIAIOSFODNN7EXAMPLE" }, { enabled: false }).action).toBe("allow");
  });
});

describe("policy decision with DLP", () => {
  const base = { rules: { deny: [], approve: [] }, userMode: "auto" as const, orgDomains: ["acme.com"] };
  it("block → deny, approve → approval, redact → approval unless the caller can redact, sensitivity raised", () => {
    const args = { method: "POST", path: "/messages/send", to: ["bob@acme.com"], body: "key AKIAIOSFODNN7EXAMPLE" };
    expect(decidePolicy({ ...base, tool: "connected_api", args, dlp: dlpVerdict(args) })).toMatchObject({ decision: "deny" });
    const ssn = { method: "POST", path: "/crm/notes", note: "SSN 123-45-6789" };
    const d = decidePolicy({ ...base, tool: "connected_api", args: ssn, dlp: dlpVerdict(ssn) });
    expect(d.decision).toBe("approve");
    expect(d.risk.sensitivity).toBe(3);
    const red = dlpVerdict(ssn, { actions: { ssn: "redact" } });
    expect(decidePolicy({ ...base, tool: "connected_api", args: ssn, dlp: red }).decision).toBe("approve");
    expect(decidePolicy({ ...base, tool: "connected_api", args: ssn, dlp: red, dlpRedactable: true }).decision).toBe("allow");
    // A confidential finding going outside the org needs approval even in auto mode.
    const iban = { method: "POST", path: "/messages/send", to: ["x@other.example"], body: "IBAN DE89370400440532013000" };
    expect(decidePolicy({ ...base, tool: "connected_api", args: iban, dlp: dlpVerdict(iban, { actions: { iban: "allow" } }) }).decision).toBe("approve");
  });
});

describe("DLP, browser policy and legal hold through the API", () => {
  let t: TestApp;
  let owner: Person, member: Person;
  let orgId: string;
  beforeAll(async () => {
    t = await makeApp();
    const o = await makeOrg(t, "Trustco");
    owner = o.owner; orgId = o.org.org.id;
    member = await addMember(t, orgId, "member");
  });
  afterAll(async () => { await t?.close(); });
  const api = (by: Person, method: string, url: string, payload?: unknown) => t.app.inject({ method: method as "GET", url, headers: by.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });

  it("policy evaluate applies org DLP to tool payloads and audits dlp.* (no matched text)", async () => {
    const h = personInstance(t, member.id);
    const ev = (args: Record<string, unknown>) => t.app.inject({ method: "POST", url: "/internal/policy/evaluate", headers: h, payload: { tool: "connected_api", args, context: { mode: "auto" } } });
    const r = await ev({ method: "POST", path: "/crm/notes", note: "use key AKIAIOSFODNN7EXAMPLE" });
    expect(r.json()).toMatchObject({ decision: "deny", dlp: { action: "block", findings: [{ kind: "secret", count: 1 }] } });
    expect(r.json().reason).toContain("data loss prevention");
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "dlp.secret")));
    expect(a!.meta).toMatchObject({ where: "tool", action: "block", decision: "deny" });
    expect(JSON.stringify(a!.meta)).not.toContain("AKIA");
    expect((await api(member, "PUT", "/v1/orgs/current/dlp", { actions: { secret: "approve" } })).statusCode).toBe(403);
    const put = await api(owner, "PUT", "/v1/orgs/current/dlp", { actions: { secret: "approve", phone: "block" } });
    expect(put.statusCode, put.body).toBe(200);
    expect((await ev({ method: "POST", path: "/crm/notes", note: "use key AKIAIOSFODNN7EXAMPLE" })).json()).toMatchObject({ decision: "approve" });
    expect((await ev({ method: "POST", path: "/crm/notes", note: "call +1 (415) 555-0132" })).json()).toMatchObject({ decision: "deny" });
    expect((await api(owner, "PUT", "/v1/orgs/current/dlp", { actions: { secret: "maybe" } })).statusCode).toBe(400);
    await api(owner, "PUT", "/v1/orgs/current/dlp", { enabled: false });
    expect((await ev({ method: "POST", path: "/crm/notes", note: "use key AKIAIOSFODNN7EXAMPLE" })).json().decision).toBe("allow");
  });

  it("browser domains: org lists are in /internal/org/context, narrowed by the teammate's own", async () => {
    expect((await api(owner, "PUT", "/v1/orgs/current/browser-policy", { allow: ["acme.com", "*.vendorportal.io"], deny: ["pastebin.com"] })).statusCode).toBe(200);
    expect((await api(owner, "PUT", "/v1/orgs/current/browser-policy", { allow: ["not a domain"] })).statusCode).toBe(400);
    const ctxFor = async (h: Record<string, string>) => (await t.app.inject({ method: "GET", url: "/internal/org/context", headers: h })).json();
    expect((await ctxFor(personInstance(t, member.id))).browserDomains).toEqual({ allow: ["acme.com", "*.vendorportal.io"], deny: ["pastebin.com"] });
    const a = await createAgent(t, member, { name: "Portal filler", job: "x", browserDomains: { allow: ["app.vendorportal.io", "evil.example"], deny: ["mail.acme.com"] } });
    const c = await ctxFor(await agentInstance(t, a.id));
    expect(c.browserDomains).toEqual({ allow: ["app.vendorportal.io"], deny: ["pastebin.com", "mail.acme.com"] });
    const trust = (await api(owner, "GET", "/v1/orgs/current/trust")).json();
    expect(trust).toMatchObject({ browserDomains: { allow: ["acme.com", "*.vendorportal.io"] }, legalHold: false });
  });

  it("audit retention purges old org rows, skips unexported rows and anything under legal hold", async () => {
    const old = new Date(t.clock.now() - 400 * 86_400_000);
    await writeAudit(t.ctx.db, { orgId, actor: "test", action: "old.event", target: "a" });
    await writeAudit(t.ctx.db, { orgId, actor: "test", action: "old.event", target: "b" });
    await t.ctx.db.execute(sql`alter table audit disable trigger audit_append_only`);
    await t.ctx.db.update(audit).set({ at: old }).where(and(eq(audit.orgId, orgId), eq(audit.action, "old.event")));
    await t.ctx.db.execute(sql`alter table audit enable trigger audit_append_only`);
    const [o] = await t.ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
    await t.ctx.db.update(orgs).set({ settings: { ...o!.settings, retentionDays: 365 } }).where(eq(orgs.id, orgId));
    expect((await api(owner, "PUT", "/v1/orgs/current/legal-hold", { on: true, reason: "litigation" })).json()).toEqual({ legalHold: true });
    expect(await purgeAuditRetention(t.ctx)).toEqual({});
    const count = async () => (await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "old.event")))).length;
    expect(await count()).toBe(2);
    await api(owner, "PUT", "/v1/orgs/current/legal-hold", { on: false });
    expect((await purgeAuditRetention(t.ctx))[orgId]).toBe(2);
    expect(await count()).toBe(0);
    await expect(t.ctx.db.execute(sql`delete from audit where org_id = ${orgId}`)).rejects.toThrow(); // still append-only
    const [held] = await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "legal_hold.on")));
    expect(held!.meta).toMatchObject({ reason: "litigation" });
  });
});
