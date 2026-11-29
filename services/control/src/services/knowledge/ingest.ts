// Ingest pipeline: connector changes → ACL mapping → text → chunks → embeddings → Postgres. Idempotent by content_hash
// (same text = no re-embedding; only the ACL is refreshed), handles deletes and moves out of scope, and keeps chunk ACL
// copies in step with their document. Runs as BullMQ jobs on the `knowledge` queue (queue.ts).
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { chunks, documents, sources, spaces } from "../../db/schema";
import { sha256 } from "../../lib/crypto";
import { AclMapper, type MappedAcl, type SourceAcl, spaceAudience } from "./acl";
import { chunkText } from "./chunk";
import { connectorFor } from "./connectors";
import type { Connector, SourceItem } from "./connectors/types";
import { kdeps } from "./deps";
import type { KnowledgeJob } from "./queue";

type SourceRow = typeof sources.$inferSelect;
type DocRow = typeof documents.$inferSelect;
export type IngestOutcome = "indexed" | "acl" | "unchanged" | "deleted" | "skipped";
export interface SyncResult { indexed: number; aclUpdated: number; unchanged: number; deleted: number; errors: number }

const MAX_PAGES = 200;
const sameAcl = (d: Pick<DocRow, "aclUsers" | "aclGroups" | "aclPublicInOrg">, m: MappedAcl) =>
  d.aclPublicInOrg === m.publicInOrg && [...d.aclUsers].sort().join() === m.users.join() && [...d.aclGroups].sort().join() === m.groups.join();

export function itemFromDoc(d: DocRow): SourceItem {
  return {
    externalId: d.externalId, title: d.title, url: d.url, mime: d.mime, ownerEmail: d.ownerEmail, updatedAt: d.updatedAtSource,
    classification: d.classification, meta: { ...(d.blobKey ? { blobKey: d.blobKey } : {}), ...(d.sourceAcl ? { sourceAcl: d.sourceAcl } : {}) },
  };
}

async function setAcl(ctx: Ctx, docIds: string[], acl: SourceAcl, m: MappedAcl, now: Date) {
  if (!docIds.length) return;
  await ctx.db.transaction(async (tx) => {
    await tx.update(documents).set({ sourceAcl: acl, aclUsers: m.users, aclGroups: m.groups, aclPublicInOrg: m.publicInOrg, checkedAt: now })
      .where(inArray(documents.id, docIds));
    await tx.update(chunks).set({ aclUsers: m.users, aclGroups: m.groups, aclPublicInOrg: m.publicInOrg }).where(inArray(chunks.documentId, docIds));
  });
}

export async function markDeleted(ctx: Ctx, where: { documentId?: string; sourceId?: string; externalId?: string }, now: Date): Promise<boolean> {
  const cond = where.documentId ? eq(documents.id, where.documentId) : and(eq(documents.sourceId, where.sourceId!), eq(documents.externalId, where.externalId!));
  return ctx.db.transaction(async (tx) => {
    const rows = await tx.update(documents).set({ deletedAt: now, contentHash: null }).where(and(cond, isNull(documents.deletedAt))).returning({ id: documents.id, blobKey: documents.blobKey });
    if (!rows.length) return false;
    await tx.delete(chunks).where(inArray(chunks.documentId, rows.map((r) => r.id)));
    for (const r of rows) if (r.blobKey) await kdeps(ctx).blobs.deleteBlob(r.blobKey).catch(() => {});
    return true;
  });
}

/** Ingests one item: ACL always refreshed; text re-chunked and re-embedded only when its hash changed. */
export async function ingestItem(ctx: Ctx, source: SourceRow, connector: Connector, item: SourceItem, mapper: AclMapper, now: Date, force = false): Promise<IngestOutcome> {
  if (item.deleted) return (await markDeleted(ctx, { sourceId: source.id, externalId: item.externalId }, now)) ? "deleted" : "skipped";
  const [existing] = await ctx.db.select().from(documents).where(and(eq(documents.sourceId, source.id), eq(documents.externalId, item.externalId)));
  const acl = await connector.acl(item);
  const mapped = mapper.map(acl);
  const unchangedAtSource = !force && existing && !existing.deletedAt && existing.contentHash && item.updatedAt && existing.updatedAtSource
    && existing.updatedAtSource.getTime() >= item.updatedAt.getTime() && existing.title === item.title;
  if (unchangedAtSource) {
    if (sameAcl(existing, mapped)) { await ctx.db.update(documents).set({ checkedAt: now }).where(eq(documents.id, existing.id)); return "unchanged"; }
    await setAcl(ctx, [existing.id], acl, mapped, now);
    return "acl";
  }
  const content = await connector.fetch(item);
  const title = (content.title ?? item.title).slice(0, 500) || "Untitled";
  const text = content.text ?? "";
  const hash = sha256(`${title}\n${text}`);
  const [space] = await ctx.db.select({ classification: spaces.classification }).from(spaces).where(eq(spaces.id, source.spaceId));
  const meta = {
    title, url: item.url ?? null, mime: item.mime ?? null, ownerEmail: item.ownerEmail?.toLowerCase() ?? null,
    ownerId: mapper.userId(item.ownerEmail) ?? existing?.ownerId ?? null,
    authorIds: (item.authorEmails ?? []).map((e) => mapper.userId(e)).filter((x): x is string => !!x),
    classification: item.classification ?? existing?.classification ?? space?.classification ?? "internal",
    updatedAtSource: item.updatedAt ?? null, sourceAcl: acl, aclUsers: mapped.users, aclGroups: mapped.groups, aclPublicInOrg: mapped.publicInOrg,
    checkedAt: now, deletedAt: null, ...(typeof item.meta?.blobKey === "string" ? { blobKey: item.meta.blobKey } : {}),
  };
  if (existing && !existing.deletedAt && existing.contentHash === hash) {
    const aclChanged = !sameAcl(existing, mapped);
    await ctx.db.transaction(async (tx) => {
      await tx.update(documents).set(meta).where(eq(documents.id, existing.id));
      if (aclChanged) await tx.update(chunks).set({ aclUsers: mapped.users, aclGroups: mapped.groups, aclPublicInOrg: mapped.publicInOrg }).where(eq(chunks.documentId, existing.id));
    });
    return aclChanged ? "acl" : "unchanged";
  }
  const parts = chunkText(text);
  const vectors = parts.length ? await kdeps(ctx).embedder.embed(parts.map((c) => `${title}\n${c.heading ?? ""}\n${c.text}`), "document") : [];
  await ctx.db.transaction(async (tx) => {
    const [doc] = await tx.insert(documents).values({ orgId: source.orgId, sourceId: source.id, spaceId: source.spaceId, externalId: item.externalId, ...meta, contentHash: hash, createdAt: now })
      .onConflictDoUpdate({ target: [documents.sourceId, documents.externalId], set: { ...meta, contentHash: hash } }).returning({ id: documents.id });
    await tx.delete(chunks).where(eq(chunks.documentId, doc!.id));
    for (let i = 0; i < parts.length; i += 200) {
      await tx.insert(chunks).values(parts.slice(i, i + 200).map((c, j) => ({
        documentId: doc!.id, orgId: source.orgId, spaceId: source.spaceId, ord: c.ord, heading: c.heading, text: c.text, tokens: c.tokens,
        embedding: vectors[i + j]!, aclUsers: mapped.users, aclGroups: mapped.groups, aclPublicInOrg: mapped.publicInOrg,
      })));
    }
  });
  return "indexed";
}

/** Re-maps stored source ACLs to org users/groups (people who joined since, renamed groups). */
async function remapSource(ctx: Ctx, sourceId: string, mapper: AclMapper, now: Date) {
  const docs = await ctx.db.select().from(documents).where(and(eq(documents.sourceId, sourceId), isNull(documents.deletedAt), sql`${documents.sourceAcl} is not null`));
  let n = 0;
  for (const d of docs) {
    const m = mapper.map(d.sourceAcl!);
    if (!sameAcl(d, m)) { await setAcl(ctx, [d.id], d.sourceAcl!, m, d.checkedAt ?? now); n++; }
  }
  return n;
}

export async function syncSource(ctx: Ctx, sourceId: string): Promise<SyncResult> {
  const res: SyncResult = { indexed: 0, aclUpdated: 0, unchanged: 0, deleted: 0, errors: 0 };
  const [source] = await ctx.db.select().from(sources).where(eq(sources.id, sourceId));
  // Exposure-only sources (a whole Drive connected for the free Exposure report) are never indexed.
  if (!source || source.exposureOnly) return res;
  const now = () => new Date(ctx.clock.now());
  await ctx.db.update(sources).set({ status: "syncing" }).where(eq(sources.id, sourceId));
  try {
    const connector = await connectorFor(ctx, source);
    const mapper = await new AclMapper(ctx.db, source.orgId).load();
    let cursor = source.syncCursor ?? null;
    let lastErr: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const changes = await connector.listChanges(cursor);
      for (const item of changes.items) {
        try {
          const o = await ingestItem(ctx, source, connector, item, mapper, now());
          if (o === "indexed") res.indexed++; else if (o === "acl") res.aclUpdated++; else if (o === "deleted") res.deleted++; else res.unchanged++;
        } catch (err) {
          res.errors++;
          lastErr = `${item.externalId}: ${String((err as Error).message ?? err)}`.slice(0, 500);
          ctx.log.warn({ err: String(err), sourceId, item: item.externalId }, "knowledge ingest failed");
        }
      }
      cursor = changes.cursor;
      await ctx.db.update(sources).set({ syncCursor: cursor }).where(eq(sources.id, sourceId));
      if (!changes.more) break;
    }
    for (const b of (await connector.bulkAcl?.()) ?? []) {
      const docs = await ctx.db.select({ id: documents.id }).from(documents)
        .where(and(eq(documents.sourceId, sourceId), isNull(documents.deletedAt), sql`starts_with(${documents.externalId}, ${b.prefix})`));
      await setAcl(ctx, docs.map((d) => d.id), b.acl, mapper.map(b.acl), now());
    }
    res.aclUpdated += await remapSource(ctx, sourceId, mapper, now());
    await ctx.db.update(sources).set({ status: res.errors ? "partial" : "idle", lastSyncedAt: now(), error: lastErr }).where(eq(sources.id, sourceId));
    if (res.indexed) await kdeps(ctx).queue.add({ name: "conflicts", orgId: source.orgId });
  } catch (err) {
    await ctx.db.update(sources).set({ status: "error", error: String((err as Error).message ?? err).slice(0, 500) }).where(eq(sources.id, sourceId));
    ctx.log.warn({ err: String(err), sourceId }, "knowledge sync failed");
    throw err;
  }
  return res;
}

/** (Re)ingests one stored document through its connector (uploads after POST, or a manual reindex). */
export async function ingestDocument(ctx: Ctx, documentId: string): Promise<IngestOutcome> {
  const [row] = await ctx.db.select({ d: documents, s: sources }).from(documents).innerJoin(sources, eq(sources.id, documents.sourceId)).where(eq(documents.id, documentId));
  if (!row || row.d.deletedAt) return "skipped";
  const connector = await connectorFor(ctx, row.s);
  const mapper = await new AclMapper(ctx.db, row.s.orgId).load();
  // Always re-extract (the content hash still makes an unchanged file a no-op).
  return ingestItem(ctx, row.s, connector, itemFromDoc(row.d), mapper, new Date(ctx.clock.now()), true);
}

/** Upload documents inherit the Space audience: refresh their ACL after the Space's members change. */
export async function refreshSpaceAcl(ctx: Ctx, spaceId: string) {
  const [s] = await ctx.db.select().from(spaces).where(eq(spaces.id, spaceId));
  if (!s) return 0;
  const ups = await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.spaceId, spaceId), eq(sources.provider, "upload")));
  if (!ups.length) return 0;
  const acl = await spaceAudience(ctx.db, spaceId);
  const mapped = (await new AclMapper(ctx.db, s.orgId).load()).map(acl);
  const docs = await ctx.db.select({ id: documents.id }).from(documents).where(and(inArray(documents.sourceId, ups.map((u) => u.id)), isNull(documents.deletedAt)));
  await setAcl(ctx, docs.map((d) => d.id), acl, mapped, new Date(ctx.clock.now()));
  return docs.length;
}

/** Deletes a source: its documents and chunks go with it (cascade); uploaded files are removed from the blob store. */
export async function deleteSource(ctx: Ctx, sourceId: string) {
  const blobs = await ctx.db.select({ key: documents.blobKey }).from(documents).where(and(eq(documents.sourceId, sourceId), sql`${documents.blobKey} is not null`));
  await ctx.db.delete(sources).where(eq(sources.id, sourceId));
  for (const b of blobs) await kdeps(ctx).blobs.deleteBlob(b.key!).catch(() => {});
}

export async function runKnowledgeJob(ctx: Ctx, job: KnowledgeJob): Promise<unknown> {
  switch (job.name) {
    case "sync": return syncSource(ctx, job.sourceId);
    case "ingest": return ingestDocument(ctx, job.documentId);
    case "space-acl": return refreshSpaceAcl(ctx, job.spaceId);
    case "conflicts": { const { scanConflicts } = await import("./curation"); return scanConflicts(ctx, job.orgId); }
    case "exposure-scan": { const { runExposureScan } = await import("../exposure"); return runExposureScan(ctx, job.sourceId, job.requestedBy ?? null); }
    case "watch": { const { registerWebhook } = await import("./webhooks"); return registerWebhook(ctx, job.sourceId); }
    case "sync-all": {
      const rows = await ctx.db.select({ id: sources.id }).from(sources).where(sql`${sources.provider} not in ('upload', 'meeting') and ${sources.status} <> 'syncing' and not ${sources.exposureOnly}`);
      for (const r of rows) await kdeps(ctx).queue.add({ name: "sync", sourceId: r.id });
      const { renewWebhooks } = await import("./webhooks");
      await renewWebhooks(ctx).catch((err: unknown) => ctx.log.warn({ err: String(err) }, "knowledge webhook renewal failed"));
      return rows.length;
    }
  }
}
