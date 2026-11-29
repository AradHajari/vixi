// Standing alerts are resolved once their condition clears (wake problems when the instance comes up, capacity when
// nobody waits), instead of piling up open for ever.
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alerts } from "../src/db/schema";
import { raiseAlert } from "../src/services/audit";
import { edgeHeaders, instanceToken, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const open = async (kind: string, userId?: string) =>
  (await t.ctx.db.select().from(alerts).where(and(eq(alerts.kind, kind), isNull(alerts.resolvedAt)))).filter((a) => !userId || a.userId === userId);

describe("alert auto-resolve", () => {
  it("a wake timeout/failure is resolved when the instance comes up; others' stay open", async () => {
    const a = await signup(t), b = await signup(t);
    await raiseAlert(t.ctx.db, { kind: "instance_wake_timeout", message: "stuck", userId: a.auth.user.id });
    await raiseAlert(t.ctx.db, { kind: "instance_wake_failed", message: "failed", userId: a.auth.user.id });
    await raiseAlert(t.ctx.db, { kind: "instance_wake_timeout", message: "stuck", userId: b.auth.user.id });
    await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t, a.auth.user.id) } });
    await t.ctx.orchestrator.idle();
    expect(await open("instance_wake_timeout", a.auth.user.id)).toHaveLength(0);
    expect(await open("instance_wake_failed", a.auth.user.id)).toHaveLength(0);
    expect(await open("instance_wake_timeout", b.auth.user.id)).toHaveLength(1);
  });

  it("capacity alerts are resolved once nobody is waiting", async () => {
    await raiseAlert(t.ctx.db, { kind: "capacity", message: "full" });
    expect((await open("capacity")).length).toBeGreaterThan(0);
    await t.ctx.orchestrator.admitQueued();
    expect(await open("capacity")).toHaveLength(0);
  });
});
