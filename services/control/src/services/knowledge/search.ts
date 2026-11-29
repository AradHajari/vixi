// Hybrid retrieval: pgvector cosine (HNSW) + ts_rank_cd keyword search, fused with reciprocal rank fusion, with the
// two-key rule applied inside both SQL queries (never by the model), then re-ranked by freshness, verified status and
// team, then live re-checked against the source for confidential+ content. Every retrieval is audited.
import { classificationRank, type AnswerChannel, type ClassificationLevel, isOrgWideOnlyChannel, type SearchResult } from "@hermes/protocol";
import { sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../../context";
import { sha256 } from "../../lib/crypto";
import { writeAudit } from "../audit";
import { commonSpaces, type Principal, sourceKeySql, type SpaceAccess, uuidArray } from "./acl";
import { connectorFor } from "./connectors";
import type { Connector } from "./connectors/types";
import { kdeps } from "./deps";
import { terms, toVector } from "./embed";

export const RECHECK_FALLBACK_MS = 15 * 60_000;
const RRF_K = 60;
const MAX_PER_DOC = 3;
const WORD_STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "was", "what", "who", "how", "when", "where", "which", "why", "do", "does", "our", "we", "i", "you", "it", "be", "with", "at", "by", "from", "that", "this", "my", "your", "me", "can"]);

export interface RetrieveOpts {
  /** Everyone who will see the result; principals[0] is the asker. All must hold both keys. */
  principals: Principal[];
  query: string;
  spaceIds?: string[];
  limit?: number;
  channel?: AnswerChannel;
  /** Only these providers (gap drafts read Slack threads and tickets). */
  providers?: string[];
  queryVector?: number[];
}

export interface Hit {
  chunkId: number; documentId: string; text: string; heading: string | null; title: string; url: string | null;
  spaceId: string; spaceName: string; spaceKind: string; ownerId: string | null; ownerName: string | null;
  updatedAt: Date | null; classification: ClassificationLevel; score: number; similarity: number;
  sourceId: string; provider: string; externalId: string; mime: string | null; blobKey: string | null; checkedAt: Date | null; verified: boolean;
}

/** Keyword query: alphanumeric words (OR), with prefix matching and a light stem so plurals still match. */
export function tsQuery(q: string): string {
  const words = (q.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !WORD_STOP.has(w)).slice(0, 24);
  const parts = new Set<string>();
  for (const w of words) {
    parts.add(`${w}:*`);
    const [stem] = terms(w);
    if (stem && stem !== w) parts.add(`${stem}:*`);
  }
  return [...parts].map((p) => p.replace(/[^\p{L}\p{N}:*]/gu, "")).filter((p) => p.length > 2).join(" | ");
}

export function effectiveClassification(doc: string, space: string): ClassificationLevel {
  return (classificationRank(doc) >= classificationRank(space) ? doc : space) as ClassificationLevel;
}

export function visibleFilter(principals: Principal[], spaceIds: string[], o: { orgWideOnly?: boolean; providers?: string[] } = {}): SQL {
  const f: SQL[] = [
    sql`c.org_id = ${principals[0]!.orgId}`, sql`c.space_id = any(${uuidArray(spaceIds)})`, sql`d.deleted_at is null`,
    ...principals.map((p) => sourceKeySql("c", p)),
  ];
  if (o.orgWideOnly) f.push(sql`c.acl_public_in_org`);
  if (o.providers?.length) f.push(sql`d.source_id in (select id from sources where provider = any(${`{${o.providers.filter((p) => /^[a-z]+$/.test(p)).join(",")}}`}::text[]))`);
  return sql.join(f, sql` and `);
}

type Row = {
  chunk_id: string | number; rrf: number; text: string; heading: string | null; sim: number | null; document_id: string; title: string; url: string | null;
  classification: string; updated_at_source: string | Date | null; checked_at: string | Date | null; owner_id: string | null; owner_name: string | null;
  external_id: string; mime: string | null; blob_key: string | null; source_id: string; provider: string; space_id: string; verified: boolean;
};

/** Spaces usable for this retrieval (both keys' space half, the channel's audience, the requested subset). */
export async function retrievalSpaces(ctx: Ctx, principals: Principal[], spaceIds: string[] | undefined, channel?: AnswerChannel) {
  let spaces = await commonSpaces(ctx.db, principals, spaceIds);
  if (isOrgWideOnlyChannel(channel)) spaces = spaces.filter((s) => s.orgWide && s.kind !== "personal" && classificationRank(s.classification) <= 1);
  return spaces;
}

let iterative: Promise<boolean> | null = null;
/** pgvector ≥ 0.8 keeps scanning the HNSW graph until enough rows pass the ACL filter. */
function iterativeScan(ctx: Ctx) {
  iterative ??= ctx.db.execute<{ v: string }>(sql`select extversion as v from pg_extension where extname = 'vector'`)
    .then(([r]) => { const [a, b] = (r?.v ?? "0.0").split(".").map(Number); return a! > 0 || b! >= 8; }).catch(() => false);
  return iterative;
}

export async function retrieve(ctx: Ctx, o: RetrieveOpts): Promise<{ hits: Hit[]; spaces: SpaceAccess[]; queryVector: number[] }> {
  const limit = o.limit ?? 10;
  const spaces = await retrievalSpaces(ctx, o.principals, o.spaceIds, o.channel);
  const qv = o.queryVector ?? (await kdeps(ctx).embedder.embed([o.query], "query"))[0]!;
  if (!spaces.length) return { hits: [], spaces, queryVector: qv };
  const orgWideOnly = isOrgWideOnlyChannel(o.channel);
  const where = visibleFilter(o.principals, spaces.map((s) => s.id), { orgWideOnly, providers: o.providers });
  const k = Math.max(40, limit * 6);
  const vec = sql`${toVector(qv)}::vector`;
  const tsq = tsQuery(o.query);
  const kw = tsq
    ? sql`select id, row_number() over (order by rank desc) as r from (
        select c.id, ts_rank_cd(c.tsv, to_tsquery('simple', ${tsq})) as rank from chunks c join documents d on d.id = c.document_id
        where ${where} and c.tsv @@ to_tsquery('simple', ${tsq}) order by rank desc limit ${k}) t`
    : sql`select null::bigint as id, null::bigint as r where false`;
  const useIter = await iterativeScan(ctx);
  const rows = await ctx.db.transaction(async (tx) => {
    if (useIter) {
      await tx.execute(sql`select set_config('hnsw.ef_search', '100', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`);
    } else {
      await tx.execute(sql`select set_config('hnsw.ef_search', '100', true)`);
    }
    return tx.execute<Row>(sql`
      with vec as (
        select id, row_number() over (order by dist) as r from (
          select c.id, c.embedding <=> ${vec} as dist from chunks c join documents d on d.id = c.document_id
          where ${where} and c.embedding is not null order by dist limit ${k}) v),
      kw as (${kw}),
      fused as (select id, sum(1.0 / (${RRF_K} + r)) as rrf from (select id, r from vec union all select id, r from kw) u group by id)
      select f.id as chunk_id, f.rrf::float8 as rrf, c.text, c.heading, (1 - (c.embedding <=> ${vec}))::float8 as sim,
        d.id as document_id, d.title, d.url, d.classification, d.updated_at_source, d.checked_at, d.owner_id,
        coalesce(ou.name, d.owner_email) as owner_name, d.external_id, d.mime, d.blob_key, d.source_id, src.provider, d.space_id,
        exists (select 1 from answers a where a.org_id = d.org_id and a.status = 'verified'
          and a.citations @> jsonb_build_array(jsonb_build_object('documentId', d.id::text))) as verified
      from fused f join chunks c on c.id = f.id join documents d on d.id = c.document_id
        join sources src on src.id = d.source_id left join users ou on ou.id = d.owner_id
      order by f.rrf desc limit ${k}`);
  });
  const now = ctx.clock.now();
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const scored: Hit[] = rows.map((r) => {
    const sp = byId.get(r.space_id)!;
    const updatedAt = r.updated_at_source ? new Date(r.updated_at_source) : null;
    const ageDays = updatedAt ? (now - updatedAt.getTime()) / 86_400_000 : Infinity;
    const fresh = ageDays <= 30 ? 1 : ageDays <= 180 ? 0.5 : 0;
    const team = sp.kind === "team" && sp.viaGroup ? 1 : 0;
    const score = Number(r.rrf) * (1 + 0.15 * fresh + 0.25 * (r.verified ? 1 : 0) + 0.1 * team);
    return {
      chunkId: Number(r.chunk_id), documentId: r.document_id, text: r.text, heading: r.heading, title: r.title, url: r.url,
      spaceId: r.space_id, spaceName: sp.name, spaceKind: sp.kind, ownerId: r.owner_id, ownerName: r.owner_name, updatedAt,
      classification: effectiveClassification(r.classification, sp.classification), score, similarity: Number(r.sim ?? 0),
      sourceId: r.source_id, provider: r.provider, externalId: r.external_id, mime: r.mime, blobKey: r.blob_key,
      checkedAt: r.checked_at ? new Date(r.checked_at) : null, verified: r.verified,
    };
  }).filter((h) => !orgWideOnly || classificationRank(h.classification) <= 1).sort((a, b) => b.score - a.score);

  // BE-14: Prefetch all confidential+ sources in a single SQL query and run liveRecheck concurrently (bounded).
  const confDocs = new Map<string, Hit>();
  for (const h of scored) {
    if (classificationRank(h.classification) >= 2 && !confDocs.has(h.documentId)) {
      confDocs.set(h.documentId, h);
    }
  }
  const decided = await recheckDocuments(ctx, [...confDocs.values()], o.principals, now);

  const out: Hit[] = [];
  const perDoc = new Map<string, number>();
  for (const h of scored) {
    if (out.length >= limit) break;
    if ((perDoc.get(h.documentId) ?? 0) >= MAX_PER_DOC) continue;
    if (classificationRank(h.classification) >= 2 && !decided.get(h.documentId)) continue;
    perDoc.set(h.documentId, (perDoc.get(h.documentId) ?? 0) + 1);
    out.push(h);
  }
  return { hits: out, spaces, queryVector: qv };
}

const RECHECK_CONCURRENCY = 6;
const RECHECK_TIMEOUT_MS = 10_000;

async function prefetchConnectors(ctx: Ctx, sourceIds: string[]): Promise<Map<string, Connector | null>> {
  const unique = [...new Set(sourceIds)];
  const out = new Map<string, Connector | null>();
  if (!unique.length) return out;
  const rows = await ctx.db.execute<Record<string, unknown>>(sql`select * from sources where id = any(${uuidArray(unique)})`);
  await Promise.all(rows.map(async (s) => {
    const conn = await connectorFor(ctx, {
      id: s.id as string, orgId: s.org_id as string, spaceId: s.space_id as string, provider: s.provider as string, connectionRef: s.connection_ref as string | null,
      config: (s.config ?? {}) as Record<string, unknown>, syncCursor: null, status: s.status as string, lastSyncedAt: null, error: null,
      createdBy: s.created_by as string | null, createdAt: new Date(), webhook: null, exposureOnly: !!s.exposure_only,
    }).catch(() => null);
    out.set(s.id as string, conn);
  }));
  return out;
}

/** Runs `liveRecheck` concurrently (bounded to RECHECK_CONCURRENCY) after a single batched `sources` lookup. */
async function recheckDocuments(ctx: Ctx, docs: Hit[], principals: Principal[], now: number): Promise<Map<string, boolean>> {
  const decided = new Map<string, boolean>();
  if (!docs.length) return decided;
  const connectors = await prefetchConnectors(ctx, docs.map((d) => d.sourceId));
  let cursor = 0;
  const workers = Math.min(RECHECK_CONCURRENCY, docs.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (cursor < docs.length) {
      const h = docs[cursor++]!;
      decided.set(h.documentId, await liveRecheck(ctx, h, principals, connectors.get(h.sourceId) ?? null, now));
    }
  }));
  return decided;
}

/** Confidential+: every principal must still be able to open it in the source now; or a sync < 15 min old; else drop. */
async function liveRecheck(ctx: Ctx, h: Hit, principals: Principal[], connector: Connector | null, now: number): Promise<boolean> {
  const recentSync = !!h.checkedAt && now - h.checkedAt.getTime() < RECHECK_FALLBACK_MS;
  if (!connector) return recentSync;
  const item = { externalId: h.externalId, title: h.title, url: h.url, mime: h.mime, meta: { ...(h.blobKey ? { blobKey: h.blobKey } : {}) } };
  const checks = await Promise.all(principals.map(async (p) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ok = await Promise.race([
        connector.recheck(item, p.email, p.groupKeys),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("recheck timeout")), RECHECK_TIMEOUT_MS);
        }),
      ]);
      return ok === null ? recentSync : !!ok;
    } catch (err) {
      ctx.log.warn({ err: String(err), documentId: h.documentId }, "knowledge live re-check failed");
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }));
  return checks.every(Boolean);
}

/**
 * Which of `docIds` every principal can open right now (both keys in SQL, plus the live re-check for confidential+).
 * Used for verified answers and conflicts, whose text derives from the cited documents.
 */
export async function visibleDocuments(ctx: Ctx, principals: Principal[], spaces: SpaceAccess[], docIds: string[], channel?: AnswerChannel): Promise<Set<string>> {
  const ids = [...new Set(docIds)].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!ids.length || !spaces.length) return new Set();
  const where = visibleFilter(principals, spaces.map((s) => s.id), { orgWideOnly: isOrgWideOnlyChannel(channel) });
  const rows = await ctx.db.execute<{ id: string; classification: string; space_id: string; title: string; url: string | null; external_id: string; mime: string | null;
    blob_key: string | null; source_id: string; checked_at: string | Date | null }>(sql`
    select distinct d.id, d.classification, d.space_id, d.title, d.url, d.external_id, d.mime, d.blob_key, d.source_id, d.checked_at
    from chunks c join documents d on d.id = c.document_id where ${where} and d.id = any(${uuidArray(ids)})`);
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const out = new Set<string>();
  const needRecheck: Hit[] = [];
  const now = ctx.clock.now();
  for (const r of rows) {
    const sp = byId.get(r.space_id)!;
    const cls = effectiveClassification(r.classification, sp.classification);
    if (isOrgWideOnlyChannel(channel) && classificationRank(cls) > 1) continue;
    if (classificationRank(cls) >= 2) {
      needRecheck.push({ documentId: r.id, sourceId: r.source_id, externalId: r.external_id, title: r.title, url: r.url, mime: r.mime, blobKey: r.blob_key,
        checkedAt: r.checked_at ? new Date(r.checked_at) : null } as Hit);
    } else {
      out.add(r.id);
    }
  }
  if (needRecheck.length) {
    const decided = await recheckDocuments(ctx, needRecheck, principals, now);
    for (const h of needRecheck) {
      if (decided.get(h.documentId)) out.add(h.documentId);
    }
  }
  return out;
}

export const queryHash = (q: string) => sha256(q.trim().toLowerCase()).slice(0, 32);

export async function auditRetrieval(ctx: Ctx, e: {
  principal: Principal; actor: string; action: string; query: string; documentIds: string[]; channel?: string; onBehalfOf?: string | null; meta?: Record<string, unknown>;
}) {
  await writeAudit(ctx.db, {
    userId: e.principal.userId, orgId: e.principal.orgId, actor: e.actor, action: e.action, onBehalfOf: e.onBehalfOf ?? null,
    meta: { queryHash: queryHash(e.query), documentIds: [...new Set(e.documentIds)], channel: e.channel ?? null, ...e.meta },
  });
}

export const snippet = (t: string, n = 320) => (t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, "")}…` : t);

export function toResult(h: Hit): SearchResult {
  return {
    chunkId: h.chunkId, documentId: h.documentId, title: h.title, url: h.url, snippet: snippet(h.text), space: h.spaceName, spaceId: h.spaceId,
    owner: h.ownerName, updatedAt: h.updatedAt?.toISOString() ?? null, classification: h.classification, score: Number(h.score.toFixed(5)),
  };
}

export async function search(ctx: Ctx, o: RetrieveOpts & { actor: string; onBehalfOf?: string | null; action?: string }): Promise<{ results: SearchResult[] }> {
  const { hits } = await retrieve(ctx, o);
  await auditRetrieval(ctx, {
    principal: o.principals[0]!, actor: o.actor, action: o.action ?? "knowledge.search", query: o.query, documentIds: hits.map((h) => h.documentId),
    channel: o.channel, onBehalfOf: o.onBehalfOf, meta: { results: hits.length, chunkIds: hits.map((h) => h.chunkId) },
  });
  return { results: hits.map(toResult) };
}
