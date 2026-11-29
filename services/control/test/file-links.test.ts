// Public file links (docs/FILES.md §6): instance create/list/revoke, edge resolve, the public metadata route, the reaper.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, fileLinks } from "../src/db/schema";
import { sha256 } from "../src/lib/crypto";
import { purgeFileLinks, tokenFor } from "../src/services/file-links";
import { edgeHeaders, instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const FID = "f_abcdefghijklmnopqrst";
const FID2 = "f_bbbbbbbbbbbbbbbbbbbb";
const file = (fileId = FID, extra: Record<string, unknown> = {}) => ({ fileId, name: "report.pdf", size: 2048, mime: "application/pdf", kind: "pdf", hasThumb: true, ...extra });
const tokenOf = (url: string) => /\/s\/([A-Za-z0-9_-]{43})$/.exec(url)![1]!;

let owners = 0;
async function owner() {
  const s = await signup(t);
  const h = instHeaders(instanceToken(t, s.auth.user.id));
  // Its own client address: create is limited to 30 a minute per address, and one test file makes more than that.
  const remoteAddress = `10.1.${Math.floor(++owners / 250)}.${owners % 250}`;
  const create = (body: unknown) => t.app.inject({ method: "POST", url: "/internal/instance/file-links", headers: h, payload: body as object, remoteAddress });
  const list = (q = "") => t.app.inject({ method: "GET", url: `/internal/instance/file-links${q}`, headers: h });
  const revoke = (id: string, by = "user") => t.app.inject({ method: "DELETE", url: `/internal/instance/file-links/${id}?by=${by}`, headers: h });
  return { s, h, create, list, revoke };
}
const resolve = (token: string, count = false) => t.app.inject({ method: "POST", url: "/internal/edge/file-link", headers: edgeHeaders, payload: { token, count } });
const pub = (token: string) => t.app.inject({ method: "GET", url: `/v1/public/file-links/${token}` });

describe("file links", () => {
  it("creates a 7-day link whose token is recomputed (only its hash is stored) and resolves it", async () => {
    const o = await owner();
    const r = await o.create(file());
    expect(r.statusCode, r.body).toBe(200);
    const link = r.json();
    expect(link.url).toMatch(/^https:\/\/www\.test\/s\/[A-Za-z0-9_-]{43}$/);
    expect(link).toMatchObject({ fileId: FID, opens: 0, createdBy: "user", name: "report.pdf", kind: "pdf", revokedAt: null });
    expect(Date.parse(link.expiresAt) - t.clock.now()).toBe(7 * 86_400_000);
    const token = tokenOf(link.url);
    expect(tokenFor(t.ctx, link.id)).toBe(token);
    const [row] = await t.ctx.db.select().from(fileLinks).where(eq(fileLinks.id, link.id));
    expect(row!.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    const audits = await t.ctx.db.select().from(audit).where(eq(audit.target, link.id));
    expect(audits.map((a) => a.action)).toEqual(["file_link.create"]);
    expect(JSON.stringify(audits)).not.toContain(token);

    const e = await resolve(token);
    expect(e.statusCode, e.body).toBe(200);
    expect(e.json()).toEqual({ linkId: link.id, userId: o.s.auth.user.id, fileId: FID, mime: "application/pdf", name: "report.pdf", pageUrl: link.url });
    // Listing shows the same URL again later.
    expect((await o.list()).json().links.map((l: { url: string }) => l.url)).toEqual([link.url]);
    expect((await o.list(`?fileId=${FID2}`)).json().links).toEqual([]);
  });

  it("accepts 1, 7 and 30 days only and validates the body", async () => {
    const o = await owner();
    for (const d of [1, 7, 30]) {
      const r = await o.create(file(FID, { expiresInDays: d }));
      expect(Date.parse(r.json().expiresAt) - t.clock.now()).toBe(d * 86_400_000);
    }
    expect((await o.create(file(FID, { expiresInDays: 2 }))).statusCode).toBe(400);
    expect((await o.create(file("../etc/passwd"))).statusCode).toBe(400);
    expect((await o.create({ ...file(), name: "x".repeat(256) })).statusCode).toBe(400);
    expect((await o.create(file(FID, { size: -1 }))).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/file-links", headers: o.s.headers, payload: file() })).statusCode).toBe(401);
  });

  it("caps active links at 10 per file", async () => {
    const o = await owner();
    for (let i = 0; i < 10; i++) expect((await o.create(file(FID2))).statusCode).toBe(200);
    const r = await o.create(file(FID2));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatchObject({ code: "too_many_links", message: "This file already has 10 active links. Stop sharing one first." });
    // Stopping one frees a slot.
    await o.revoke((await o.list(`?fileId=${FID2}`)).json().links[0].id);
    expect((await o.create(file(FID2))).statusCode).toBe(200);
  });

  it("caps active links at 200 per account", async () => {
    const o = await owner();
    const rows = Array.from({ length: 200 }, (_, i) => ({
      userId: o.s.auth.user.id, fileId: "f_cccccccccccccccccccc", tokenHash: `h${i}-${o.s.auth.user.id}`,
      name: "x", size: 1, mime: "text/plain", kind: "text", createdBy: "user" as const, expiresAt: new Date(t.clock.now() + 86_400_000),
    }));
    await t.ctx.db.insert(fileLinks).values(rows);
    const r = await o.create(file());
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("too_many_links");
  });

  it("revoke is instant and idempotent; another account's instance can neither list nor revoke", async () => {
    const o = await owner();
    const other = await owner();
    const link = (await o.create(file())).json();
    expect((await other.revoke(link.id)).statusCode).toBe(404);
    expect((await other.list()).json().links).toEqual([]);
    expect((await o.revoke(link.id, "agent")).json()).toEqual({ ok: true });
    expect((await o.revoke(link.id)).json()).toEqual({ ok: true });
    const [row] = await t.ctx.db.select().from(fileLinks).where(eq(fileLinks.id, link.id));
    expect(row!.revokeReason).toBe("agent");
    const e = await resolve(tokenOf(link.url), true);
    expect(e.statusCode).toBe(410);
    expect(e.json().error).toMatchObject({ code: "revoked", details: { pageUrl: link.url } });
    expect((await o.list()).json().links).toEqual([]);
    expect((await o.list("?all=1")).json().links[0].revokedAt).toBeTruthy();
    expect((await o.revoke("not-a-uuid")).statusCode).toBe(400);
  });

  it("revoke-file stops every link of that file", async () => {
    const o = await owner();
    const a = (await o.create(file())).json();
    await o.create(file());
    const b = (await o.create(file(FID2))).json();
    const r = await t.app.inject({ method: "POST", url: "/internal/instance/file-links/revoke-file", headers: o.h, payload: { fileId: FID } });
    expect(r.json()).toEqual({ revoked: 2 });
    expect((await resolve(tokenOf(a.url))).statusCode).toBe(410);
    expect((await resolve(tokenOf(b.url))).statusCode).toBe(200);
  });

  it("expires (410 expired, stamped once), counts opens only when asked, 404 for unknown and malformed tokens", async () => {
    const o = await owner();
    const link = (await o.create(file(FID, { expiresInDays: 1 }))).json();
    const token = tokenOf(link.url);
    await resolve(token, false);
    await resolve(token, true);
    await resolve(token, true);
    let [row] = await t.ctx.db.select().from(fileLinks).where(eq(fileLinks.id, link.id));
    expect(row!.opens).toBe(2);
    expect(row!.lastOpenedAt).toBeTruthy();
    t.clock.advance(86_400_000 + 1);
    try {
      const e = await resolve(token, true);
      expect(e.statusCode).toBe(410);
      expect(e.json().error.code).toBe("expired");
      [row] = await t.ctx.db.select().from(fileLinks).where(eq(fileLinks.id, link.id));
      expect(row).toMatchObject({ revokeReason: "expired", opens: 2 });
      expect((await resolve(token)).json().error.code).toBe("expired");
      expect((await pub(token)).statusCode).toBe(410);
    } finally { t.clock.advance(-(86_400_000 + 1)); }
    expect((await resolve("A".repeat(43))).statusCode).toBe(404);
    expect((await resolve("short")).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/file-link", payload: { token } })).statusCode).toBe(401);
  });

  it("the public route shows only name/size/kind/expiry and edge URLs, never the owner, and is no-store", async () => {
    const o = await owner();
    const pdf = (await o.create(file())).json();
    const r = await pub(tokenOf(pdf.url));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["x-robots-tag"]).toBe("noindex");
    const tok = tokenOf(pdf.url);
    expect(r.json()).toEqual({
      name: "report.pdf", size: 2048, mime: "application/pdf", kind: "pdf", hasThumb: true, expiresAt: pdf.expiresAt, previewable: true,
      downloadUrl: `https://edge.test/s/${tok}`, previewUrl: `https://edge.test/s/${tok}?inline=1`, thumbUrl: `https://edge.test/s/${tok}/thumb`,
    });
    expect(r.body).not.toContain(o.s.auth.user.id);
    expect(r.body).not.toContain(o.s.email);
    const svg = (await o.create(file(FID2, { name: "x.svg", mime: "image/svg+xml", kind: "image", hasThumb: false }))).json();
    expect((await pub(tokenOf(svg.url))).json()).toMatchObject({ previewable: false, previewUrl: null, thumbUrl: null });
    expect((await pub("B".repeat(43))).statusCode).toBe(404);
  });

  it("the reaper deletes links revoked or expired over 30 days ago", async () => {
    const o = await owner();
    const revoked = (await o.create(file())).json();
    await o.create(file(FID, { expiresInDays: 1 })); // expires on day 1, never revoked
    await o.revoke(revoked.id);
    t.clock.advance(32 * 86_400_000);
    try {
      const recent = (await o.create(file())).json();
      await o.revoke(recent.id); // revoked just now: kept for the history
      await purgeFileLinks(t.ctx);
      const left = await t.ctx.db.select().from(fileLinks).where(eq(fileLinks.userId, o.s.auth.user.id));
      expect(left.map((r) => r.id)).toEqual([recent.id]);
    } finally { t.clock.advance(-32 * 86_400_000); }
  });
});
