// POST /internal/worker/alerts: worker egress accounting → admin alerts (docs/runbooks/egress-accounting.md).
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alerts, audit, instances } from "../src/db/schema";
import { makeApp, signup, type TestApp } from "./helpers";

const SECRET = "test-worker-secret-0123456789";
const MB = 1024 * 1024;
let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await makeApp({ env: { WORKER_ALERT_SECRET: SECRET, ADMIN_EMAILS: "ops@example.com" } });
  off = await makeApp();
});
afterAll(async () => { await t?.close(); await off.close(); });

const hdr = { authorization: `Worker ${SECRET}` };
const body = (instanceId: string, bytes: number) => ({ kind: "egress.upload", instanceId, bytes, windowSeconds: 600, thresholdBytes: 50 * MB, node: "worker-1" });

async function instanceOf(app: TestApp, userId: string) {
  const [row] = await app.ctx.db.select().from(instances).where(eq(instances.userId, userId));
  return row!;
}

describe("worker alerts", () => {
  it("is disabled (404) without WORKER_ALERT_SECRET", async () => {
    const r = await off.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body("00000000-0000-0000-0000-000000000000", 1) });
    expect(r.statusCode).toBe(404);
  });

  it("rejects missing or wrong auth", async () => {
    const p = body("00000000-0000-0000-0000-000000000000", 1);
    expect((await t.app.inject({ method: "POST", url: "/internal/worker/alerts", payload: p })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: { authorization: "Worker wrong-secret-xxxxxxxxxxxx" }, payload: p })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: { authorization: `Edge ${SECRET}` }, payload: p })).statusCode).toBe(401);
  });

  it("validates the body and 404s an unknown instance", async () => {
    expect((await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: { kind: "other" } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body("not-a-uuid", 1) })).statusCode).toBe(400);
    const r = await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body("00000000-0000-0000-0000-000000000000", 60 * MB) });
    expect(r.statusCode).toBe(404);
  });

  it("raises a warning alert, dedupes within the hour, escalates to critical", async () => {
    const u = await signup(t);
    const inst = await instanceOf(t, u.auth.user.id);
    const r1 = await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body(inst.id, 73 * MB) });
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ ok: true, severity: "warning", deduped: false });
    let rows = await t.ctx.db.select().from(alerts).where(eq(alerts.userId, u.auth.user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "egress.upload", severity: "warning", message: "Instance uploaded 73 MB in 10 min (threshold 50 MB)" });
    expect(rows[0]!.meta).toMatchObject({ instanceId: inst.id, bytes: 73 * MB, maxBytes: 73 * MB, count: 1, node: "worker-1" });

    const r2 = await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body(inst.id, 250 * MB) });
    expect(r2.json()).toEqual({ ok: true, severity: "critical", deduped: true });
    rows = await t.ctx.db.select().from(alerts).where(eq(alerts.userId, u.auth.user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ severity: "critical", message: "Instance uploaded 250 MB in 10 min (threshold 50 MB)" });
    expect(rows[0]!.meta).toMatchObject({ maxBytes: 250 * MB, count: 2 });

    const a = await t.ctx.db.select().from(audit).where(and(eq(audit.userId, u.auth.user.id), eq(audit.action, "alert.egress_upload")));
    expect(a).toHaveLength(2);
    expect(a[0]!.actor).toBe("worker:worker-1");

    // A resolved alert is not reused; an hour later a new one is created.
    await t.ctx.db.update(alerts).set({ resolvedAt: new Date(t.clock.now()) }).where(eq(alerts.userId, u.auth.user.id));
    await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body(inst.id, 60 * MB) });
    t.clock.advance(61 * 60 * 1000);
    await t.app.inject({ method: "POST", url: "/internal/worker/alerts", headers: hdr, payload: body(inst.id, 60 * MB) });
    rows = await t.ctx.db.select().from(alerts).where(eq(alerts.userId, u.auth.user.id));
    expect(rows).toHaveLength(3);

    const admin = await signup(t, { email: "ops@example.com" });
    const list = (await t.app.inject({ method: "GET", url: "/v1/admin/alerts", headers: admin.headers })).json();
    expect(list.some((x: { kind: string; userId: string }) => x.kind === "egress.upload" && x.userId === u.auth.user.id)).toBe(true);
  });
});
