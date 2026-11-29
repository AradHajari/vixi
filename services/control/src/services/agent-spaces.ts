// AI teammates and Spaces (CONTRACT §1.3): assigning a Space to a teammate is the grant. `agents.space_ids` stays the
// narrowing list (acl.ts `agentSpaceIds`), and every assigned non-company Space also holds one reader row for the agent
// user, so the teammate holds the space key (and, after the space-acl refresh, the upload documents' source key).
// Company Spaces need no row: the org row already covers the agent. Every writer (create, patch, retire, Space member
// edits) goes through this module so the two never drift, and only Spaces both the caller and the teammate's owner can
// read may be assigned (no privilege escalation through a teammate).
// An empty space_ids means "no narrowing" (org-wide Spaces), so when the server itself takes a teammate's last assigned
// Space away it sets agents.spaces_none ("reads no Spaces") rather than widening it; only a manager's own spaceIds clears it.
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Db } from "../db";
import { agents, spaceMembers, spaces } from "../db/schema";
import { HttpError, invalid } from "../lib/errors";
import { canManageSpace, resolvePrincipal, spacesFor } from "./knowledge/acl";
import { kdeps } from "./knowledge/deps";

type Q = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
const uniq = (ids: readonly string[]) => [...new Set(ids)];

/** Ids of `ids` that `userId` (a person in the org) holds the space key for. */
export async function readableSpaceIds(db: Q, orgId: string, userId: string, ids?: readonly string[]): Promise<string[]> {
  const p = await resolvePrincipal(db, userId, orgId);
  if (!p) return [];
  const mine = (await spacesFor(db, p)).map((s) => s.id);
  return ids ? uniq(ids).filter((id) => mine.includes(id)) : mine;
}

/**
 * Throws unless every id may be given to a teammate owned by `ownerId`, assigned by `callerId`:
 *   unknown → 400, personal → 400, not readable by both caller and owner → 403 (details.spaceIds = the missing ones),
 *   Restricted → the caller must also be an editor or owner of it.
 */
export async function assignableSpaces(db: Q, orgId: string, callerId: string, ownerId: string, ids: readonly string[]) {
  const want = uniq(ids);
  if (!want.length) return;
  const rows = await db.select().from(spaces).where(and(eq(spaces.orgId, orgId), inArray(spaces.id, want)));
  if (rows.length !== want.length) throw invalid("Unknown Space");
  if (rows.some((s) => s.kind === "personal")) throw invalid("A personal Space can't be shared with a teammate");
  const caller = await resolvePrincipal(db, callerId, orgId);
  const byCaller = caller ? (await spacesFor(db, caller)).map((s) => s.id) : [];
  const byOwner = ownerId === callerId ? byCaller : await readableSpaceIds(db, orgId, ownerId);
  const missing: string[] = [];
  for (const s of rows) {
    const ok = byCaller.includes(s.id) && byOwner.includes(s.id) && (s.kind !== "restricted" || (caller !== null && await canManageSpace(db, caller, s, "editor")));
    if (!ok) missing.push(s.id);
  }
  if (missing.length) {
    throw new HttpError(403, "forbidden", "You can only give a teammate Spaces that you and its owner can read", { spaceIds: missing });
  }
}

/**
 * Makes the agent's reader rows match `next` (was `prev`): inserts rows for added non-company Spaces, deletes the
 * agent's rows for removed ones. Returns the Space ids whose audience changed (queue `space-acl` for them after commit).
 */
export async function syncAgentSpaces(tx: Q, agentUserId: string, orgId: string, next: readonly string[], prev: readonly string[]): Promise<string[]> {
  const added = uniq(next).filter((id) => !prev.includes(id));
  const removed = uniq(prev).filter((id) => !next.includes(id));
  const changed: string[] = [];
  if (added.length) {
    const grant = await tx.select({ id: spaces.id }).from(spaces)
      .where(and(eq(spaces.orgId, orgId), inArray(spaces.id, added), sql`${spaces.kind} not in ('company', 'personal')`));
    if (grant.length) {
      const ins = await tx.insert(spaceMembers).values(grant.map((s) => ({ spaceId: s.id, principalType: "user" as const, principalId: agentUserId, role: "reader" as const })))
        .onConflictDoNothing().returning({ spaceId: spaceMembers.spaceId });
      changed.push(...ins.map((r) => r.spaceId));
    }
  }
  if (removed.length) {
    const del = await tx.delete(spaceMembers).where(and(inArray(spaceMembers.spaceId, removed), eq(spaceMembers.principalType, "user"), eq(spaceMembers.principalId, agentUserId)))
      .returning({ spaceId: spaceMembers.spaceId });
    changed.push(...del.map((r) => r.spaceId));
  }
  return uniq(changed);
}

/** After a Space's member list was replaced: drop it from the space_ids of every teammate whose row was removed. */
export async function unassignRemovedAgents(tx: Q, spaceId: string, removedUserIds: readonly string[]) {
  if (!removedUserIds.length) return [];
  const rows = await tx.update(agents).set({
    spaceIds: sql`array_remove(${agents.spaceIds}, ${spaceId}::uuid)`,
    spacesNone: sql`${agents.spacesNone} or cardinality(array_remove(${agents.spaceIds}, ${spaceId}::uuid)) = 0`,
  })
    .where(and(inArray(agents.userId, uniq(removedUserIds)), sql`${spaceId}::uuid = any(${agents.spaceIds})`)).returning({ id: agents.userId });
  return rows.map((r) => r.id);
}

/**
 * A teammate is never wider than its owner: for the live teammates owned by `ownerId` (offboarding) or assigned
 * `spaceId` (that Space's members changed), drops every assigned Space the owner can no longer read, from space_ids and
 * the reader rows. Dropping the last one leaves the teammate with no Spaces (spaces_none), never the org-wide ones. Returns the Space ids whose audience changed (queue `space-acl` for them after commit).
 */
export async function trimAgentSpaces(tx: Q, orgId: string, which: { ownerId: string } | { spaceId: string }): Promise<string[]> {
  const rows = await tx.select({ userId: agents.userId, ownerId: agents.ownerId, spaceIds: agents.spaceIds }).from(agents)
    .where(and(eq(agents.orgId, orgId), ne(agents.stage, "retired"),
      "ownerId" in which ? eq(agents.ownerId, which.ownerId) : sql`${which.spaceId}::uuid = any(${agents.spaceIds})`));
  const changed: string[] = [];
  for (const a of rows) {
    if (!a.spaceIds.length) continue;
    const keep = await readableSpaceIds(tx, orgId, a.ownerId, a.spaceIds);
    if (keep.length === uniq(a.spaceIds).length) continue;
    await tx.update(agents).set({ spaceIds: keep, ...(keep.length ? {} : { spacesNone: true }) }).where(eq(agents.userId, a.userId));
    changed.push(...await syncAgentSpaces(tx, a.userId, orgId, keep, a.spaceIds));
  }
  return uniq(changed);
}

/** Re-stamps the upload documents of each changed Space with its audience (de-duplicated per Space by the queue). */
export async function refreshSpaceAcls(ctx: Ctx, spaceIds: readonly string[]) {
  for (const spaceId of uniq(spaceIds)) {
    await kdeps(ctx).queue.add({ name: "space-acl", spaceId }).catch((err: unknown) => ctx.log.warn({ err: String(err), spaceId }, "space-acl enqueue failed"));
  }
}
