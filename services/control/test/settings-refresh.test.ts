// PATCH /v1/settings pushes a settings refresh to the running agent (container or computer), not only at its ~60 s poll.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instances } from "../src/db/schema";
import { edgeHeaders, instanceToken, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const refreshed: Array<[string, string]> = [];
beforeAll(async () => {
  t = await makeApp();
  const orig = t.ctx.events.instanceRefresh.bind(t.ctx.events);
  t.ctx.events.instanceRefresh = async (userId: string, what: "work" | "settings") => { refreshed.push([userId, what]); return orig(userId, what); };
});
afterAll(async () => { await t?.close(); });

const patch = (h: Record<string, string>, payload: Record<string, unknown>) => t.app.inject({ method: "PATCH", url: "/v1/settings", headers: h, payload });

describe("settings refresh", () => {
  it("a tightened reviewMode reaches a running container and a computer runner at once", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    // Container up.
    await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t, uid) } });
    expect((await t.ctx.db.select().from(instances).where(eq(instances.userId, uid)))[0]!.status).toBe("running");
    refreshed.length = 0;
    expect((await patch(owner.headers, { reviewMode: "manual" })).statusCode).toBe(200);
    expect(refreshed).toContainEqual([uid, "settings"]);

    // A computer runs the agent: the container row is asleep, the runner is online.
    await t.ctx.db.update(instances).set({ status: "asleep", runnerKind: "device", runnerOnline: true }).where(eq(instances.userId, uid));
    refreshed.length = 0;
    expect((await patch(owner.headers, { reviewMode: "auto" })).statusCode).toBe(200);
    expect(refreshed).toContainEqual([uid, "settings"]);

    // Unrelated keys do not push.
    refreshed.length = 0;
    expect((await patch(owner.headers, { bestOfTwo: false })).statusCode).toBe(200);
    expect(refreshed).toEqual([]);
  });
});
