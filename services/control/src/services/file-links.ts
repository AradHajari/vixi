// Public file links (docs/FILES.md §6). Control owns the link rows (who, which file, until when, revoked?); the bytes stay
// on the owner's instance and the edge streams them after resolveToken() says the token is live.
//
// Token = base64url(HMAC(root, "file-link:" + id)): 43 chars, 256 bits. Only sha256(token) is stored, so a database leak
// alone reveals no link, yet the owner can copy the same URL again later (it is recomputed from the id).
import { createHmac, randomUUID } from "node:crypto";
import {
  FILE_ID_RE, FILE_LINK_DEFAULT_DAYS, FILE_LINK_EXPIRY_DAYS, FILE_LINK_MAX_PER_FILE, FILE_LINK_MAX_PER_USER, FILE_LINK_TOKEN_RE,
  fileLinkPreviewable, type FileKind, type FileLink, type PublicFileLink,
} from "@hermes/protocol";
import { and, count, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../context";
import { fileLinks } from "../db/schema";
import { hmac, sha256 } from "../lib/crypto";
import { HttpError, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { writeAudit } from "./audit";
import { appOrigin } from "./edu/deps";

type Row = typeof fileLinks.$inferSelect;
export type RevokeReason = "user" | "agent" | "file_deleted";

const KINDS = ["image", "pdf", "document", "spreadsheet", "presentation", "audio", "video", "archive", "model3d", "text", "code", "data", "font", "other"] as const satisfies readonly FileKind[];
const DAY_MS = 86_400_000;
/** Revoked/expired rows are kept this long (Files panel history, audit), then the reaper deletes them. */
export const FILE_LINK_RETENTION_MS = 30 * DAY_MS;

export const CreateFileLink = z.object({
  fileId: z.string().regex(FILE_ID_RE),
  name: z.string().min(1).max(255),
  size: z.number().int().min(0),
  mime: z.string().min(1).max(200),
  kind: z.enum(KINDS).catch("other"),
  hasThumb: z.boolean().default(false),
  expiresInDays: z.number().int().refine((d) => (FILE_LINK_EXPIRY_DAYS as readonly number[]).includes(d), "expiresInDays must be 1, 7 or 30").default(FILE_LINK_DEFAULT_DAYS),
  createdBy: z.enum(["user", "agent"]).default("user"),
  sessionId: z.string().max(200).nullish(),
});

export const linkRoot = (ctx: Ctx) => ctx.env.FILE_LINK_SECRET ?? hmac(ctx.env.VAULT_MASTER_KEY, "vixi-file-links");
export const tokenFor = (ctx: Ctx, id: string) => createHmac("sha256", linkRoot(ctx)).update(`file-link:${id}`).digest("base64url");
export const pageUrlFor = (ctx: Ctx, token: string) => `${appOrigin(ctx.env)}/s/${token}`;
export const urlFor = (ctx: Ctx, id: string) => pageUrlFor(ctx, tokenFor(ctx, id));

const now = (ctx: Ctx) => new Date(ctx.clock.now());
const active = (ctx: Ctx) => and(isNull(fileLinks.revokedAt), gt(fileLinks.expiresAt, now(ctx)));

export function linkDto(ctx: Ctx, r: Row): FileLink {
  return {
    id: r.id, fileId: r.fileId, url: urlFor(ctx, r.id), createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null, opens: r.opens, lastOpenedAt: r.lastOpenedAt?.toISOString() ?? null,
    createdBy: r.createdBy, name: r.name, size: r.size, mime: r.mime, kind: r.kind as FileKind,
  };
}

export async function createLink(ctx: Ctx, userId: string, input: unknown, actor: string): Promise<FileLink> {
  const b = parse(CreateFileLink, input);
  const [perFile] = await ctx.db.select({ n: count() }).from(fileLinks).where(and(eq(fileLinks.userId, userId), eq(fileLinks.fileId, b.fileId), active(ctx)));
  if (perFile!.n >= FILE_LINK_MAX_PER_FILE) throw new HttpError(409, "too_many_links", `This file already has ${FILE_LINK_MAX_PER_FILE} active links. Stop sharing one first.`);
  const [perUser] = await ctx.db.select({ n: count() }).from(fileLinks).where(and(eq(fileLinks.userId, userId), active(ctx)));
  if (perUser!.n >= FILE_LINK_MAX_PER_USER) throw new HttpError(409, "too_many_links", `You have ${FILE_LINK_MAX_PER_USER} active links. Stop sharing some first.`);
  const id = randomUUID();
  const t = now(ctx);
  const [row] = await ctx.db.insert(fileLinks).values({
    id, userId, fileId: b.fileId, tokenHash: sha256(tokenFor(ctx, id)), name: b.name, size: b.size, mime: b.mime, kind: b.kind,
    hasThumb: b.hasThumb, createdBy: b.createdBy, sessionId: b.sessionId ?? null, expiresAt: new Date(t.getTime() + b.expiresInDays * DAY_MS), createdAt: t,
  }).returning();
  // Never the token or URL in the audit trail: the row id is enough to find the link.
  await writeAudit(ctx.db, { userId, actor, action: "file_link.create", target: id, meta: { fileId: b.fileId, expiresInDays: b.expiresInDays, createdBy: b.createdBy } });
  return linkDto(ctx, row!);
}

export async function listLinks(ctx: Ctx, userId: string, o: { fileId?: string; includeInactive?: boolean } = {}): Promise<FileLink[]> {
  const where = [eq(fileLinks.userId, userId)];
  if (o.fileId) where.push(eq(fileLinks.fileId, o.fileId));
  if (!o.includeInactive) where.push(active(ctx)!);
  const rows = await ctx.db.select().from(fileLinks).where(and(...where)).orderBy(desc(fileLinks.createdAt)).limit(500);
  return rows.map((r) => linkDto(ctx, r));
}

/** Idempotent: an already revoked or expired link answers ok. Another user's link is a 404. */
export async function revokeLink(ctx: Ctx, userId: string, id: string, reason: RevokeReason, actor: string): Promise<{ ok: true }> {
  const [row] = await ctx.db.select().from(fileLinks).where(and(eq(fileLinks.id, id), eq(fileLinks.userId, userId)));
  if (!row) throw notFound("Link not found");
  if (!row.revokedAt) {
    await ctx.db.update(fileLinks).set({ revokedAt: now(ctx), revokeReason: reason }).where(and(eq(fileLinks.id, id), isNull(fileLinks.revokedAt)));
    await writeAudit(ctx.db, { userId, actor, action: "file_link.revoke", target: id, meta: { fileId: row.fileId, reason } });
  }
  return { ok: true };
}

export async function revokeForFile(ctx: Ctx, userId: string, fileId: string, reason: RevokeReason, actor: string): Promise<{ revoked: number }> {
  const rows = await ctx.db.update(fileLinks).set({ revokedAt: now(ctx), revokeReason: reason })
    .where(and(eq(fileLinks.userId, userId), eq(fileLinks.fileId, fileId), isNull(fileLinks.revokedAt))).returning({ id: fileLinks.id });
  if (rows.length) await writeAudit(ctx.db, { userId, actor, action: "file_link.revoke", target: fileId, meta: { fileId, reason, links: rows.length } });
  return { revoked: rows.length };
}

export interface ResolvedLink { linkId: string; userId: string; fileId: string; name: string; mime: string; size: number; kind: FileKind; hasThumb: boolean; expiresAt: string; pageUrl: string }

/**
 * A token → the live link it names. Unknown/malformed → 404 `not_found`, revoked → 410 `revoked`, expired → 410 `expired`
 * (the row is stamped once). Errors carry `details.pageUrl` so the edge can send a browser to the friendly page.
 * `count` adds one open in the same statement that proves the link is still live.
 */
export async function resolveToken(ctx: Ctx, token: string, o: { count?: boolean } = {}): Promise<ResolvedLink> {
  const valid = FILE_LINK_TOKEN_RE.test(token);
  const pageUrl = valid ? pageUrlFor(ctx, token) : `${appOrigin(ctx.env)}/s/invalid`;
  if (!valid) throw new HttpError(404, "not_found", "This link isn't available.", { pageUrl });
  const hash = sha256(token);
  const t = now(ctx);
  let row: Row | undefined;
  if (o.count) {
    [row] = await ctx.db.update(fileLinks).set({ opens: sql`${fileLinks.opens} + 1`, lastOpenedAt: t })
      .where(and(eq(fileLinks.tokenHash, hash), isNull(fileLinks.revokedAt), gt(fileLinks.expiresAt, t))).returning();
  }
  if (!row) [row] = await ctx.db.select().from(fileLinks).where(eq(fileLinks.tokenHash, hash));
  if (!row) throw new HttpError(404, "not_found", "This link isn't available.", { pageUrl });
  if (row.revokedAt && row.revokeReason !== "expired") throw new HttpError(410, "revoked", "This link isn't available.", { pageUrl });
  if (row.revokedAt || row.expiresAt.getTime() <= t.getTime()) {
    if (!row.revokedAt) await ctx.db.update(fileLinks).set({ revokedAt: row.expiresAt, revokeReason: "expired" }).where(and(eq(fileLinks.id, row.id), isNull(fileLinks.revokedAt)));
    throw new HttpError(410, "expired", "This link has expired.", { pageUrl });
  }
  return {
    linkId: row.id, userId: row.userId, fileId: row.fileId, name: row.name, mime: row.mime, size: row.size, kind: row.kind as FileKind,
    hasThumb: row.hasThumb, expiresAt: row.expiresAt.toISOString(), pageUrl,
  };
}

/** What the public /s/<token> page may show: no owner, no path, no session. */
export function publicDto(ctx: Ctx, token: string, r: ResolvedLink): PublicFileLink {
  const dl = `${ctx.env.HERMES_EDGE_URL.replace(/\/$/, "")}/s/${token}`;
  const previewable = fileLinkPreviewable(r.mime);
  return {
    name: r.name, size: r.size, mime: r.mime, kind: r.kind, hasThumb: r.hasThumb, expiresAt: r.expiresAt, previewable,
    downloadUrl: dl, previewUrl: previewable ? `${dl}?inline=1` : null, thumbUrl: r.hasThumb ? `${dl}/thumb` : null,
  };
}

/** Reaper: rows revoked or expired more than FILE_LINK_RETENTION_MS ago are deleted. */
export async function purgeFileLinks(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.clock.now() - FILE_LINK_RETENTION_MS);
  const rows = await ctx.db.delete(fileLinks).where(or(lt(fileLinks.revokedAt, cutoff), lt(fileLinks.expiresAt, cutoff))).returning({ id: fileLinks.id });
  return rows.length;
}
