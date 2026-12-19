import { createHmac, randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { auditEvent, shareLink } from "@/db/schema/app";
import { ApiError, requireInstance, requireUser } from "./api";
import { sha256Hex } from "./crypto";
import { logger } from "./logger";
import { getShareStore, type ShareStore } from "./share-store";

/**
 * Public share links (vixi/CONTRACT.md "Share links"). The owner's agent uploads a chat snapshot or a
 * file; anyone with `https://app.tavix.dev/s/<token>` can read it until it expires or is revoked.
 *
 * Token = base64url(HMAC(secret, "share:" + id)): 43 characters, 256 bits. Only its SHA-256 is stored,
 * so a database leak alone reveals no link, and the owner's list can still show the URL (recomputed
 * from the id). The secret derives from VIXI_ENCRYPTION_KEY.
 */

type Row = typeof shareLink.$inferSelect;
export type ShareKind = Row["kind"];
export type ShareState = "active" | "expired" | "revoked";

export const SHARE_EXPIRY_DAYS = [1, 7, 30] as const;
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const MAX_ACTIVE_SHARES = 500;
export const CHAT_MAX_BYTES = 5 * 1024 * 1024;
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
const DAY_MS = 86_400_000;

/** Types the public page shows inline; anything else downloads as an attachment. Never HTML or SVG. */
const INLINE_IMAGE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const INLINE_TEXT = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);

export type FilePreview = "image" | "pdf" | "text" | "markdown" | "none";

export function filePreview(mime: string): FilePreview {
  if (INLINE_IMAGE.has(mime)) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/markdown") return "markdown";
  if (INLINE_TEXT.has(mime)) return "text";
  return "none";
}

// ── Snapshot format (v1) ─────────────────────────────────────────────────────────────────────────

const isoDate = z.string().datetime({ offset: true }).max(40);

export const ChatMessage = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().max(200_000),
  at: isoDate.nullish(),
  /** Names of the tools the assistant used in this turn; never their arguments or output. */
  tools: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
});

export const ChatSnapshot = z.object({
  v: z.literal(1),
  title: z.string().trim().max(200),
  model: z.string().trim().max(120).nullish(),
  startedAt: isoDate.nullish(),
  messages: z.array(ChatMessage).min(1).max(5000),
});
export type ChatSnapshot = z.infer<typeof ChatSnapshot>;

const MIME_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;
const Expiry = z.union([z.literal(1), z.literal(7), z.literal(30), z.null()]).default(null);

export const CreateShare = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("chat"),
    title: z.string().trim().max(200).optional(),
    expiresInDays: Expiry,
    sessionId: z.string().max(200).nullish(),
    chat: ChatSnapshot,
  }),
  z.object({
    kind: z.literal("file"),
    title: z.string().trim().max(200).optional(),
    expiresInDays: Expiry,
    sessionId: z.string().max(200).nullish(),
    file: z.object({
      name: z.string().trim().min(1).max(255),
      mime: z.string().trim().toLowerCase().max(200),
      /** The bytes, base64. */
      data: z.string().max(Math.ceil((FILE_MAX_BYTES * 4) / 3) + 8),
    }),
  }),
]);
export type CreateShare = z.infer<typeof CreateShare>;

// ── Tokens and DTOs ──────────────────────────────────────────────────────────────────────────────

function linkSecret(): Buffer {
  const raw = process.env.VIXI_ENCRYPTION_KEY;
  if (!raw) throw new Error("VIXI_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("vixi-share-links").digest();
}

export function tokenFor(id: string): string {
  return createHmac("sha256", linkSecret()).update(`share:${id}`).digest("base64url");
}

export function shareUrl(token: string): string {
  return `${new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin}/s/${token}`;
}

export interface ShareDto {
  id: string;
  kind: ShareKind;
  url: string;
  title: string;
  mime: string;
  size: number;
  sessionId: string | null;
  source: string;
  state: ShareState;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  opens: number;
  lastOpenedAt: string | null;
}

export function shareState(r: Pick<Row, "revokedAt" | "expiresAt">, now = new Date()): ShareState {
  if (r.revokedAt) return "revoked";
  if (r.expiresAt && r.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

export function shareDto(r: Row, now = new Date()): ShareDto {
  return {
    id: r.id,
    kind: r.kind,
    url: shareUrl(tokenFor(r.id)),
    title: r.title,
    mime: r.mime,
    size: r.size,
    sessionId: r.sessionId,
    source: r.source,
    state: shareState(r, now),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    opens: r.opens,
    lastOpenedAt: r.lastOpenedAt?.toISOString() ?? null,
  };
}

// ── Callers ──────────────────────────────────────────────────────────────────────────────────────

export interface ShareOwner {
  userId: string;
  source: "desktop" | "cloud" | "web";
}

/** The owner behind a request: an agent's instance token (`vxi_…`), an access token or a session. */
export async function requireShareOwner(req: Request): Promise<ShareOwner> {
  const auth = req.headers.get("authorization") ?? "";
  if (/^Bearer\s+vxi_/i.test(auth)) {
    const inst = await requireInstance(req);
    return { userId: inst.userId, source: "cloud" };
  }
  const u = await requireUser(req);
  return { userId: u.id, source: u.via === "bearer" ? "desktop" : "web" };
}

function requireStore(): ShareStore {
  const store = getShareStore();
  if (!store) throw new ApiError(503, "shares_unavailable", "Share links are not set up on this Vixi service.");
  return store;
}

const activeWhere = (now: Date) => and(isNull(shareLink.revokedAt), or(isNull(shareLink.expiresAt), gt(shareLink.expiresAt, now)));

function safeMime(mime: string): string {
  return MIME_RE.test(mime) ? mime : "application/octet-stream";
}

function decodeBase64(data: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new ApiError(400, "invalid_request", "file.data must be base64.");
  return Buffer.from(data, "base64");
}

// ── Operations ───────────────────────────────────────────────────────────────────────────────────

export async function createShare(owner: ShareOwner, input: CreateShare, db: Db = getDb(), now = new Date()): Promise<ShareDto> {
  const store = requireStore();
  const [active] = await db
    .select({ n: count() })
    .from(shareLink)
    .where(and(eq(shareLink.userId, owner.userId), activeWhere(now)));
  if ((active?.n ?? 0) >= MAX_ACTIVE_SHARES) {
    throw new ApiError(409, "too_many_shares", `You have ${MAX_ACTIVE_SHARES} active links. Stop sharing some first.`);
  }

  let body: Uint8Array;
  let mime: string;
  let title: string;
  if (input.kind === "chat") {
    body = Buffer.from(JSON.stringify(input.chat), "utf8");
    if (body.byteLength > CHAT_MAX_BYTES) throw new ApiError(413, "too_large", "This chat is too long to share.");
    mime = "application/json";
    title = input.title || input.chat.title || "Shared chat";
  } else {
    body = decodeBase64(input.file.data);
    if (body.byteLength > FILE_MAX_BYTES) throw new ApiError(413, "too_large", "Files up to 25 MB can be shared.");
    mime = safeMime(input.file.mime);
    title = input.title || input.file.name;
  }

  const id = randomUUID();
  const storageKey = `shares/${owner.userId.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}/${id}`;
  await store.put(storageKey, body, mime);
  try {
    const [row] = await db
      .insert(shareLink)
      .values({
        id,
        userId: owner.userId,
        kind: input.kind,
        tokenHash: sha256Hex(tokenFor(id)),
        title: title.slice(0, 200),
        storageKey,
        mime,
        size: body.byteLength,
        sessionId: input.sessionId ?? null,
        source: owner.source,
        expiresAt: input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * DAY_MS) : null,
        createdAt: now,
      })
      .returning();
    // Never the token or URL in the audit trail: the row id is enough to find the link.
    await db.insert(auditEvent).values({
      userId: owner.userId,
      action: "share.create",
      data: { id, kind: input.kind, source: owner.source, expiresInDays: input.expiresInDays },
    });
    if (!row) throw new Error("share insert returned no row");
    return shareDto(row, now);
  } catch (err) {
    await store.delete(storageKey).catch(() => undefined);
    throw err;
  }
}

export async function listShares(userId: string, o: { sessionId?: string } = {}, db: Db = getDb(), now = new Date()): Promise<ShareDto[]> {
  const where = [eq(shareLink.userId, userId)];
  if (o.sessionId) where.push(eq(shareLink.sessionId, o.sessionId));
  const rows = await db
    .select()
    .from(shareLink)
    .where(and(...where))
    .orderBy(desc(shareLink.createdAt))
    .limit(500);
  return rows.map((r) => shareDto(r, now));
}

/** Idempotent. Removes the stored bytes; the row stays for the owner's list. Another user's link is a 404. */
export async function revokeShare(userId: string, id: string, db: Db = getDb(), now = new Date()): Promise<void> {
  const [row] = await db
    .select()
    .from(shareLink)
    .where(and(eq(shareLink.id, id), eq(shareLink.userId, userId)));
  if (!row) throw new ApiError(404, "not_found", "No such link.");
  if (row.storageKey) {
    await requireStore().delete(row.storageKey);
  }
  if (!row.revokedAt || row.storageKey) {
    await db
      .update(shareLink)
      .set({ revokedAt: row.revokedAt ?? now, storageKey: null })
      .where(eq(shareLink.id, id));
    if (!row.revokedAt) await db.insert(auditEvent).values({ userId, action: "share.revoke", data: { id } });
  }
}

/** Account deletion: remove every stored object (rows go with the user by cascade). Best effort. */
export async function deleteSharesForUser(userId: string, db: Db = getDb()): Promise<void> {
  const store = getShareStore();
  if (!store) return;
  const rows = await db
    .select({ key: shareLink.storageKey })
    .from(shareLink)
    .where(eq(shareLink.userId, userId));
  for (const { key } of rows) {
    if (key) await store.delete(key).catch((err: unknown) => logger.warn({ err, userId }, "share object delete failed"));
  }
}

// ── Public reads ─────────────────────────────────────────────────────────────────────────────────

export type PublicShare =
  | { status: "ok"; row: Row; body: Uint8Array }
  | { status: "not_found" | "expired" | "revoked" };

/** A token → the live share and its bytes. `count` adds one open (the page view, not raw fetches). */
export async function resolveShare(token: string, o: { count?: boolean } = {}, db: Db = getDb(), now = new Date()): Promise<PublicShare> {
  if (!SHARE_TOKEN_RE.test(token)) return { status: "not_found" };
  const [row] = await db.select().from(shareLink).where(eq(shareLink.tokenHash, sha256Hex(token)));
  if (!row) return { status: "not_found" };
  const state = shareState(row, now);
  if (state !== "active") return { status: state };
  const store = getShareStore();
  const body = row.storageKey && store ? await store.get(row.storageKey) : null;
  if (!body) return { status: "not_found" };
  if (o.count) {
    await db
      .update(shareLink)
      .set({ opens: sql`${shareLink.opens} + 1`, lastOpenedAt: now })
      .where(eq(shareLink.id, row.id));
  }
  return { status: "ok", row, body };
}

/** A stored chat snapshot, re-validated on read (the bytes came from an agent). */
export function parseSnapshot(body: Uint8Array): ChatSnapshot | null {
  try {
    const parsed = ChatSnapshot.safeParse(JSON.parse(Buffer.from(body).toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
