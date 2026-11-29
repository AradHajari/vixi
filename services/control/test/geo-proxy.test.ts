// F6: the agent's OSM calls share one rate limit, cache and UA in control (services/geo-proxy.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";
import { redisKey } from "../src/lib/redis";

let t: TestApp;
const calls: Array<{ url: string; at: number; ua: string; method: string; body?: string }> = [];
beforeAll(async () => {
  process.env.GEO_NOMINATIM_INTERVAL_MS = "300"; process.env.GEO_USER_DAILY_CAP = "6"; // read per request (services/geo-proxy.ts)
  t = await makeApp({
    fetch: async (url, init) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      calls.push({ url, at: Date.now(), ua: h["User-Agent"] ?? "", method: init.method ?? "GET", body: init.body as string | undefined });
      return new Response(JSON.stringify(url.includes("nowhere") ? [] : [{ lat: "43.65", lon: "-79.38", display_name: url }]), { status: 200 });
    },
  });
  await t.ctx.redis.del(redisKey("geo", "slot", "nominatim"));
});
afterAll(async () => { delete process.env.GEO_NOMINATIM_INTERVAL_MS; delete process.env.GEO_USER_DAILY_CAP; await t?.close(); });

const post = (tok: string, payload: object) => t.app.inject({ method: "POST", url: "/internal/instance/geo/fetch", headers: instHeaders(tok), payload });

describe("geo fetch", () => {
  it("needs the instance token", async () => {
    const r = await t.app.inject({ method: "POST", url: "/internal/instance/geo/fetch", payload: { service: "nominatim", path: "search", query: "q=x" } });
    expect(r.statusCode).toBe(401);
  });

  it("spaces Nominatim calls across instances, caches, sends one UA, and refuses unknown hosts and paths", async () => {
    const a = await signup(t); const b = await signup(t);
    const ta = instanceToken(t, a.auth.user.id); const tb = instanceToken(t, b.auth.user.id);
    const tag = Math.random().toString(36).slice(2);
    const before = calls.length;
    const res = await Promise.all([
      post(ta, { service: "nominatim", path: "search", query: `q=toronto-${tag}&format=jsonv2` }),
      post(tb, { service: "nominatim", path: "search", query: `q=ottawa-${tag}&format=jsonv2` }),
      post(ta, { service: "nominatim", path: "reverse", query: `lat=1&lon=2&x=${tag}` }),
    ]);
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const mine = calls.slice(before).sort((x, y) => x.at - y.at);
    expect(mine).toHaveLength(3);
    for (let i = 1; i < mine.length; i++) expect(mine[i]!.at - mine[i - 1]!.at).toBeGreaterThanOrEqual(280);
    expect(mine.every((c) => c.ua.startsWith("VixiAI/1.0") && c.url.startsWith("https://nominatim.openstreetmap.org/"))).toBe(true);

    const again = await post(tb, { service: "nominatim", path: "search", query: `q=toronto-${tag}&format=jsonv2` });
    expect(again.json()).toMatchObject({ cached: true });
    expect(calls.length).toBe(before + 3);

    expect((await post(ta, { service: "evil", path: "x" })).statusCode).toBe(400);
    expect((await post(ta, { service: "nominatim", path: "../admin" })).statusCode).toBe(400);
    expect((await post(ta, { service: "osrm-driving", path: "1,2;3,4", query: `steps=true&t=${tag}` })).statusCode).toBe(200);
    expect((await post(ta, { service: "osrm-driving", path: "http://x" })).statusCode).toBe(400);
    const ov = await post(ta, { service: "overpass", data: `data=[out:json];node(${tag.length});out;/*${tag}*/` });
    expect(ov.statusCode).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "https://overpass-api.de/api/interpreter" });
  });

  it("caps one user per day", async () => {
    const u = await signup(t); const tok = instanceToken(t, u.auth.user.id);
    const codes: number[] = [];
    const r = Math.floor(Math.random() * 1e6); // a fresh route each run: cache hits do not count against the cap
    for (let i = 0; i < 7; i++) codes.push((await post(tok, { service: "osrm-walking", path: `${i},1;2,3.${r}` })).statusCode);
    expect(codes.slice(0, 6).every((c) => c === 200)).toBe(true);
    expect(codes[6]).toBe(429);
  });
});
