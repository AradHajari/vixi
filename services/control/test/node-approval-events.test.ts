// POST /internal/instance/events: the instance nudges its owner's clients about a pending Mac approval (control room).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, listen, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

describe("POST /internal/instance/events", () => {
  it("relays node_approval to the owner's user channel and reports who heard it", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const own = await listen([`hermes:user:${s.auth.user.id}`]);
    const stranger = await listen([`hermes:user:${other.auth.user.id}`]);
    const r = await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: instHeaders(instanceToken(t, s.auth.user.id)), payload: { kind: "node_approval", body: { pending: 2 } } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().sockets).toBeGreaterThanOrEqual(1); // our test listener is the "edge"
    const m = await own.waitFor((x) => x.message.includes("node_approval"));
    expect(JSON.parse(m.message)).toEqual({ ch: "events", kind: "node_approval", body: { pending: 2 } });
    await new Promise((res) => setTimeout(res, 100));
    expect(stranger.messages).toHaveLength(0);
    own.close(); stranger.close();
  });

  it("reports 0 sockets when nobody listens, refuses other kinds and non-instances", async () => {
    const s = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "node_approval", body: { pending: 0 } } })).json()).toEqual({ sockets: 0 });
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "payment", body: { pending: 1 } } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: s.headers, payload: { kind: "node_approval", body: { pending: 1 } } })).statusCode).toBe(401);
  });
});
