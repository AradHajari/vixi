import { describe, expect, it } from "vitest";
import { ControlClient, ControlError, REFRESH_MARGIN_S, Revoked, TokenManager } from "../src/background/control";
import { deviceKeyFromSeed, refreshSigningString, verify } from "../src/background/keys";
import { memoryKV } from "../src/background/store";
import { fakeFetch, jwt } from "./helpers";

const KEY = deviceKeyFromSeed(new Uint8Array(32).fill(7));
const DEVICE = "00000000-0000-4000-8000-000000000001";
const API = "https://api.test";

function setup(nowS: number, accessExpS: number, routes: Parameters<typeof fakeFetch>[0] = {}) {
  let now = nowS * 1000;
  const kv = memoryKV({ tokens: { deviceId: DEVICE, accessToken: jwt(accessExpS), refreshToken: "refresh-1" } });
  const ff = fakeFetch(routes);
  const tm = new TokenManager(kv, () => new ControlClient(API, ff.fetch), async () => KEY, () => now);
  return { tm, kv, ff, setNow: (s: number) => (now = s * 1000) };
}

describe("TokenManager", () => {
  it("schedules the refresh 90 s before expiry (at least 5 s out), like hermes-node", async () => {
    const { tm } = setup(1000, 1000 + 900);
    await tm.load();
    expect(tm.secondsLeft()).toBe(900);
    expect(tm.msUntilRefresh()).toBe((900 - REFRESH_MARGIN_S + 1) * 1000);
    const near = setup(1000, 1000 + 30);
    await near.tm.load();
    expect(near.tm.msUntilRefresh()).toBe(5000);
  });

  it("returns the stored token while it has more than 90 s left", async () => {
    const { tm, ff } = setup(1000, 1000 + 600);
    expect(await tm.accessToken()).toBe(jwt(1600));
    expect(ff.calls).toHaveLength(0);
  });

  it("refreshes with a device signature over refresh:<deviceId>:<ts> and rotates the stored tokens", async () => {
    const { tm, kv, ff } = setup(5000, 5000 + 60, {
      "POST /v1/auth/refresh": () => ({ json: { accessToken: jwt(5000 + 900), refreshToken: "refresh-2", device: { id: DEVICE }, expiresIn: 900 } }),
    });
    const tok = await tm.accessToken();
    expect(tok).toBe(jwt(5900));
    expect(ff.calls).toHaveLength(1);
    const body = ff.calls[0]!.body as { deviceId: string; refreshToken: string; ts: number; sig: string };
    expect(body).toMatchObject({ deviceId: DEVICE, refreshToken: "refresh-1", ts: 5000 });
    expect(verify(KEY.publicKey, refreshSigningString(DEVICE, 5000), body.sig)).toBe(true);
    expect(kv.data.tokens).toEqual({ deviceId: DEVICE, accessToken: jwt(5900), refreshToken: "refresh-2" });
  });

  it("collapses concurrent refreshes into one request", async () => {
    const { tm, ff } = setup(5000, 5000 + 10, {
      "POST /v1/auth/refresh": () => ({ json: { accessToken: jwt(5900), refreshToken: "r2", device: { id: DEVICE } } }),
    });
    await Promise.all([tm.accessToken(), tm.accessToken(), tm.refresh(true)]);
    expect(ff.calls).toHaveLength(1);
  });

  it("treats 401 on refresh as revoked", async () => {
    const { tm } = setup(5000, 5000 + 10, { "POST /v1/auth/refresh": () => ({ status: 401, json: { error: { code: "unauthorized", message: "Device revoked" } } }) });
    await expect(tm.accessToken()).rejects.toBeInstanceOf(Revoked);
  });

  it("a transient 401 (lost refresh race, or any 401 that does not say revoked) is an error, not a revocation", async () => {
    for (const message of ["Refresh token already rotated", "Unauthorized"]) {
      const { tm, kv } = setup(5000, 5000 + 10, { "POST /v1/auth/refresh": () => ({ status: 401, json: { error: { code: "unauthorized", message } } }) });
      const err = await tm.accessToken().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ControlError);
      expect(err).not.toBeInstanceOf(Revoked);
      expect(kv.data.tokens).toMatchObject({ refreshToken: "refresh-1" });
    }
  });

  it("signs again with the server's clock (Date header) when this computer's clock is off", async () => {
    const serverS = 9000;
    const { tm, ff } = setup(5000, 5000 + 10, {
      "POST /v1/auth/refresh": (c) => (c.body as { ts: number }).ts === serverS
        ? { json: { accessToken: jwt(serverS + 900), refreshToken: "refresh-2", device: { id: DEVICE } } }
        : { status: 401, json: { error: { code: "unauthorized", message: "Clock skew too large" } }, headers: { date: new Date(serverS * 1000).toUTCString() } },
    });
    expect(await tm.accessToken()).toBe(jwt(serverS + 900));
    expect(ff.calls).toHaveLength(2);
    const body = ff.calls[1]!.body as { ts: number; sig: string };
    expect(verify(KEY.publicKey, refreshSigningString(DEVICE, serverS), body.sig)).toBe(true);
  });

  it("stores the new tokens before using them, and reports each refresh", async () => {
    const { tm, kv } = setup(5000, 5000 + 10, {
      "POST /v1/auth/refresh": () => ({ json: { accessToken: jwt(5900), refreshToken: "refresh-2", device: { id: DEVICE } } }),
    });
    await tm.load();
    const order: string[] = [];
    const set = kv.set.bind(kv);
    kv.set = async (k, v) => {
      order.push(`stored:${tm.tokens?.refreshToken}`); // still the old one in memory while storage is written
      await set(k, v);
    };
    tm.onRefreshed = (t) => order.push(`refreshed:${t.refreshToken}`);
    await tm.refresh(true);
    expect(order).toEqual(["stored:refresh-1", "refreshed:refresh-2"]);
    expect(tm.tokens?.refreshToken).toBe("refresh-2");
  });

  it("two contexts sharing storage and a lock refresh once: the second adopts the pair the first stored", async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const lock = <T>(fn: () => Promise<T>): Promise<T> => { const r = tail.then(fn, fn); tail = r.catch(() => undefined); return r; };
    const kv = memoryKV({ tokens: { deviceId: DEVICE, accessToken: jwt(5000 + 10), refreshToken: "refresh-1" } });
    let calls = 0;
    const ff = fakeFetch({ "POST /v1/auth/refresh": async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { json: { accessToken: jwt(5900), refreshToken: `refresh-${calls + 1}`, device: { id: DEVICE } } }; } });
    const mk = () => new TokenManager(kv, () => new ControlClient(API, ff.fetch), async () => KEY, () => 5000 * 1000, lock);
    const a = mk();
    const b = mk();
    await a.load();
    await b.load(); // both start from refresh-1
    await Promise.all([a.refresh(), b.refresh()]);
    expect(calls).toBe(1);
    expect(a.tokens?.refreshToken).toBe("refresh-2");
    expect(b.tokens?.refreshToken).toBe("refresh-2");
    expect((kv.data.tokens as { refreshToken: string }).refreshToken).toBe("refresh-2");
  });

  it("a 200 that is not a token pair (captive portal) never overwrites the stored tokens", async () => {
    const { tm, kv } = setup(5000, 5000 + 10, { "POST /v1/auth/refresh": () => ({ json: { hello: "portal" } }) });
    await tm.load();
    await expect(tm.refresh(true)).rejects.toBeInstanceOf(ControlError);
    expect((kv.data.tokens as { refreshToken: string }).refreshToken).toBe("refresh-1");
  });

  it("5xx and 429 are errors to retry, not a revocation; only the definitive answers sign out", async () => {
    for (const [status, message, revoked] of [[503, "unavailable", false], [429, "slow down", false], [500, "boom", false], [401, "Clock skew too large", false], [401, "Device revoked", true], [401, "Invalid refresh token", true], [401, "Session expired; sign in again", true], [401, "Refresh token reuse detected; device signed out", true]] as const) {
      const { tm } = setup(5000, 5000 + 10, { "POST /v1/auth/refresh": () => ({ status, json: { error: { code: "x", message } } }) });
      await tm.load();
      const err = await tm.refresh(true).catch((e: unknown) => e);
      expect(err instanceof Revoked, `${status} ${message}`).toBe(revoked);
    }
  });

  it("is not paired without tokens", async () => {
    const tm = new TokenManager(memoryKV(), () => new ControlClient(API), async () => KEY);
    await expect(tm.accessToken()).rejects.toBeInstanceOf(Revoked);
  });
});

describe("ControlClient", () => {
  it("pairs with name/os/publicKey", async () => {
    const ff = fakeFetch({ "POST /v1/nodes/pair/start": () => ({ json: { code: "ABCD-2345", pairingId: "p1", expiresIn: 600 } }) });
    const r = await new ControlClient(API, ff.fetch).pairStart("Chrome on Mac", "chrome", KEY.publicKey);
    expect(r.code).toBe("ABCD-2345");
    expect(ff.calls[0]!.body).toEqual({ name: "Chrome on Mac", os: "chrome", publicKey: KEY.publicKey });
  });

  it("revokes with DELETE /v1/devices/<id> and falls back to logout", async () => {
    const ok = fakeFetch({ "DELETE /v1/devices/*": () => ({ status: 204 }) });
    await new ControlClient(API, ok.fetch).revoke(DEVICE, "tok");
    expect(ok.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([`DELETE /v1/devices/${DEVICE}`]);
    expect(ok.calls[0]!.headers.authorization).toBe("Bearer tok");

    const fallback = fakeFetch({ "DELETE /v1/devices/*": () => ({ status: 403, json: { error: { code: "forbidden", message: "no" } } }), "POST /v1/auth/logout": () => ({ status: 204 }) });
    await new ControlClient(API, fallback.fetch).revoke(DEVICE, "tok");
    expect(fallback.calls.map((c) => c.method)).toEqual(["DELETE", "POST"]);
  });
});
