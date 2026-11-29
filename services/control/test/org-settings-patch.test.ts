// TST-ent-004: PATCH /v1/orgs/current takes a strict allow-list of settings; DLP / kill-switch / SSO / unknown keys are rejected.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orgs } from "../src/db/schema";
import { makeApp, type TestApp } from "./helpers";
import { addMember, makeOrg, type Person } from "./work-helpers";

let t: TestApp;
let owner: Person, admin: Person;
let orgId: string;
beforeAll(async () => {
  t = await makeApp();
  const o = await makeOrg(t, "Patchco");
  owner = o.owner; orgId = o.org.org.id;
  admin = await addMember(t, orgId, "admin");
});
afterAll(async () => { await t?.close(); });

const patch = (who: Person, body: object) => t.app.inject({ method: "PATCH", url: "/v1/orgs/current", headers: who.headers, payload: body });
const settings = async () => (await t.ctx.db.select().from(orgs).where(eq(orgs.id, orgId)))[0]!.settings as Record<string, unknown>;

describe("PATCH /v1/orgs/current settings allow-list", () => {
  it.each([
    [{ dlp: { enabled: false } }], [{ killedAt: "2020-01-01" }], [{ killedBy: "x" }], [{ ssoBreakGlassUserId: "x" }],
    [{ browserDomains: { allow: [], deny: [] } }], [{ retentionDays: -9999 }], [{ caps: { enabled: false, overage: true, x: 1 } }],
    [{ caps: { enabled: "no" } }], [{ nonsense: 1 }], [{ edu: { retentionDays: 1 } }],
  ])("rejects %j", async (s) => {
    const before = JSON.stringify(await settings());
    const r = await patch(owner, { settings: s });
    expect(r.statusCode, r.body).toBe(400);
    expect(JSON.stringify(await settings())).toBe(before);
  });

  it("rejects unknown top-level keys", async () => {
    expect((await patch(owner, { name: "X", isAdmin: true })).statusCode).toBe(400);
  });

  it("still accepts the legitimate keys (caps, meetings, allowGuest, approvalTtlHours)", async () => {
    const r = await patch(admin, { settings: { caps: { enabled: true, overage: true }, meetings: { autoJoin: "all" }, allowGuest: false, approvalTtlHours: 48 } });
    expect(r.statusCode, r.body).toBe(200);
    expect(await settings()).toMatchObject({ caps: { enabled: true, overage: true }, meetings: { autoJoin: "all" }, allowGuest: false, approvalTtlHours: 48 });
  });

  it("retentionDays: owner only, and bounded to 30..3650", async () => {
    expect((await patch(admin, { settings: { retentionDays: 365 } })).statusCode).toBe(403);
    expect((await patch(owner, { settings: { retentionDays: 5 } })).statusCode).toBe(400);
    expect((await patch(owner, { settings: { retentionDays: 365 } })).statusCode).toBe(200);
    expect((await settings()).retentionDays).toBe(365);
  });
});
