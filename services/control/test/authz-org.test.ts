// Authz fixes found by the test pass: TST-enterprise-w3-001 (who may assign teammate work), -002 (admins vs Restricted
// Spaces), -004 (DLP on org memory + teammate task input).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addPerson, call, createSpace, kApp, setupOrg, upload, type Who } from "./knowledge-helpers";
import type { TestApp } from "./helpers";
import { createAgent } from "./work-helpers";

let t: TestApp;
let owner: Who, admin: Who, member: Who, viewer: Who, guest: Who;
let agentId: string;
beforeAll(async () => {
  ({ t } = await kApp());
  const o = await setupOrg(t);
  owner = o.owner;
  admin = await addPerson(t, o.orgId, "adam@acme.test", "admin");
  member = await addPerson(t, o.orgId, "mia@acme.test", "member");
  viewer = await addPerson(t, o.orgId, "vic@acme.test", "viewer");
  guest = await addPerson(t, o.orgId, "gus@acme.test", "guest");
  agentId = (await createAgent(t, owner, { name: "Helper", job: "Helps out." })).id;
});
afterAll(async () => { await t?.close(); });

describe("TST-enterprise-w3-001: assigning teammate tasks", () => {
  it("viewers and guests are refused; members and admins can", async () => {
    for (const who of [viewer, guest]) {
      expect((await call(t, who, "POST", `/v1/agents/${agentId}/tasks`, { title: "do something" })).statusCode).toBe(403);
    }
    expect((await call(t, member, "POST", `/v1/agents/${agentId}/tasks`, { title: "write the update" })).statusCode).toBe(201);
    expect((await call(t, admin, "POST", `/v1/agents/${agentId}/tasks`, { title: "write the update" })).statusCode).toBe(201);
  });
});

describe("TST-enterprise-w3-002: Restricted Spaces", () => {
  it("an admin who was never added can't read, write or add themselves; a team Space is still admin-manageable", async () => {
    const hr = await createSpace(t, owner, { name: "Secret HR", kind: "restricted", members: [] });
    await upload(t, owner, hr.id, "salaries.md", "The CEO earns 900000");
    expect((await call(t, admin, "GET", `/v1/spaces/${hr.id}`)).statusCode).toBe(404);
    expect((await call(t, admin, "GET", `/v1/spaces/${hr.id}/members`)).statusCode).toBe(404);
    const up = await call(t, admin, "POST", `/v1/spaces/${hr.id}/files`, { name: "x.md", contentBase64: Buffer.from("x").toString("base64") });
    expect(up.statusCode).toBe(404);
    const self = await call(t, admin, "PUT", `/v1/spaces/${hr.id}/members`, { members: [{ principalType: "user", principalId: admin.id, role: "owner" }] });
    expect(self.statusCode).toBe(404);
    const team = await createSpace(t, member, { name: "Team stuff", kind: "team" });
    expect((await call(t, admin, "GET", `/v1/spaces/${team.id}`)).statusCode).toBe(200);
  });
});

describe("TST-enterprise-w3-004: DLP on org memory and task input", () => {
  const CARD = "Corporate card is 4242 4242 4242 4242 exp 12/29";
  beforeAll(async () => {
    expect((await call(t, owner, "PUT", "/v1/orgs/current/dlp", { enabled: true, actions: { card: "block", email: "redact" } })).statusCode).toBe(200);
  });
  it("org and team memories are scanned; personal agent memories are left alone", async () => {
    const blocked = await call(t, member, "POST", "/v1/knowledge/memories", { scope: "org", text: CARD });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.body).toMatch(/data loss prevention/);
    const red = await call(t, member, "POST", "/v1/knowledge/memories", { scope: "org", text: "Ask ann@acme.com about the invoice" });
    expect(red.statusCode).toBe(201);
    expect(red.json().text).toBe("Ask [REDACTED:email] about the invoice");
    expect((await call(t, member, "POST", "/v1/knowledge/memories", { scope: "agent", text: CARD })).statusCode).toBe(201);
  });
  it("teammate tasks are scanned in title and input", async () => {
    expect((await call(t, member, "POST", `/v1/agents/${agentId}/tasks`, { title: CARD })).statusCode).toBe(400);
    expect((await call(t, member, "POST", `/v1/agents/${agentId}/tasks`, { title: "pay it", input: { details: CARD } })).statusCode).toBe(400);
    const ok = await call(t, member, "POST", `/v1/agents/${agentId}/tasks`, { title: "mail ann@acme.com" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().title).toBe("mail [REDACTED:email]");
  });
});
