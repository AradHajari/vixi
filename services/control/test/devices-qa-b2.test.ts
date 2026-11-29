// QA-092 / QA-093 / QA-094: pairing races, double revoke, removed computers in chats.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, chatSessions } from "../src/db/schema";
import { instanceToken, instHeaders, listen, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const start = (name: string) => t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os: "macos", publicKey: newKey().publicKey } }).then((r) => r.json() as { code: string });
const approve = (h: Record<string, string>, code: string) => t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: h, payload: { code } });

describe("pairing and removal", () => {
  it("QA-092: approving the same code twice on Free is one 200 and one 409, never 403", async () => {
    const u = await signup(t);
    const { code } = await start("Mac");
    const rs = await Promise.all([approve(u.headers, code), approve(u.headers, code)]);
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    expect([404, 409]).toContain(codes[1]);
  });

  it("QA-093: removing an already removed device is a no-op with no second audit row", async () => {
    const u = await signup(t);
    const { code } = await start("Mac");
    const { deviceId } = (await approve(u.headers, code)).json();
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${deviceId}`, headers: u.headers })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${deviceId}`, headers: u.headers })).statusCode).toBe(204);
    const rows = (await t.ctx.db.select().from(audit).where(eq(audit.userId, u.auth.user.id))).filter((r) => r.action === "device.revoke" && r.target === deviceId);
    expect(rows).toHaveLength(1);
  });

  it("QA-094: removing a computer clears it (and the default) from the chats' stored devices and announces it", async () => {
    const u = await signup(t);
    const { code } = await start("Mac");
    const { deviceId } = (await approve(u.headers, code)).json();
    const now = t.clock.now();
    const h = instHeaders(instanceToken(t, u.auth.user.id));
    const r = await t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload: { sessions: [
      { id: "c1", runState: "idle", lastSeq: 1, lastActive: now, origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web" }, devices: [{ deviceId, state: "connected", isDefault: true, lastUsedAt: null }] },
    ] } });
    expect(r.statusCode, r.body).toBe(200);
    const own = await listen([`hermes:user:${u.auth.user.id}`]);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${deviceId}`, headers: u.headers })).statusCode).toBe(204);
    const [row] = await t.ctx.db.select().from(chatSessions).where(eq(chatSessions.id, "c1"));
    expect(row!.devices).toEqual([]);
    expect(row!.deviceIds).toEqual([]);
    const m = await own.waitFor((x) => x.message.includes('"session.activity"') && x.message.includes('"c1"'));
    expect(JSON.parse(m.message).body.devices).toEqual([]);
  });
});
