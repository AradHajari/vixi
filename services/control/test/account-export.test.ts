// "Download your data" (BUG-ACC-9): one zip with account, activity, payments, files and the instance's chats/memory; no secrets.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blobs } from "../src/db/schema";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { exportsIdle, FILES_CAP_BYTES } from "../src/services/account-export";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
let instanceStatus = 200;
beforeAll(async () => {
  t = await makeApp({
    fetch: (url) => {
      if (url === "https://edge.test/u/hermes-cloud/account/export") {
        if (instanceStatus !== 200) return new Response("{}", { status: instanceStatus });
        const zip = zipSync({ "chats/2026-10-29-qa-chat-s1.md": strToU8("# QA chat\n"), "chats/2026-10-29-qa-chat-s1.json": strToU8("{}"), "memory/memory.md": strToU8("# memory\n") });
        return new Response(zip, { status: 200, headers: { "content-type": "application/zip" } });
      }
      throw new Error(`unexpected fetch ${url}`);
    },
  });
});
afterAll(async () => { await t?.close(); });

const api = (method: "GET" | "POST", url: string, headers: Record<string, string>) => t.app.inject({ method, url, headers, ...(method === "POST" ? { payload: {} } : {}) });

describe("account export", () => {
  it("prepares in the background, is idempotent while preparing, and downloads a complete zip without secrets", async () => {
    const u = await signup(t);
    expect((await api("GET", "/v1/account/export", u.headers)).json()).toBeNull();
    const a = await api("POST", "/v1/account/export", u.headers);
    expect(a.statusCode, a.body).toBe(202);
    expect(a.json()).toMatchObject({ state: "preparing" });
    const b = await api("POST", "/v1/account/export", u.headers);
    expect(b.json().id).toBe(a.json().id);
    await exportsIdle();
    const rec = (await api("GET", "/v1/account/export", u.headers)).json();
    expect(rec).toMatchObject({ id: a.json().id, state: "ready" });
    expect(rec.size).toBeGreaterThan(100);
    expect(t.email.notices.some((n) => n.to === u.email && n.kind === "account_export" && n.url?.endsWith("/app/settings#data"))).toBe(true);

    const dl = await api("GET", `/v1/account/export/${rec.id}/download`, u.headers);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toBe("application/zip");
    expect(String(dl.headers["content-disposition"])).toMatch(/attachment; filename="vixi-ai-data-\d{4}-\d{2}-\d{2}\.zip"/);
    expect(dl.headers["cache-control"]).toBe("private, no-store");
    const files = unzipSync(new Uint8Array(dl.rawPayload));
    for (const name of ["README.txt", "account.json", "activity.json", "payments.json", "files/index.json", "vixi/chats/2026-10-29-qa-chat-s1.md", "vixi/memory/memory.md"]) {
      expect(Object.keys(files)).toContain(name);
    }
    const account = JSON.parse(strFromU8(files["account.json"]!));
    expect(account.user).toMatchObject({ email: u.email, hasPassword: true });
    for (const name of ["account.json", "activity.json", "payments.json"]) {
      expect(strFromU8(files[name]!)).not.toMatch(/accessToken|refresh_?token|refreshToken|secret|publicKey|passwordHash/i);
    }
    // Someone else can't download it.
    const other = await signup(t);
    expect((await api("GET", `/v1/account/export/${rec.id}/download`, other.headers)).statusCode).toBe(404);
  });

  it("finishes without the instance part when it can't be reached, and says so", async () => {
    instanceStatus = 401;
    try {
      const u = await signup(t);
      await api("POST", "/v1/account/export", u.headers);
      await exportsIdle();
      const rec = (await api("GET", "/v1/account/export", u.headers)).json();
      expect(rec.state).toBe("ready");
      const files = unzipSync(new Uint8Array((await api("GET", `/v1/account/export/${rec.id}/download`, u.headers)).rawPayload));
      expect(strFromU8(files["vixi/NOT_INCLUDED.txt"]!)).toMatch(/couldn't be reached/);
    } finally { instanceStatus = 200; }
  });

  it("allows 3 new requests an hour", async () => {
    const u = await signup(t);
    for (let i = 0; i < 3; i++) { expect((await api("POST", "/v1/account/export", u.headers)).statusCode).toBe(202); await exportsIdle(); }
    expect((await api("POST", "/v1/account/export", u.headers)).statusCode).toBe(429);
  });

  it("settles a 'preparing' export whose build died (control restarted) as failed, so a new one can start", async () => {
    const u = await signup(t);
    // What a crash leaves behind: the record, but no build refreshing its heartbeat.
    const dead = { id: "00000000-0000-4000-8000-000000000001", state: "preparing", createdAt: new Date(t.clock.now()).toISOString() };
    await t.ctx.redis.set(`${CHANNEL_PREFIX}:export:${u.auth.user.id}`, JSON.stringify(dead), "PX", 60_000);
    expect((await api("GET", "/v1/account/export", u.headers)).json()).toMatchObject({ id: dead.id, state: "failed" });
    const again = await api("POST", "/v1/account/export", u.headers);
    expect(again.statusCode).toBe(202);
    expect(again.json().id).not.toBe(dead.id);
    await exportsIdle();
    expect((await api("GET", "/v1/account/export", u.headers)).json()).toMatchObject({ id: again.json().id, state: "ready" });
  });

  it("includes uploads only up to the size cap and lists the rest", async () => {
    const u = await signup(t);
    const big = Math.floor(FILES_CAP_BYTES * 0.6);
    for (const name of ["a", "b"]) {
      const key = `u/${u.auth.user.id}/${name}.bin`;
      await t.ctx.blobs.driver.put(key, Buffer.alloc(big, 1), "application/octet-stream");
      await t.ctx.db.insert(blobs).values({ key, ownerId: u.auth.user.id, mime: "application/octet-stream", bytes: big, sha256: name });
    }
    await api("POST", "/v1/account/export", u.headers);
    await exportsIdle();
    const rec = (await api("GET", "/v1/account/export", u.headers)).json();
    expect(rec.state).toBe("ready");
    const files = unzipSync(new Uint8Array((await api("GET", `/v1/account/export/${rec.id}/download`, u.headers)).rawPayload));
    const index = JSON.parse(strFromU8(files["files/index.json"]!)) as Array<{ included: boolean }>;
    expect(index.map((f) => f.included).sort()).toEqual([false, true]);
    expect(Object.keys(files).filter((n) => n.endsWith(".bin"))).toHaveLength(1);
    expect(strFromU8(files["README.txt"]!)).toMatch(/files\/index\.json lists the rest/);
  });
});
