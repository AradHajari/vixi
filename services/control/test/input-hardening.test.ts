// QA round 2b (api-chaos): ids Postgres can't parse, NUL characters and non-object bodies are the caller's mistake (4xx),
// never a 500; deletes of things that don't exist say so.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasNul, pgCode } from "../src/app";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
let h: Record<string, string>;
let deviceId: string;
beforeAll(async () => {
  t = await makeApp();
  const s = await signup(t);
  h = s.headers;
  deviceId = s.auth.device.id;
});
afterAll(async () => { await t?.close(); });

const call = (method: string, url: string, payload?: unknown, raw?: string) => t.app.inject({
  method: method as "GET", url, headers: { ...h, ...(raw !== undefined ? { "content-type": "application/json" } : {}) },
  ...(raw !== undefined ? { payload: raw } : payload !== undefined ? { payload: payload as object } : {}),
});

describe("input hardening", () => {
  it("non-uuid path ids are 404, not 500", async () => {
    expect((await call("DELETE", "/v1/calendar/accounts/not-a-uuid")).statusCode).toBe(404);
    expect((await call("POST", "/v1/calendar/events/not-a-uuid/discard", {})).statusCode).toBe(404);
  });

  it("NUL in JSON strings, keys, path params or the query is 400", async () => {
    for (const [url, raw] of [["/v1/todos", '{"title":"a\\u0000b"}'], ["/v1/edu/sets", '{"title":"x","text":"a\\u0000b"}'], ["/v1/todos", '{"a\\u0000":1}']] as const) {
      const r = await call("POST", url, undefined, raw);
      expect(r.statusCode, url).toBe(400);
      expect(r.json().error.code).toBe("invalid");
    }
    expect((await call("POST", "/v1/workspace-suggestions/a%00b/dismiss", {})).statusCode).toBe(400);
    expect((await call("GET", "/v1/calendar/events?from=a%00b")).statusCode).toBe(400);
    expect(t.logs.join("")).not.toContain("unhandled error");
  });

  it("dismissing a suggestion that doesn't exist is 404; PATCH /v1/settings needs an object", async () => {
    expect((await call("POST", `/v1/workspace-suggestions/${randomUUID()}/dismiss`, {})).statusCode).toBe(404);
    for (const raw of ["null", "[]", "1", '"x"']) expect((await call("PATCH", "/v1/settings", undefined, raw)).statusCode, raw).toBe(raw === "null" ? 200 : 400);
  });

  it("removing the push token of someone else's / no device is 404; of your own device it is idempotent", async () => {
    expect((await call("DELETE", `/v1/devices/${randomUUID()}/push-token`)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/devices/${deviceId}/push-token`)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/devices/${deviceId}/push-token`)).statusCode).toBe(204);
  });

  it("helpers: hasNul walks nested values; pgCode unwraps drizzle's cause", () => {
    expect(hasNul({ a: [{ b: "x\u0000" }] })).toBe(true);
    expect(hasNul({ a: ["x"], n: 1, z: null })).toBe(false);
    expect(pgCode(Object.assign(new Error("Failed query"), { cause: { code: "22P02" } }))).toBe("22P02");
    expect(pgCode(new Error("x"))).toBeNull();
  });

  it("a Postgres data exception that reaches the handler (here a non-uuid event id) answers 400, not 500", async () => {
    const r = await call("GET", "/v1/calendar/events/not-a-uuid");
    expect(r.statusCode).toBeLessThan(500);
    expect(t.logs.join("")).not.toContain("unhandled error");
  });
});

describe("slow request bodies", () => {
  it("a body trickled slower than BODY_TIMEOUT_MS gets the connection closed; a normal one on the same app is served", async () => {
    const { connect } = await import("node:net");
    const s = await makeApp({ env: { BODY_TIMEOUT_MS: "400" } });
    try {
      const addr = await s.app.listen({ port: 0, host: "127.0.0.1" });
      const port = Number(new URL(addr).port);
      const t0 = Date.now();
      const closedAfter = await new Promise<number>((resolve, reject) => {
        const sock = connect(port, "127.0.0.1", () => {
          sock.write("PATCH /v1/settings HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2000\r\n\r\n{");
          const drip = setInterval(() => sock.write(" "), 100);
          sock.on("close", () => { clearInterval(drip); resolve(Date.now() - t0); });
        });
        sock.on("error", () => undefined);
        setTimeout(() => reject(new Error("still open after 10 s")), 10_000).unref();
      });
      expect(closedAfter).toBeLessThan(5_000);
      const ok = await fetch(`${addr}/v1/settings`, { method: "PATCH", headers: { ...h, "content-type": "application/json" }, body: "{}" });
      expect(ok.status).toBe(401); // another app's token; the point is it answered
      // the deadline grows with the declared size (32 KB/s): a 2 MB upload is not cut at BODY_TIMEOUT_MS
      const bigOpen = await new Promise<boolean>((resolve) => {
        const sock = connect(port, "127.0.0.1", () => {
          sock.write("POST /v1/feedback HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2000000\r\n\r\n{");
          const drip = setInterval(() => sock.write(" "), 100);
          let closed = false;
          sock.on("close", () => { closed = true; });
          setTimeout(() => { clearInterval(drip); resolve(!closed); sock.destroy(); }, 1_500);
        });
        sock.on("error", () => undefined);
      });
      expect(bigOpen).toBe(true);
    } finally { await s.close(); }
  });
});

describe("public API load shedding", () => {
  it("over PUBLIC_MAX_INFLIGHT_PER_TOKEN /v1 requests at once answer 429 at once; /internal and other callers still get through", async () => {
    const s = await makeApp({ env: { PUBLIC_MAX_INFLIGHT_PER_TOKEN: "2", PUBLIC_MAX_INFLIGHT: "3" } });
    try {
      const [a, b, c] = [await signup(s), await signup(s), await signup(s)];
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      const orig = s.ctx.orchestrator.state.bind(s.ctx.orchestrator);
      s.ctx.orchestrator.state = async (uid: string) => { await gate; return orig(uid); };
      const get = (u: { headers: Record<string, string> }) => s.app.inject({ method: "GET", url: "/v1/instance", headers: u.headers });
      const held = [get(a), get(a)];
      await new Promise((r) => setTimeout(r, 50));
      const over = await get(a);
      expect(over.statusCode).toBe(429);
      expect(over.headers["retry-after"]).toBe("1");
      const third = get(b); // the 3rd in flight overall
      await new Promise((r) => setTimeout(r, 50));
      expect((await get(c)).statusCode).toBe(429); // total cap
      expect((await s.app.inject({ method: "GET", url: "/internal/edge/instance/" + c.auth.user.id, headers: { authorization: "Edge nope" } })).statusCode).not.toBe(429);
      open();
      expect((await Promise.all([...held, third])).map((r) => r.statusCode)).toEqual([200, 200, 200]);
      expect((await get(a)).statusCode).toBe(200); // released
    } finally { await s.close(); }
  });
});
