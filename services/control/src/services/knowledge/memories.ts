// Team / org / agent memories with compartments (E1.6, CONTRACT §1.2 "Memories").
//   agent: scope_id = the agent (or person) whose working memory it is; acl_users = {the person it was learned from}.
//          Learned in a DM between agent X and user A → acl_users = {A}: recall for B (or X alone) never sees it.
//   team:  scope_id = acl_groups = {team group}; the author must be in it.
//   org:   acl_public_in_org (never visible to guests).
// Recall is checked against the requester's keys (the person the agent acts for), not the agent's.
// Handoff on offboarding: team work memories stay with the team, personal ones are deleted.
import { hasPermission, type Memory } from "@hermes/protocol";
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { memories, sources, spaces } from "../../db/schema";
import { forbidden, invalid, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { enforceDlp } from "../dlp";
import { type Principal, spacesFor, uuidArray } from "./acl";
import { kdeps } from "./deps";
import { toVector } from "./embed";
import { deleteSource } from "./ingest";
import { queryHash, tsQuery, visibleDocuments } from "./search";

type MemoryRow = typeof memories.$inferSelect;
const dto = (m: MemoryRow, score?: number): Memory => ({ id: m.id, scope: m.scope, scopeId: m.scopeId, text: m.text, createdAt: m.createdAt.toISOString(), ...(score !== undefined ? { score } : {}) });

export interface RememberInput {
  actor: Principal; requester: Principal; text: string; scope: "agent" | "team" | "org"; teamId?: string; sourceDocumentIds?: string[];
  runRef?: unknown; actorLabel: string;
}

export async function remember(ctx: Ctx, i: RememberInput): Promise<MemoryRow> {
  const { actor, requester } = i;
  if ((actor.guest || requester.guest) && i.scope !== "agent") throw forbidden("Guests can only keep their own memories");
  if (/(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abpr]-[A-Za-z0-9-]{10,}/.test(i.text)) {
    throw invalid("That looks like a secret. Keep secrets in the vault, not in memory.");
  }
  // Personal (agent-scope) memories stay between the person and their own teammate; shared ones are policy-checked.
  const text = i.scope === "agent" ? i.text : await enforceDlp(ctx.db, { orgId: actor.orgId, userId: actor.userId, actor: i.actorLabel, target: "memory", where: "memory.remember" }, i.text);
  let aclUsers: string[] = [];
  let aclGroups: string[] = [];
  let pub = false;
  let scopeId: string;
  if (i.scope === "agent") { scopeId = actor.userId; aclUsers = [requester.userId]; }
  else if (i.scope === "org") { scopeId = actor.orgId; pub = true; }
  else {
    const common = actor.groups.filter((g) => requester.groups.includes(g));
    const team = i.teamId ?? common[0];
    if (!team || !common.includes(team)) throw invalid(i.teamId ? "You can only save team memories to a team you're in" : "You're not in a team yet; save it for yourself or the whole org");
    scopeId = team; aclGroups = [team];
  }
  const docIds = [...new Set(i.sourceDocumentIds ?? [])];
  if (docIds.length) {
    const ok = await visibleDocuments(ctx, [requester], await spacesFor(ctx.db, requester), docIds);
    if (docIds.some((d) => !ok.has(d))) throw forbidden("You can only remember things from documents you can open");
    if (i.scope !== "agent") {
      // A memory inherits the most restrictive access of its sources: refuse anything that would widen it.
      const rows = await ctx.db.execute<{ id: string; pub: boolean; groups: string[]; org_wide: boolean; team_space: boolean }>(sql`
        select d.id, d.acl_public_in_org as pub, d.acl_groups as groups,
          exists (select 1 from space_members m where m.space_id = d.space_id and m.principal_type = 'org') as org_wide,
          exists (select 1 from space_members m where m.space_id = d.space_id and m.principal_type = 'group' and m.principal_id = ${scopeId}::uuid) as team_space
        from documents d where d.id = any(${uuidArray(docIds)})`);
      const widens = rows.some((r) => i.scope === "org" ? !(r.pub && r.org_wide) : !((r.pub || r.groups.includes(scopeId)) && (r.org_wide || r.team_space)));
      if (widens) throw forbidden(`Some sources aren't open to the whole ${i.scope === "org" ? "organization" : "team"}; save it to your own memory instead`);
    }
  }
  const [emb] = await kdeps(ctx).embedder.embed([text], "document");
  const [m] = await ctx.db.insert(memories).values({
    orgId: actor.orgId, scope: i.scope, scopeId, text, embedding: emb!, aclUsers, aclGroups, aclPublicInOrg: pub, createdBy: actor.userId,
    sourceRefs: { runRef: i.runRef ?? null, onBehalfOf: requester.userId !== actor.userId ? requester.userId : null, documentIds: docIds },
    createdAt: new Date(ctx.clock.now()),
  }).returning();
  await writeAudit(ctx.db, {
    userId: actor.userId, orgId: actor.orgId, actor: i.actorLabel, action: "knowledge.memory.remember", target: m!.id,
    onBehalfOf: requester.userId !== actor.userId ? requester.userId : null, meta: { scope: i.scope, scopeId },
  });
  return m!;
}

/** `aboutMe`: a person listing their own memories also sees agent memories learned from them (acl_users = {them}). */
function visibleSql(actor: Principal, requester: Principal, aboutMe = false) {
  const pub = requester.guest ? sql`false` : sql`m.acl_public_in_org`;
  const own = aboutMe ? sql`or m.acl_users = array[${requester.userId}::uuid]` : sql``;
  return sql`m.org_id = ${requester.orgId} and m.deleted_at is null
    and (m.scope <> 'agent' or m.scope_id = ${actor.userId}::uuid ${own})
    and (${pub} or ${requester.userId}::uuid = any(m.acl_users) or m.acl_groups && ${uuidArray(requester.groups)})`;
}

export async function recall(ctx: Ctx, o: { actor: Principal; requester: Principal; query: string; limit?: number; actorLabel: string }): Promise<Memory[]> {
  const [qv] = await kdeps(ctx).embedder.embed([o.query], "query");
  const tsq = tsQuery(o.query);
  const rank = tsq ? sql`ts_rank_cd(m.tsv, to_tsquery('simple', ${tsq}))` : sql`0`;
  const rows = await ctx.db.execute<{ id: string; score: number }>(sql`
    select m.id, ((1 - (m.embedding <=> ${toVector(qv!)}::vector)) + 0.5 * ${rank})::float8 as score from memories m
    where ${visibleSql(o.actor, o.requester)} order by score desc limit ${o.limit ?? 8}`);
  const full = rows.length ? await ctx.db.select().from(memories).where(sql`${memories.id} = any(${uuidArray(rows.map((r) => r.id))})`) : [];
  const byId = new Map(full.map((m) => [m.id, m]));
  const out = rows.filter((r) => byId.has(r.id) && r.score > 0.05).map((r) => dto(byId.get(r.id)!, Number(r.score.toFixed(4))));
  await writeAudit(ctx.db, {
    userId: o.actor.userId, orgId: o.actor.orgId, actor: o.actorLabel, action: "knowledge.memory.recall",
    onBehalfOf: o.requester.userId !== o.actor.userId ? o.requester.userId : null, meta: { queryHash: queryHash(o.query), memoryIds: out.map((m) => m.id) },
  });
  return out;
}

export async function listMemories(ctx: Ctx, p: Principal): Promise<Memory[]> {
  const rows = await ctx.db.execute<{ id: string }>(sql`select m.id from memories m where ${visibleSql(p, p, true)} order by m.created_at desc limit 500`);
  if (!rows.length) return [];
  const full = await ctx.db.select().from(memories).where(sql`${memories.id} = any(${uuidArray(rows.map((r) => r.id))})`).orderBy(sql`${memories.createdAt} desc`);
  return full.map((m) => dto(m));
}

/** The author, the person an agent memory is about, a member of the team (team memories), or an admin. */
export async function deleteMemory(ctx: Ctx, p: Principal, id: string, actorLabel: string) {
  const [m] = await ctx.db.select().from(memories).where(and(eq(memories.id, id), eq(memories.orgId, p.orgId), sql`${memories.deletedAt} is null`));
  const visible = m && (await ctx.db.execute(sql`select 1 from memories m where m.id = ${id} and ${visibleSql(p, p, true)}`)).length > 0;
  if (!m || (!visible && m.createdBy !== p.userId)) throw notFound("Memory not found");
  const allowed = m.createdBy === p.userId || (m.scope === "agent" && m.aclUsers.length === 1 && m.aclUsers[0] === p.userId)
    || (m.scope === "team" && p.groups.includes(m.scopeId ?? "")) || hasPermission(p.role, "org.manage");
  if (!allowed) throw forbidden("You can't delete this memory");
  await ctx.db.update(memories).set({ deletedAt: new Date(ctx.clock.now()), text: "", embedding: null }).where(eq(memories.id, id));
  await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor: actorLabel, action: "knowledge.memory.delete", target: id, meta: { scope: m.scope } });
}

export interface HandoffResult { teamMemoriesMoved: number; orgMemoriesKept: number; personalMemoriesDeleted: number; sharedMemoriesDetached: number; personalSourcesDeleted: number }

/**
 * E1.6 offboarding handoff: the person's team-scoped work memories now belong to the team (author cleared, provenance
 * kept), org memories stay, personal memories (agent scope about or owned by them) are deleted, they're removed from
 * shared compartments, and their personal Space's sources are deleted.
 */
export async function handoffMemories(ctx: Ctx, orgId: string, userId: string): Promise<HandoffResult> {
  const at = new Date(ctx.clock.now()).toISOString();
  const r = await ctx.db.transaction(async (tx) => {
    const team = await tx.execute(sql`update memories set created_by = null,
        source_refs = source_refs || jsonb_build_object('handoffFrom', ${userId}::text, 'handoffAt', ${at}::text)
      where org_id = ${orgId} and scope = 'team' and created_by = ${userId} and deleted_at is null returning id`);
    const org = await tx.execute(sql`update memories set created_by = null,
        source_refs = source_refs || jsonb_build_object('handoffFrom', ${userId}::text, 'handoffAt', ${at}::text)
      where org_id = ${orgId} and scope = 'org' and created_by = ${userId} and deleted_at is null returning id`);
    const personal = await tx.execute(sql`delete from memories where org_id = ${orgId} and scope = 'agent'
      and (scope_id = ${userId} or acl_users = array[${userId}::uuid] or (created_by = ${userId} and cardinality(acl_users) <= 1)) returning id`);
    const shared = await tx.execute(sql`update memories set acl_users = array_remove(acl_users, ${userId}::uuid)
      where org_id = ${orgId} and ${userId}::uuid = any(acl_users) returning id`);
    return { teamMemoriesMoved: team.length, orgMemoriesKept: org.length, personalMemoriesDeleted: personal.length, sharedMemoriesDetached: shared.length };
  });
  const personalSources = await ctx.db.select({ id: sources.id }).from(sources).innerJoin(spaces, eq(spaces.id, sources.spaceId))
    .where(and(eq(spaces.orgId, orgId), eq(spaces.kind, "personal"), eq(spaces.ownerId, userId)));
  for (const s of personalSources) await deleteSource(ctx, s.id);
  // Documents they owned elsewhere stay (team knowledge); the owner link is kept for provenance.
  return { ...r, personalSourcesDeleted: personalSources.length };
}
