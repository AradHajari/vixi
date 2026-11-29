// Settings -> Coding agents: report, list, account-wide switch, queued connect/check, usage mapping.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeApp, signup, type TestApp } from "./helpers";
import { toUsage, disabledAgents, codingReady } from "../src/services/coding-agents";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t.close(); });

const REPORT = { computerName: "MacBook", agents: {
  "claude-code": { installed: true, version: "2.1.4", loggedIn: true, auth: "subscription", plan: "Max", connect: ["cli_login", "api_key"] },
  codex: { installed: true, version: "0.6.1", loggedIn: false, connect: ["cli_login", "api_key"] },
}, meters: { "claude-code": { plan: "Max", windows: [{ id: "5h", usedFraction: 0.5, resetsAt: "2026-11-23T20:00:00Z", status: "ok" }], tokens: { day: { input: 10, output: 5, costUsd: 0.1 }, week: null, month: null }, byProject: [] } } };

describe("coding agents", () => {
  it("lists nothing until a computer exists, then what it reported; Vixi's own agent is always there and working", async () => {
    const u = await signup(t);
    expect((await t.app.inject({ method: "GET", url: "/v1/coding/agents", headers: u.headers })).json()).toEqual({ agents: [] });
    expect((await t.app.inject({ method: "PUT", url: "/v1/coding/report", headers: u.headers, payload: REPORT })).statusCode).toBe(200);
    const { agents } = (await t.app.inject({ method: "GET", url: "/v1/coding/agents", headers: u.headers })).json();
    const by = Object.fromEntries(agents.map((a: any) => [a.id, a]));
    expect(by.hermes).toMatchObject({ installed: true, loggedIn: true, enabled: true, connect: ["none"], check: { state: "ok" } });
    expect(by["claude-code"]).toMatchObject({ installed: true, loggedIn: true, auth: "subscription", plan: "Max", version: "2.1.4", computerName: "MacBook", check: { state: "never" } });
    expect(by.codex).toMatchObject({ installed: true, loggedIn: false });
    expect(by.cursor).toMatchObject({ installed: false });
  });

  it("codingReady: only agents the computer reports installed and signed in, and not switched off; any chat sees it", async () => {
    const u = await signup(t);
    expect(await codingReady(t.ctx, u.auth.user.id)).toEqual({ ready: [], computer: false });
    await t.app.inject({ method: "PUT", url: "/v1/coding/report", headers: u.headers, payload: REPORT });
    expect(await codingReady(t.ctx, u.auth.user.id)).toEqual({ ready: ["claude-code"], computer: true });   // codex is installed but signed out
    await t.app.inject({ method: "PATCH", url: "/v1/coding/agents/claude-code", headers: u.headers, payload: { enabled: false } });
    expect(await codingReady(t.ctx, u.auth.user.id)).toEqual({ ready: [], computer: true });
  });

  it("the account-wide switch persists, is per user, and Vixi cannot be switched off", async () => {
    const a = await signup(t), b = await signup(t);
    expect((await t.app.inject({ method: "PATCH", url: "/v1/coding/agents/codex", headers: a.headers, payload: { enabled: false } })).statusCode).toBe(200);
    expect(await disabledAgents(t.ctx, a.auth.user.id)).toEqual(["codex"]);
    expect(await disabledAgents(t.ctx, b.auth.user.id)).toEqual([]);
    expect((await t.app.inject({ method: "PATCH", url: "/v1/coding/agents/hermes", headers: a.headers, payload: { enabled: false } })).statusCode).toBe(400);
    await t.app.inject({ method: "PUT", url: "/v1/coding/report", headers: a.headers, payload: REPORT });
    const { agents } = (await t.app.inject({ method: "GET", url: "/v1/coding/agents", headers: a.headers })).json();
    expect(agents.find((x: any) => x.id === "codex").enabled).toBe(false);
  });

  it("a live test is queued for the computer and its answer comes back and is stored", async () => {
    const u = await signup(t);
    await t.app.inject({ method: "PUT", url: "/v1/coding/report", headers: u.headers, payload: REPORT });
    const pending = t.app.inject({ method: "POST", url: "/v1/coding/agents/claude-code/check", headers: u.headers, payload: {} });
    let req: any;
    for (let i = 0; i < 40 && !req; i++) { req = (await t.app.inject({ method: "GET", url: "/v1/coding/requests", headers: u.headers })).json().requests[0]; if (!req) await new Promise((r) => setTimeout(r, 100)); }
    expect(req).toMatchObject({ agent: "claude-code", kind: "check" });
    expect((await t.app.inject({ method: "POST", url: `/v1/coding/requests/${req.id}/done`, headers: u.headers, payload: { ok: true, ms: 1800 } })).statusCode).toBe(200);
    expect((await pending).json()).toEqual({ ok: true, ms: 1800, message: null });
    const { agents } = (await t.app.inject({ method: "GET", url: "/v1/coding/agents", headers: u.headers })).json();
    expect(agents.find((x: any) => x.id === "claude-code").check).toMatchObject({ state: "ok", ms: 1800 });
  });

  it("keys never go through control", async () => {
    const u = await signup(t);
    const r = await t.app.inject({ method: "PUT", url: "/v1/coding/agents/codex/key", headers: u.headers, payload: { key: "sk-x" } });
    expect(r.statusCode).toBe(409);
    expect(r.body).not.toContain("sk-x");
  });

  it("usage maps the meter shape and says none when nothing was reported", async () => {
    const u = await signup(t);
    await t.app.inject({ method: "PUT", url: "/v1/coding/report", headers: u.headers, payload: REPORT });
    const { agents } = (await t.app.inject({ method: "GET", url: "/v1/coding/usage", headers: u.headers })).json();
    const cc = agents.find((x: any) => x.agent === "claude-code");
    expect(cc).toMatchObject({ plan: "Max", source: "provider", windows: [{ window: "5h", utilization: 0.5, status: "ok" }], session: { tokens: 15, costUsd: 0.1 }, week: null });
    expect(agents.find((x: any) => x.agent === "codex")).toMatchObject({ source: "none", windows: [] });
    expect(toUsage("codex", { windows: [{ id: "x", usedFraction: null }] }, null).windows[0]!.utilization).toBeNull();
  });
});
