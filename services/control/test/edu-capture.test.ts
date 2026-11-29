// L1.2 blobs + L1.6 capture sessions (phone as camera).
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { captureItems, submissions } from "../src/db/schema";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userChannel } from "../src/lib/events";
import { listen, signup } from "./helpers";
import { call, type EduTestApp, fresh, jpegWithExif, makeEduApp, png, upload, type User } from "./edu-helpers";

let t: EduTestApp;
let alice: User, bob: User;
beforeAll(async () => {
  t = await makeEduApp({ env: { EDU_CLASSES_ENABLED: "1" } });
  alice = await signup(t);
  bob = await signup(t);
});
afterAll(async () => { await t?.close(); });

describe("blobs", () => {
  it("normalizes uploads: EXIF rotation applied, metadata stripped, size capped", async () => {
    const up = await upload(t, "/v1/blobs", alice.headers, await jpegWithExif(400, 200, 6));
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ mime: "image/jpeg", w: 200, h: 400 });
    expect(up.body.key).toMatch(/^edu\/[0-9a-f-]{36}\.jpg$/);
    const obj = await t.ctx.blobs.get(up.body.key);
    const meta = await sharp(obj!.body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(obj!.body.includes(Buffer.from("secret-gps"))).toBe(false);
    const big = await sharp({ create: { width: 4000, height: 1000, channels: 3, background: "#fff" } }).png().toBuffer();
    const b = await upload(t, "/v1/blobs", alice.headers, big, "image/png");
    expect(b.body).toMatchObject({ mime: "image/png", w: 3000, h: 750 });
  });

  it("sniffs content (not the header) and refuses other types; undecodable HEIC is refused", async () => {
    expect((await upload(t, "/v1/blobs", alice.headers, Buffer.from("<svg onload=alert(1)>"), "image/png")).status).toBe(400);
    expect((await upload(t, "/v1/blobs", alice.headers, Buffer.from("MZ\x90\x00 not an image"), "application/octet-stream")).status).toBe(400);
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(64, 1)]);
    expect((await upload(t, "/v1/blobs", alice.headers, heic, "image/heic")).status).toBe(400);
    expect((await upload(t, "/v1/blobs", {}, await png())).status).toBe(401);
  });

  it("converts HEIC (sips, orientation 6 as irot) to JPEG: rotated, no EXIF, browser-viewable", async () => {
    const heic = readFileSync(new URL("./fixtures/rotated-6.heic", import.meta.url)); // 480×240, left half red, right half blue
    expect(heic.includes(Buffer.from("Exif"))).toBe(true);
    const up = await upload(t, "/v1/blobs", alice.headers, heic, "image/heic");
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ mime: "image/jpeg", w: 240, h: 480 });
    expect(up.body.key).toMatch(/\.jpg$/);
    const obj = await t.ctx.blobs.get(up.body.key);
    const meta = await sharp(obj!.body).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 240, height: 480 });
    expect(meta.exif).toBeUndefined();
    const { data } = await sharp(obj!.body).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => [...data.subarray((y * 240 + x) * 3, (y * 240 + x) * 3 + 3)];
    expect(px(120, 20)[0]).toBeGreaterThan(180); // red on top (rotated 90° clockwise)
    expect(px(120, 460)[2]).toBeGreaterThan(180); // blue at the bottom
  });

  it("caps decoded HEIC at 3000 px and refuses > 40 MP before decoding pixels", async () => {
    const { decodeHeic, MAX_HEIC_PIXELS } = await import("../src/services/edu/heic");
    expect(MAX_HEIC_PIXELS).toBe(40_000_000);
    // Patch the fixture's ispe (image spatial extents) to 9000×6000 = 54 MP: refused from the header alone.
    const heic = Buffer.from(readFileSync(new URL("./fixtures/rotated-6.heic", import.meta.url)));
    const at = heic.indexOf("ispe");
    expect(at).toBeGreaterThan(0);
    heic.writeUInt32BE(9000, at + 8); heic.writeUInt32BE(6000, at + 12);
    await expect(decodeHeic(heic)).rejects.toThrow(/too large/);
    const r = await upload(t, "/v1/blobs", alice.headers, heic, "image/heic");
    expect(r.status).toBe(400);
    const wide = await upload(t, "/v1/blobs", alice.headers, readFileSync(new URL("./fixtures/wide-3200.heic", import.meta.url)), "image/heic");
    expect(wide.body).toMatchObject({ mime: "image/jpeg", w: 3000, h: 375 });
  });

  it("reads: owner by bearer, anyone with a fresh signed URL; others 404, expired/tampered 403", async () => {
    const up = await upload(t, "/v1/blobs", alice.headers, await png());
    const key = up.body.key as string;
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${key}`, headers: alice.headers })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${key}`, headers: bob.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${key}` })).statusCode).toBe(401);
    const signed = new URL(up.body.url);
    const ok = await t.app.inject({ method: "GET", url: signed.pathname + signed.search });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toBe("image/png");
    expect(ok.headers["content-security-policy"]).toContain("sandbox");
    const tampered = signed.pathname + signed.search.replace(/sig=[^&]+/, "sig=AAAA");
    expect((await t.app.inject({ method: "GET", url: tampered })).statusCode).toBe(403);
    const other = (await upload(t, "/v1/blobs", alice.headers, await png(10, 10))).body.key;
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${other}${signed.search}` })).statusCode).toBe(403);
    t.clock.advance(901_000); // BLOB_SIGNED_TTL_SEC default 900
    expect((await t.app.inject({ method: "GET", url: signed.pathname + signed.search })).statusCode).toBe(403);
    alice = { ...alice, ...(await fresh(t, alice)) };
    bob = { ...bob, ...(await fresh(t, bob)) };
    expect(t.ctx.blobs.signedUrl(key, 60)).toMatch(new RegExp(`exp=${Math.floor(t.clock.now() / 1000) + 60}&`));
  });

  it("owner can delete; deleted blobs 404", async () => {
    const up = await upload(t, "/v1/blobs", alice.headers, await png());
    expect((await call(t, "DELETE", `/v1/blobs/${up.body.key}`, bob)).status).toBe(404);
    expect((await call(t, "DELETE", `/v1/blobs/${up.body.key}`, alice)).status).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${up.body.key}`, headers: alice.headers })).statusCode).toBe(404);
  });
});

describe("capture sessions", () => {
  it("laptop creates a session; phone uploads, deletes and finishes; events reach the owner", async () => {
    const set = await call(t, "POST", "/v1/edu/sets", alice, { title: "Chem notes" });
    expect((await call(t, "POST", "/v1/capture", bob, { target: { kind: "study_set", id: set.body.id } })).status).toBe(404);
    const c = await call(t, "POST", "/v1/capture", alice, { target: { kind: "study_set", id: set.body.id } });
    expect(c.status).toBe(201);
    expect(c.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.body.url).toBe(`https://www.test/c/${c.body.token}`);
    const stored = await t.ctx.db.execute<{ token_hash: string }>(sql`select token_hash from capture_sessions where id = ${c.body.id}`);
    expect(stored[0]!.token_hash).not.toBe(c.body.token);
    expect(stored[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const tok = c.body.token as string;
    const info = await call(t, "GET", `/v1/capture/t/${tok}`);
    expect(info.body).toMatchObject({ targetLabel: "Chem notes", count: 0, max: 30 });
    const sub = await listen([userChannel(alice.auth.user.id)]);
    const i1 = await upload(t, `/v1/capture/t/${tok}/items`, {}, await jpegWithExif(), "image/jpeg");
    expect(i1.status).toBe(201);
    const i2 = await upload(t, `/v1/capture/t/${tok}/items`, {}, await png(), "image/png");
    expect(i2.body.count).toBe(2);
    expect((await upload(t, `/v1/capture/t/${tok}/items`, {}, Buffer.from("%PDF-1.4 x"), "application/pdf")).status).toBe(400);
    const ev = await sub.waitFor((m) => m.message.includes('"capture"') && m.message.includes('"item"'));
    const body = JSON.parse(ev.message);
    expect(body).toMatchObject({ ch: "events", kind: "capture", body: { sessionId: c.body.id, type: "item" } });
    expect(body.body.item.url).toContain("/v1/blobs/edu/");
    expect((await call(t, "DELETE", `/v1/capture/t/${tok}/items/${i2.body.itemId}`)).status).toBe(204);
    await sub.waitFor((m) => m.message.includes('"deleted"'));
    const s = await call(t, "GET", `/v1/capture/${c.body.id}`, alice);
    expect(s.body).toMatchObject({ status: "open", max: 30 });
    expect(s.body.items).toHaveLength(1);
    expect(s.body.items[0]).toMatchObject({ w: 200, h: 400 });
    expect((await call(t, "GET", `/v1/capture/${c.body.id}`, bob)).status).toBe(404);
    expect((await call(t, "POST", `/v1/capture/t/${tok}/done`)).body.count).toBe(1);
    await sub.waitFor((m) => m.message.includes('"done"'));
    sub.close();
    expect((await upload(t, `/v1/capture/t/${tok}/items`, {}, await png())).status).toBe(410);
    // laptop consumes the photos (works after the phone is done)
    const cons = await call(t, "POST", `/v1/capture/${c.body.id}/consume`, alice, { itemIds: [s.body.items[0].id] });
    expect(cons.body.items[0].blob).toBe(s.body.items[0].blob);
    expect((await call(t, "POST", `/v1/capture/${c.body.id}/consume`, bob, { itemIds: [s.body.items[0].id] })).status).toBe(404);
    const img = await t.app.inject({ method: "GET", url: `/v1/blobs/${s.body.items[0].blob}`, headers: alice.headers });
    expect(img.statusCode).toBe(200);
  });

  it("tokens expire after 10 minutes of inactivity; activity extends; unknown tokens 404", async () => {
    const c = await call(t, "POST", "/v1/capture", alice, { target: { kind: "chat" } });
    const tok = c.body.token as string;
    expect((await call(t, "GET", `/v1/capture/t/${tok}`)).body.targetLabel).toBe("Chat");
    t.clock.advance(500_000);
    const up = await upload(t, `/v1/capture/t/${tok}/items`, {}, await png());
    expect(Date.parse(up.body.expiresAt)).toBe(t.clock.now() + 600_000);
    t.clock.advance(500_000); // 1000 s after creation, 500 s after the upload
    expect((await call(t, "GET", `/v1/capture/t/${tok}`)).status).toBe(200);
    t.clock.advance(101_000);
    const gone = await call(t, "GET", `/v1/capture/t/${tok}`);
    expect(gone.status).toBe(410);
    expect(gone.body.error.code).toBe("expired");
    alice = { ...alice, ...(await fresh(t, alice)) };
    expect((await call(t, "GET", `/v1/capture/${c.body.id}`, alice)).body.status).toBe("expired");
    expect((await call(t, "GET", `/v1/capture/t/${"x".repeat(43)}`)).status).toBe(404);
    expect((await call(t, "GET", "/v1/capture/t/short")).status).toBe(404);
  });

  it("enforces the item cap, the 20 MB limit, closing from the laptop, and target checks", async () => {
    const c = await call(t, "POST", "/v1/capture", alice, { target: { kind: "chat" } });
    await t.ctx.db.execute(sql`update capture_sessions set max_items = 2 where id = ${c.body.id}`);
    const tok = c.body.token as string;
    await upload(t, `/v1/capture/t/${tok}/items`, {}, await png());
    await upload(t, `/v1/capture/t/${tok}/items`, {}, await png());
    expect((await upload(t, `/v1/capture/t/${tok}/items`, {}, await png())).status).toBe(409);
    const huge = Buffer.concat([await png(), Buffer.alloc(21 * 1024 * 1024)]);
    expect((await upload(t, `/v1/capture/t/${tok}/items`, {}, huge, "image/png")).status).toBe(413);
    expect((await call(t, "DELETE", `/v1/capture/${c.body.id}`, alice)).status).toBe(204);
    expect((await call(t, "GET", `/v1/capture/t/${tok}`)).status).toBe(410);
    expect((await call(t, "POST", "/v1/capture", alice, { target: { kind: "bulk", id: c.body.id } })).status).toBe(404);
    expect((await call(t, "POST", "/v1/capture", alice, { target: { kind: "nope" } })).status).toBe(400);
    expect((await call(t, "POST", "/v1/capture", undefined, { target: { kind: "chat" } })).status).toBe(401);
  });

  it("rate-limits phone routes per token and IP (60/min)", async () => {
    const c = await call(t, "POST", "/v1/capture", alice, { target: { kind: "chat" } });
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await call(t, "GET", `/v1/capture/t/${c.body.token}`)).status;
    expect(last).toBe(429);
  });

  it("a capture targeted at a submission feeds the student's submission pages", async () => {
    const teacher = await signup(t);
    bob = { ...bob, ...(await fresh(t, bob)) };
    const cls = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Physics" });
    await call(t, "POST", "/v1/edu/join", bob, { code: cls.body.joinCode });
    const a = await call(t, "POST", `/v1/edu/classes/${cls.body.id}/assignments`, teacher, { title: "Lab", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "x", points: 1 }] });
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/publish`, teacher, {});
    expect((await call(t, "POST", "/v1/capture", teacher, { target: { kind: "submission", id: a.body.id } })).status).toBe(404);
    const c = await call(t, "POST", "/v1/capture", bob, { target: { kind: "submission", id: a.body.id } });
    expect((await call(t, "GET", `/v1/capture/t/${c.body.token}`)).body.targetLabel).toBe("Lab");
    await upload(t, `/v1/capture/t/${c.body.token}/items`, {}, await jpegWithExif());
    await upload(t, `/v1/capture/t/${c.body.token}/items`, {}, await jpegWithExif());
    const s = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/submissions`, bob, { captureSessionId: c.body.id });
    expect(s.body).toMatchObject({ source: "capture", status: "submitted" });
    expect(s.body.pages).toHaveLength(2);
    expect((await call(t, "GET", `/v1/capture/${c.body.id}`, bob)).body.items.length).toBe(2);
    // TST-sw0-w-019: a submission that is refused leaves its photos unconsumed, so the retry still has them
    const c2 = await call(t, "POST", "/v1/capture", bob, { target: { kind: "submission", id: a.body.id } });
    await upload(t, `/v1/capture/t/${c2.body.token}/items`, {}, await jpegWithExif());
    await t.ctx.db.update(submissions).set({ status: "released" }).where(eq(submissions.id, s.body.id));
    expect((await call(t, "POST", `/v1/edu/assignments/${a.body.id}/submissions`, bob, { captureSessionId: c2.body.id })).status).toBe(409);
    const left = await t.ctx.db.select().from(captureItems).where(eq(captureItems.sessionId, c2.body.id));
    expect(left).toHaveLength(1);
    expect(left[0]!.consumedAt).toBeNull();
    const bulk = await call(t, "POST", "/v1/capture", teacher, { target: { kind: "bulk", id: a.body.id } });
    expect((await call(t, "GET", `/v1/capture/t/${bulk.body.token}`)).body.targetLabel).toBe("Lab (class scans)");
  });
});
