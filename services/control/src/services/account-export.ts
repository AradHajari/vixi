// Self-serve "Download your data" (GDPR/PIPEDA access + portability). One zip per request, built in the background:
//   README.txt, account.json, activity.json, payments.json, files/ (uploaded files, capped), vixi/ (the user's instance:
//   chats, memory, learned skills; GET /hermes-cloud/account/export through the edge, which wakes a sleeping instance).
// The record lives in Redis for 7 days (no migration); the zip is a blob at exports/<user>/<id>.zip, swept by the reaper
// after 7 days and removed with the account. Secrets never enter it: DTOs only, and `scrub` drops token/secret/key fields.
//
// Memory: control runs in a 1 GB container, so a build never holds the whole account uncompressed. The zip is written
// entry by entry with fflate's streaming Zip (only compressed output is kept), uploaded files are read one at a time up
// to FILES_CAP_BYTES, the instance zip is re-packed one entry at a time, and one build runs per process at a time.
// A build that dies with its process (restart, crash) stops refreshing its heartbeat key; the record then reads as
// failed, so "Try again" works instead of a week of "Preparing".
import { randomUUID } from "node:crypto";
import type { DataExport } from "@hermes/protocol";
import { and, desc, eq, isNull } from "drizzle-orm";
import { strToU8, Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { Ctx } from "../context";
import { blobs, devices, memberships, orgs } from "../db/schema";
import { deviceDto, signAccess, type UserRow, userDto } from "../lib/auth";
import { bumpCounter } from "../lib/counter";
import { HttpError, notFound } from "../lib/errors";
import { CHANNEL_PREFIX } from "../lib/events";
import { listAudit, writeAudit } from "./audit";
import { billingView, listInvoices } from "@closed";
import { listConnections } from "./connections";
import { listPasskeys } from "./passkeys";
import { listMethods } from "./payment-methods";
import { listLedger, listPayments } from "./payments";
import { getSettings } from "./settings";

export const EXPORT_TTL_MS = 7 * 86_400_000;
/** Uploaded files included in one download (each is at most BLOB_MAX_BYTES); the rest are listed in files/index.json. */
export const FILES_CAP_BYTES = 100 * 1024 * 1024;
/** The instance's zip as received (chats are capped at 200 MB uncompressed there, so this is rarely reached). */
const INSTANCE_ZIP_CAP_BYTES = 150 * 1024 * 1024;
const INSTANCE_DEADLINE_MS = 3 * 60_000;
const REQUESTS_PER_HOUR = 3;
/** A queued or running build refreshes this key; a "preparing" record without it belongs to a build that died. */
const HEARTBEAT_TTL_S = 90;
const HEARTBEAT_EVERY_MS = 30_000;
/** Backstop for a build that is alive but stuck: well past the instance deadline plus the time to pack 100 MB. */
const STALE_AFTER_MS = INSTANCE_DEADLINE_MS + 12 * 60_000;
const FAILED_MESSAGE = "We couldn't prepare your download. Try again.";

const recordKey = (userId: string) => `${CHANNEL_PREFIX}:export:${userId}`;
const rateKey = (userId: string) => `${CHANNEL_PREFIX}:export-rate:${userId}`;
/** Sorted set of every export blob (score = created ms) for the reaper; members `<userId>/<id>`. */
const INDEX_KEY = `${CHANNEL_PREFIX}:exports`;
const blobKey = (userId: string, id: string) => `exports/${userId}/${id}.zip`;
const heartbeatKey = (userId: string, id: string) => `${CHANNEL_PREFIX}:export-live:${userId}:${id}`;

/** One build at a time in this process (each can hold ~FILES_CAP_BYTES of zip), and two downloads at a time. */
function limiter(slots: number) {
  let free = slots;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (free > 0) free--; else await new Promise<void>((r) => waiting.push(r));
    try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else free++; }
  };
}
const buildSlot = limiter(1);
const downloadSlot = limiter(2);

/** Background builds in flight (tests await them; shutdown can too). */
const inflight = new Set<Promise<unknown>>();
export async function exportsIdle() { while (inflight.size) await Promise.allSettled([...inflight]); }

async function readRecord(ctx: Ctx, userId: string): Promise<DataExport | null> {
  const raw = await ctx.redis.get(recordKey(userId));
  return raw ? (JSON.parse(raw) as DataExport) : null;
}
async function writeRecord(ctx: Ctx, userId: string, r: DataExport) {
  await ctx.redis.set(recordKey(userId), JSON.stringify(r), "PX", EXPORT_TTL_MS);
}

/** The user's export; a "preparing" one whose build is gone (no heartbeat) or stuck (too old) is settled as failed. */
export async function currentExport(ctx: Ctx, userId: string): Promise<DataExport | null> {
  const r = await readRecord(ctx, userId);
  if (r?.state === "ready" && r.expiresAt && Date.parse(r.expiresAt) < ctx.clock.now()) return null;
  if (r?.state === "preparing" && await isStale(ctx, userId, r)) {
    const failed: DataExport = { ...r, state: "failed", message: FAILED_MESSAGE };
    await writeRecord(ctx, userId, failed);
    ctx.log.warn({ userId, id: r.id }, "account export abandoned (build no longer running)");
    return failed;
  }
  return r;
}
async function isStale(ctx: Ctx, userId: string, r: DataExport): Promise<boolean> {
  if (ctx.clock.now() - Date.parse(r.createdAt) > STALE_AFTER_MS) return true;
  return !(await ctx.redis.exists(heartbeatKey(userId, r.id)));
}

/** Starts an export, or returns the one already preparing (idempotent). At most 3 new requests per hour per user. */
export async function requestExport(ctx: Ctx, user: UserRow, deviceId: string): Promise<{ record: DataExport; created: boolean }> {
  const existing = await currentExport(ctx, user.id);
  if (existing?.state === "preparing") return { record: existing, created: false };
  const n = await bumpCounter(ctx.redis, rateKey(user.id), 3600);
  if (n > REQUESTS_PER_HOUR) {
    const ttl = await ctx.redis.ttl(rateKey(user.id));
    throw new HttpError(429, "rate_limited", "You've asked for your data a few times this hour. Try again a little later.", { retryAfterSec: Math.max(60, ttl) });
  }
  const record: DataExport = { id: randomUUID(), state: "preparing", createdAt: new Date(ctx.clock.now()).toISOString() };
  const beat = heartbeatKey(user.id, record.id);
  await ctx.redis.set(beat, "1", "EX", HEARTBEAT_TTL_S);
  await writeRecord(ctx, user.id, record);
  await writeAudit(ctx.db, { userId: user.id, actor: `device:${deviceId}`, action: "account.export_requested", target: record.id });
  // Real time (not ctx.clock): it only has to outlive this process's build.
  const timer = setInterval(() => { void ctx.redis.set(beat, "1", "EX", HEARTBEAT_TTL_S).catch(() => undefined); }, HEARTBEAT_EVERY_MS);
  timer.unref?.();
  const p = buildSlot(() => runExport(ctx, user, deviceId, record))
    .catch((err) => ctx.log.error({ err: String(err), userId: user.id }, "account export failed"))
    .finally(() => { clearInterval(timer); void ctx.redis.del(beat).catch(() => undefined); });
  inflight.add(p);
  void p.finally(() => inflight.delete(p));
  return { record, created: true };
}

export async function downloadExport(ctx: Ctx, userId: string, id: string, deviceId: string): Promise<{ body: Buffer; filename: string }> {
  const r = await currentExport(ctx, userId);
  if (!r || r.id !== id || r.state !== "ready") throw notFound("This download has expired. Ask for a new one in Settings.");
  return downloadSlot(async () => {
    const obj = await ctx.blobs.driver.get(blobKey(userId, id));
    if (!obj) throw notFound("This download has expired. Ask for a new one in Settings.");
    await writeAudit(ctx.db, { userId, actor: `device:${deviceId}`, action: "account.export_downloaded", target: id });
    return { body: obj.body, filename: `vixi-ai-data-${r.createdAt.slice(0, 10)}.zip` };
  });
}

/**
 * Drops credential-like fields wherever they appear (defence in depth on top of using DTOs).
 * Anchored on purpose: flags such as `hasPassword`, `privateMode` or `maxTokens` are the user's data and must stay.
 */
const SECRET_KEY = /^(password|token|secret|sig|signature|vault\w*)$|(access|refresh|id|bearer|session|auth|api|device|push)_?tokens?$|(password|token|code|key|secret)_?hash$|secret(_?key)?$|(public|private|api|signing|encryption)_?key$|credential_?public_?key$/i;
export function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(x);
    return out;
  }
  return v;
}
const jsonFile = (v: unknown) => strToU8(`${JSON.stringify(scrub(v), null, 2)}\n`);

/** Streaming zip: entries are compressed as they are added, so only the compressed output stays in memory. */
export class ZipOut {
  private chunks: Uint8Array[] = [];
  private err: Error | null = null;
  private zip = new Zip((err, chunk) => { if (err) this.err = err; else this.chunks.push(chunk); });
  readonly names = new Set<string>();
  /** `stored` for already-compressed uploads (images, PDFs, archives): no CPU spent re-deflating them. */
  add(name: string, data: Uint8Array, stored = false) {
    if (this.err) throw this.err;
    let n = name;
    for (let i = 2; this.names.has(n); i++) n = name.replace(/(\.[^./]*)?$/, (ext) => ` (${i})${ext}`);
    this.names.add(n);
    const entry = stored ? new ZipPassThrough(n) : new ZipDeflate(n, { level: 6 });
    this.zip.add(entry);
    entry.push(data, true);
  }
  finish(): Buffer {
    this.zip.end();
    if (this.err) throw this.err;
    const buf = Buffer.concat(this.chunks);
    this.chunks = [];
    return buf;
  }
}
/** Lets other requests run between entries: compressing is synchronous. */
const breathe = () => new Promise<void>((r) => setImmediate(r));
const STORED_MIME = /^(image\/(?!svg)|video\/|audio\/|application\/(zip|gzip|x-7z|x-rar|pdf|vnd\.openxmlformats))/;
/** Each section is best-effort: one failing source becomes an `error` entry instead of failing the whole export. */
async function part<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try { return await fn(); } catch (err) { return { error: String(err instanceof Error ? err.message : err).slice(0, 200) }; }
}

const README = (included: { files: boolean; vixi: boolean }) => `Your Vixi AI data
==================

account.json    Your profile, settings, signed-in devices (including signed-out ones), passkeys (names and dates only),
                connected apps (names and account labels, never their keys) and organizations.
activity.json   Your account activity log: sign-ins, setting changes, approvals and other security events.
payments.json   Payments you approved, the ledger, saved cards (brand, last 4 digits and expiry only), your plan and invoices.
files/          Files you uploaded to Vixi AI.${included.files ? "" : " Not all of them fit in one download; files/index.json lists the rest."}
vixi/           What lives on your own Vixi: chats (as .json and readable .md), memory and learned skills.${included.vixi ? "" : "\n                Not included this time: see vixi/NOT_INCLUDED.txt."}

Passwords, sign-in tokens and keys to your connected apps are never included.
This download is available for 7 days from Settings > Privacy and help > Download your data.
`;

/** Re-packs the instance's zip under vixi/, one entry at a time. Returns how many entries were added, or why none could be. */
async function instancePart(ctx: Ctx, zip: ZipOut, userId: string, deviceId: string): Promise<number | string> {
  const edge = ctx.env.HERMES_EDGE_URL.replace(/\/$/, "");
  // Wall-clock (not ctx.clock): this bounds real waiting.
  const deadline = Date.now() + INSTANCE_DEADLINE_MS;
  try { await ctx.orchestrator.wake(userId, "system:export"); } catch (err) { return `Your Vixi couldn't be started (${String(err instanceof Error ? err.message : err).slice(0, 120)}).`; }
  let last = "";
  for (let attempt = 0; ; attempt++) {
    try {
      // The requesting device's identity: if it is signed out mid-export, this part fails with 401 (no new device row).
      const token = await signAccess(ctx.env, userId, deviceId, ctx.clock.now());
      const res = await ctx.fetch(`${edge}/u/hermes-cloud/account/export`, {
        headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(Math.max(5_000, deadline - Date.now())),
      });
      if (res.ok) {
        if (Number(res.headers.get("content-length") ?? 0) > INSTANCE_ZIP_CAP_BYTES) return "Your chats are larger than one download can hold.";
        const body = new Uint8Array(await res.arrayBuffer());
        if (body.length > INSTANCE_ZIP_CAP_BYTES) return "Your chats are larger than one download can hold.";
        const n = await repack(zip, body, "vixi/");
        if (n > 0) return n;
        last = "empty answer";
        break;
      }
      last = `status ${res.status}`;
      if (res.status === 401 || res.status === 403 || res.status === 404) break;
    } catch (err) { last = String(err instanceof Error ? err.message : err).slice(0, 120); }
    if (Date.now() + 5_000 >= deadline || attempt >= 30) break;
    await new Promise((r) => setTimeout(r, Math.min(10_000, 1000 * 2 ** attempt)));
  }
  return `Your chats, memory and skills couldn't be reached this time (${last || "no answer"}).`;
}

/** Streams `src` (a zip) through fflate's Unzip, adding each file under `prefix` once it is complete. */
export async function repack(zip: ZipOut, src: Uint8Array, prefix: string): Promise<number> {
  if (src[0] !== 0x50 || src[1] !== 0x4b) return 0; // not a zip ("PK")
  let added = 0;
  let failure: unknown = null;
  const uz = new Unzip((file) => {
    if (file.name.endsWith("/") || file.name.includes("..")) return;
    const parts: Uint8Array[] = [];
    file.ondata = (err, data, final) => {
      if (err) { failure = err; return; }
      parts.push(data);
      if (!final) return;
      zip.add(`${prefix}${file.name}`, parts.length === 1 ? parts[0]! : Buffer.concat(parts));
      added++;
    };
    file.start();
  });
  uz.register(UnzipInflate);
  const STEP = 1024 * 1024;
  for (let i = 0; i < src.length && !failure; i += STEP) {
    uz.push(src.subarray(i, i + STEP), i + STEP >= src.length);
    await breathe();
  }
  if (failure && !added) throw failure;
  return added;
}

async function runExport(ctx: Ctx, user: UserRow, deviceId: string, record: DataExport) {
  const uid = user.id;
  try {
    const zip = new ZipOut();
    const devs = await ctx.db.select().from(devices).where(eq(devices.userId, uid)).orderBy(desc(devices.createdAt));
    const orgRows = await part(() => ctx.db.select({ name: orgs.name, kind: orgs.kind, role: memberships.role, status: memberships.status, joinedAt: memberships.createdAt })
      .from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId)).where(eq(memberships.userId, uid)));
    zip.add("account.json", jsonFile({
      exportedAt: new Date(ctx.clock.now()).toISOString(),
      user: userDto(user),
      settings: await part(() => getSettings(ctx.db, uid)),
      devices: devs.filter((d) => d.publicKey !== "platform-held").map((d) => deviceDto(d)),
      passkeys: await part(() => listPasskeys(ctx, uid)),
      connections: await part(async () => (await listConnections(ctx, uid)).map((c) => ({ id: c.id, name: c.name, state: c.state, account: c.account ?? null }))),
      organizations: orgRows,
    }));
    zip.add("activity.json", jsonFile(await part(() => listAudit(ctx.db, uid, 10_000))));
    zip.add("payments.json", jsonFile({
      payments: await part(() => listPayments(ctx, uid, { limit: 10_000 })),
      ledger: await part(() => listLedger(ctx, uid)),
      savedCards: await part(async () => (await listMethods(ctx, uid)).map((m) => ({ id: m.id, brand: m.brand, last4: m.last4, expMonth: m.expMonth, expYear: m.expYear, createdAt: m.createdAt }))),
      plan: await part(() => billingView(ctx, uid)),
      invoices: await part(() => listInvoices(ctx, uid)),
    }));

    // Uploaded files, newest first, read one at a time up to FILES_CAP_BYTES; the rest are listed in files/index.json.
    const rows = await ctx.db.select().from(blobs).where(and(eq(blobs.ownerId, uid), isNull(blobs.deletedAt))).orderBy(desc(blobs.createdAt));
    const index: Array<{ key: string; name?: string; mime: string; bytes: number; createdAt: string; included: boolean; note?: string }> = [];
    let total = 0;
    let allFiles = true;
    for (const b of rows) {
      const meta = { key: b.key, mime: b.mime, bytes: b.bytes, createdAt: b.createdAt.toISOString() };
      if (total + b.bytes > FILES_CAP_BYTES) { allFiles = false; index.push({ ...meta, included: false, note: "Over the 100 MB limit for one download: download it from the chat it was shared in" }); continue; }
      const obj = await ctx.blobs.driver.get(b.key).catch(() => null);
      if (!obj) { index.push({ ...meta, included: false, note: "Missing from storage" }); continue; }
      total += obj.body.length;
      const name = `files/${b.key.replace(/^.*\//, "")}`;
      zip.add(name, new Uint8Array(obj.body.buffer, obj.body.byteOffset, obj.body.length), STORED_MIME.test(b.mime));
      index.push({ ...meta, name, included: true });
      await breathe();
    }
    zip.add("files/index.json", jsonFile(index));

    const vixi = await instancePart(ctx, zip, uid, deviceId);
    if (typeof vixi === "string") zip.add("vixi/NOT_INCLUDED.txt", strToU8(`${vixi}\nAsk for a new download in Settings > Privacy and help > Download your data to try again.\n`));
    zip.add("README.txt", strToU8(README({ files: allFiles, vixi: typeof vixi !== "string" })));

    const buf = zip.finish();
    // Account deleted (or export superseded) while building: never store the zip.
    const stillWanted = async () => (await readRecord(ctx, uid))?.id === record.id;
    if (!(await stillWanted())) return;
    const key = blobKey(uid, record.id);
    await ctx.blobs.driver.put(key, buf, "application/zip");
    await ctx.redis.zadd(INDEX_KEY, ctx.clock.now(), `${uid}/${record.id}`);
    if (!(await stillWanted())) {
      // Deleted between the check and the upload: remove what was just written.
      await ctx.blobs.driver.delete(key).catch(() => undefined);
      await ctx.redis.zrem(INDEX_KEY, `${uid}/${record.id}`);
      return;
    }
    const ready: DataExport = { ...record, state: "ready", size: buf.length, expiresAt: new Date(ctx.clock.now() + EXPORT_TTL_MS).toISOString() };
    await writeRecord(ctx, uid, ready);
    await ctx.events.event(uid, "account_export", ready);
    await ctx.email.sendNotice?.(user.email, {
      kind: "account_export", subject: "Your Vixi AI data is ready",
      text: "The copy of your Vixi AI data you asked for is ready. Open Settings > Privacy and help > Download your data to save it. It stays available for 7 days.",
      url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/settings#data`,
    }).catch((err) => ctx.log.warn({ err: String(err) }, "export notice failed"));
  } catch (err) {
    ctx.log.error({ err: String(err), userId: uid }, "account export failed");
    const failed: DataExport = { ...record, state: "failed", message: FAILED_MESSAGE };
    if ((await readRecord(ctx, uid))?.id === record.id) await writeRecord(ctx, uid, failed);
    await ctx.events.event(uid, "account_export", failed);
  }
}

/** Reaper: removes export zips older than 7 days. */
export async function sweepExports(ctx: Ctx): Promise<number> {
  const old = await ctx.redis.zrangebyscore(INDEX_KEY, "-inf", String(ctx.clock.now() - EXPORT_TTL_MS));
  for (const m of old) {
    const [userId, id] = m.split("/");
    if (userId && id) await ctx.blobs.driver.delete(blobKey(userId, id)).catch(() => undefined);
    await ctx.redis.zrem(INDEX_KEY, m);
  }
  return old.length;
}

/** Account deletion: every export of this user goes with it. */
export async function deleteExports(ctx: Ctx, userId: string) {
  const all = await ctx.redis.zrange(INDEX_KEY, "0", "-1");
  for (const m of all.filter((x) => x.startsWith(`${userId}/`))) {
    await ctx.blobs.driver.delete(blobKey(userId, m.slice(userId.length + 1))).catch(() => undefined);
    await ctx.redis.zrem(INDEX_KEY, m);
  }
  await ctx.redis.del(recordKey(userId));
}
