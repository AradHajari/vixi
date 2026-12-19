import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { DELETE as revoke } from "@/app/api/shares/[id]/route";
import { GET as list, POST as create } from "@/app/api/shares/route";
import { GET as raw } from "@/app/s/[token]/raw/route";
import { getDb } from "@/db";
import { instance, shareLink } from "@/db/schema/app";
import { onUserDeleted } from "@/lib/account-deletion";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { DirectoryShareStore, setShareStoreForTests } from "@/lib/share-store";
import { resolveShare, type ShareDto } from "@/lib/shares";
import { BASE, installFakes, resetDb, signUpVerified, type Browser, type Harness } from "./helpers";

let h: Harness;
let dir: string;

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  dir = await mkdtemp(path.join(tmpdir(), "vixi-shares-it-"));
  setShareStoreForTests(new DirectoryShareStore(dir));
});
afterEach(async () => {
  setShareStoreForTests(undefined);
  await rm(dir, { recursive: true, force: true });
});

const CHAT = {
  v: 1,
  title: "Packing list",
  model: "Vixi",
  messages: [
    { role: "user", text: "What should I pack?" },
    { role: "assistant", text: "**Layers** and a rain jacket.", tools: ["web_search"] },
  ],
};

function call(auth: string, method: string, p: string, json?: unknown): Request {
  return new Request(`${BASE}${p}`, {
    method,
    headers: { authorization: auth, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
}

const tokenOf = (url: string) => url.split("/s/")[1] ?? "";
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

async function withInstanceToken(browser: Browser, userId: string): Promise<string> {
  await getAgent(browser.request("/api/me/agent"));
  const token = randomToken("vxi_");
  await getDb().update(instance).set({ instanceTokenHash: sha256Hex(token) }).where(eq(instance.userId, userId));
  return token;
}

describe("share links", () => {
  it("an agent uploads a chat snapshot; anyone with the link reads it; the owner lists and revokes it", async () => {
    const { browser, userId } = await signUpVerified(h, "share@example.com");
    const token = await withInstanceToken(browser, userId);

    const res = await create(call(`Bearer ${token}`, "POST", "/api/shares", { kind: "chat", sessionId: "s-1", expiresInDays: 7, chat: CHAT }));
    expect(res.status).toBe(201);
    const share = (await res.json()) as ShareDto;
    expect(share).toMatchObject({ kind: "chat", title: "Packing list", source: "cloud", state: "active", sessionId: "s-1", opens: 0 });
    expect(share.url).toMatch(/^https:\/\/app\.vixi\.test\/s\/[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(share.expiresAt ?? "") - Date.parse(share.createdAt)).toBe(7 * 86_400_000);

    const live = await resolveShare(tokenOf(share.url), { count: true });
    expect(live.status).toBe("ok");
    expect(JSON.parse(Buffer.from((live as { body: Uint8Array }).body).toString())).toEqual(CHAT);

    // The owner's session sees the same link (with the open counted); the URL is recomputed, not stored.
    const mine = (await (await list(browser.request("/api/shares"))).json()) as { shares: ShareDto[] };
    expect(mine.shares).toEqual([expect.objectContaining({ id: share.id, url: share.url, opens: 1 })]);
    const [row] = await getDb().select().from(shareLink).where(eq(shareLink.id, share.id));
    expect(JSON.stringify(row)).not.toContain(tokenOf(share.url));

    expect((await revoke(call(`Bearer ${token}`, "DELETE", `/api/shares/${share.id}`), params({ id: share.id }))).status).toBe(204);
    expect((await revoke(call(`Bearer ${token}`, "DELETE", `/api/shares/${share.id}`), params({ id: share.id }))).status).toBe(204);
    expect((await resolveShare(tokenOf(share.url))).status).toBe("revoked");
    expect(await readdir(path.join(dir, "shares", userId.toLowerCase()))).toEqual([]);
    const after = (await (await list(browser.request("/api/shares"))).json()) as { shares: ShareDto[] };
    expect(after.shares[0]).toMatchObject({ state: "revoked" });
  });

  it("serves a shared file inline only for safe types, never as HTML", async () => {
    const { browser } = await signUpVerified(h, "file@example.com");
    const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
    const html = Buffer.from("<script>alert(1)</script>").toString("base64");
    const mk = async (name: string, mime: string, data: string) =>
      (await (await create(browser.request("/api/shares", { method: "POST", json: { kind: "file", file: { name, mime, data } } }))).json()) as ShareDto;

    const image = await mk("pic.png", "image/png", png);
    expect(image).toMatchObject({ kind: "file", mime: "image/png", size: 8, source: "web", expiresAt: null });
    const img = await raw(new Request(image.url + "/raw"), params({ token: tokenOf(image.url) }));
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(img.headers.get("content-disposition")).toMatch(/^inline;/);

    const page = await mk("evil.html", "text/html", html);
    const res = await raw(new Request(page.url + "/raw"), params({ token: tokenOf(page.url) }));
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="evil.html"/);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("keeps links private to their owner and refuses bad input", async () => {
    const a = await signUpVerified(h, "a@example.com");
    const b = await signUpVerified(h, "b@example.com");
    const share = (await (await create(a.browser.request("/api/shares", { method: "POST", json: { kind: "chat", chat: CHAT } }))).json()) as ShareDto;

    expect((await revoke(b.browser.request(`/api/shares/${share.id}`, { method: "DELETE" }), params({ id: share.id }))).status).toBe(404);
    expect(((await (await list(b.browser.request("/api/shares"))).json()) as { shares: unknown[] }).shares).toEqual([]);
    expect((await create(new Request(`${BASE}/api/shares`, { method: "POST", body: "{}" }))).status).toBe(401);
    const bad = await create(a.browser.request("/api/shares", { method: "POST", json: { kind: "chat", chat: { ...CHAT, messages: [{ role: "tool", text: "x" }] } } }));
    expect(bad.status).toBe(400);
    expect((await resolveShare("not-a-token")).status).toBe("not_found");
  });

  it("expired links stop working", async () => {
    const { browser, userId } = await signUpVerified(h, "exp@example.com");
    const share = (await (await create(browser.request("/api/shares", { method: "POST", json: { kind: "chat", expiresInDays: 1, chat: CHAT } }))).json()) as ShareDto;
    await getDb().update(shareLink).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLink.userId, userId));
    expect((await resolveShare(tokenOf(share.url))).status).toBe("expired");
  });

  it("answers 503 when no storage is configured", async () => {
    setShareStoreForTests(null);
    const { browser } = await signUpVerified(h, "nostore@example.com");
    const res = await create(browser.request("/api/shares", { method: "POST", json: { kind: "chat", chat: CHAT } }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "shares_unavailable" });
  });

  it("account deletion removes the stored copies", async () => {
    const { browser, userId } = await signUpVerified(h, "gone@example.com");
    await create(browser.request("/api/shares", { method: "POST", json: { kind: "chat", chat: CHAT } }));
    expect(await readdir(path.join(dir, "shares", userId.toLowerCase()))).toHaveLength(1);
    await onUserDeleted(userId);
    expect(await readdir(path.join(dir, "shares", userId.toLowerCase()))).toEqual([]);
  });
});
