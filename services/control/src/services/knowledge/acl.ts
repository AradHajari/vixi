// Principals, the two keys (CONTRACT §1.2) and source-identity → org mapping.
//
// Source key: acl_public_in_org (not for guests) OR u = any(acl_users) OR acl_groups && G.
// Space key:  the space is in spacesFor(P): a space where P (u, a group in G, or the org — not for guests) is a member,
//             or P's own personal space.
// Both are applied in SQL (sourceKeySql + the spaces array). Several principals (an agent acting for a person, the
// members of a private channel) must ALL hold both keys.
import { hasPermission, type Role } from "@hermes/protocol";
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "../../db";
import { groups, memberships, orgs, spaceMembers, spaces, users } from "../../db/schema";
import { HttpError, invalid } from "../../lib/errors";

type Q = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface Principal {
  userId: string; orgId: string; email: string; name: string; kind: "person" | "agent"; role: Role;
  /** Direct groups plus their ancestors (membership of a nested group counts for its parents). */
  groups: string[];
  /** Lowercased external ids and names of those groups (to match source ACL identities in live re-checks). */
  groupKeys: string[];
  guest: boolean;
  /** AI teammates: agents.space_ids narrows (never widens) the Spaces it holds the space key for; null = no limit,
   *  [] = no Spaces at all (agents.spaces_none). */
  agentSpaceIds: string[] | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/** A uuid[] parameter (drizzle expands JS arrays into lists, so pass a validated array literal). */
export function uuidArray(ids: readonly string[]): SQL {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error("not a uuid");
  return sql`${`{${ids.join(",")}}`}::uuid[]`;
}

/** The user's active membership in a live org, with groups. null when not an active member. */
export async function resolvePrincipal(db: Q, userId: string, orgId?: string): Promise<Principal | null> {
  const rows = await db.select({ u: users, m: memberships }).from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId)).innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), sql`${orgs.deletedAt} is null`, ...(orgId ? [eq(memberships.orgId, orgId)] : [])))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const g = await db.execute<{ id: string; external_id: string | null; name: string }>(sql`
    with recursive mine as (
      select g.id, g.parent_id from groups g join group_members gm on gm.group_id = g.id
       where gm.user_id = ${userId} and g.org_id = ${r.m.orgId}
      union
      select p.id, p.parent_id from groups p join mine on p.id = mine.parent_id
    ) select distinct g.id, g.external_id, g.name from mine join groups g on g.id = mine.id`);
  const role = r.m.role as Role;
  let agentSpaceIds: string[] | null = null;
  if (r.u.kind === "agent") {
    const [a] = await db.execute<{ space_ids: string[] | null; spaces_none: boolean }>(sql`select space_ids, spaces_none from agents where user_id = ${userId}`);
    if (a?.spaces_none) agentSpaceIds = [];
    else if (a?.space_ids?.length) agentSpaceIds = a.space_ids;
  }
  return {
    userId, orgId: r.m.orgId, email: r.u.email.toLowerCase(), name: r.u.name, kind: r.u.kind, role,
    groups: g.map((x) => x.id), groupKeys: g.flatMap((x) => [x.name.toLowerCase(), ...(x.external_id ? [x.external_id.toLowerCase()] : [])]),
    // Guardians (Vixi AI School) are treated like guests: no org-wide Spaces or acl_public_in_org, only what names them.
    guest: role === "guest" || role === "guardian", agentSpaceIds,
  };
}

export async function requirePrincipal(db: Q, userId: string, orgId: string): Promise<Principal> {
  const p = await resolvePrincipal(db, userId, orgId);
  if (!p) throw new HttpError(403, "forbidden", "Not an active member of this organization");
  if (!hasPermission(p.role, "knowledge.ask")) throw new HttpError(403, "forbidden", "Your role can't use company knowledge");
  return p;
}

/** SQL: the source key for one principal over a table alias with acl_users / acl_groups / acl_public_in_org. */
export function sourceKeySql(alias: string, p: Principal): SQL {
  const a = sql.raw(alias);
  const pub = p.guest ? sql`false` : sql`${a}.acl_public_in_org`;
  return sql`(${pub} or ${p.userId}::uuid = any(${a}.acl_users) or ${a}.acl_groups && ${uuidArray(p.groups)})`;
}

export interface SpaceAccess {
  id: string; name: string; kind: string; classification: string; discoverable: boolean; ownerId: string | null; description: string | null;
  createdAt: Date; role: "reader" | "editor" | "owner"; viaGroup: boolean; orgWide: boolean;
}

/** spacesFor(P): every space P holds the space key for, with P's best role. */
export async function spacesFor(db: Q, p: Principal): Promise<SpaceAccess[]> {
  const G = uuidArray(p.groups);
  const rows = await db.execute<{
    id: string; name: string; kind: string; classification: string; discoverable: boolean; owner_id: string | null; description: string | null;
    created_at: Date | string; rank: number | null; via_group: boolean; org_wide: boolean;
  }>(sql`
    select s.id, s.name, s.kind, s.classification, s.discoverable, s.owner_id, s.description, s.created_at,
      greatest(
        case when s.kind = 'personal' and s.owner_id = ${p.userId} then 3 end,
        (select max(case m.role when 'owner' then 3 when 'editor' then 2 else 1 end) from space_members m
          where m.space_id = s.id and ((m.principal_type = 'user' and m.principal_id = ${p.userId})
            or (m.principal_type = 'group' and m.principal_id = any(${G}))
            or (m.principal_type = 'org' and m.principal_id = ${p.orgId} and not ${p.guest})))
      ) as rank,
      exists (select 1 from space_members m where m.space_id = s.id and m.principal_type = 'group' and m.principal_id = any(${G})) as via_group,
      exists (select 1 from space_members m where m.space_id = s.id and m.principal_type = 'org' and m.principal_id = s.org_id) as org_wide
    from spaces s
    where s.org_id = ${p.orgId}
      and ((s.kind = 'personal' and s.owner_id = ${p.userId}) or (s.kind <> 'personal' and exists (
        select 1 from space_members m where m.space_id = s.id and ((m.principal_type = 'user' and m.principal_id = ${p.userId})
          or (m.principal_type = 'group' and m.principal_id = any(${G}))
          or (m.principal_type = 'org' and m.principal_id = ${p.orgId} and not ${p.guest})))))
    order by s.kind, s.name`);
  return rows.filter((r) => r.rank && (!p.agentSpaceIds || p.agentSpaceIds.includes(r.id))).map((r) => ({
    id: r.id, name: r.name, kind: r.kind, classification: r.classification, discoverable: r.discoverable, ownerId: r.owner_id,
    description: r.description, createdAt: new Date(r.created_at), role: (["reader", "reader", "editor", "owner"] as const)[r.rank!]!,
    viaGroup: r.via_group, orgWide: r.org_wide,
  }));
}

/** Spaces every principal can use (intersection), narrowed to `requested` when given. */
export async function commonSpaces(db: Q, ps: Principal[], requested?: string[]): Promise<SpaceAccess[]> {
  let acc: SpaceAccess[] | null = null;
  for (const p of ps) {
    const mine = await spacesFor(db, p);
    acc = acc ? acc.filter((s) => mine.some((m) => m.id === s.id)) : mine;
  }
  const out = acc ?? [];
  return requested?.length ? out.filter((s) => requested.includes(s.id)) : out;
}

export async function spaceRole(db: Q, p: Principal, spaceId: string) {
  return (await spacesFor(db, p)).find((s) => s.id === spaceId)?.role ?? null;
}

/** Can P manage this space's settings, members and sources? Space owners; admins for non-personal, non-restricted spaces
 * (Restricted Spaces are "named people only": an admin has to be added by an owner like anyone else). */
export async function canManageSpace(db: Q, p: Principal, space: typeof spaces.$inferSelect, need: "owner" | "editor" = "owner") {
  if (space.orgId !== p.orgId) return false;
  const role = await spaceRole(db, p, space.id);
  if (role === "owner" || (need === "editor" && role === "editor")) return true;
  return space.kind !== "personal" && space.kind !== "restricted" && hasPermission(p.role, "org.manage");
}

// ---- source identities → org users / groups
export interface SourceAcl {
  publicInOrg: boolean;
  /** Emails. */
  users: string[];
  /** Group identities (email, external id or name). */
  groups: string[];
  /** Already-resolved org ids (uploads: the space audience). */
  userIds?: string[];
  groupIds?: string[];
}
export interface MappedAcl { users: string[]; groups: string[]; publicInOrg: boolean; unresolved: string[] }

export class AclMapper {
  private emails = new Map<string, string>();
  private groupKeys = new Map<string, string>();
  private userIds = new Set<string>();
  private groupIds = new Set<string>();
  private loaded = false;
  constructor(private db: Q, private orgId: string) {}
  async load() {
    if (this.loaded) return this;
    const us = await this.db.select({ id: users.id, email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, this.orgId), sql`${memberships.status} <> 'suspended'`));
    for (const u of us) { this.emails.set(u.email.toLowerCase(), u.id); this.userIds.add(u.id); }
    const gs = await this.db.select({ id: groups.id, name: groups.name, externalId: groups.externalId }).from(groups).where(eq(groups.orgId, this.orgId));
    for (const g of gs) {
      this.groupIds.add(g.id);
      this.groupKeys.set(g.name.toLowerCase(), g.id);
      if (g.externalId) this.groupKeys.set(g.externalId.toLowerCase(), g.id);
    }
    this.loaded = true;
    return this;
  }
  userId(email: string | null | undefined) { return email ? this.emails.get(email.toLowerCase()) ?? null : null; }
  map(acl: SourceAcl): MappedAcl {
    const u = new Set<string>();
    const g = new Set<string>();
    const unresolved: string[] = [];
    for (const e of acl.users) { const id = this.emails.get(e.toLowerCase()); if (id) u.add(id); else unresolved.push(e); }
    for (const k of acl.groups) {
      const key = k.toLowerCase();
      const id = this.groupKeys.get(key) ?? this.groupKeys.get(key.split("@")[0]!);
      if (id) g.add(id); else unresolved.push(k);
    }
    for (const id of acl.userIds ?? []) if (this.userIds.has(id)) u.add(id);
    for (const id of acl.groupIds ?? []) if (this.groupIds.has(id)) g.add(id);
    return { users: [...u].sort(), groups: [...g].sort(), publicInOrg: acl.publicInOrg, unresolved };
  }
}

/** JS mirror of the source key, for a live ACL fetched from the source. */
export function aclAllows(acl: SourceAcl, p: Principal): boolean {
  if (acl.publicInOrg && !p.guest) return true;
  if (acl.users.some((e) => e.toLowerCase() === p.email)) return true;
  if ((acl.userIds ?? []).includes(p.userId)) return true;
  if ((acl.groupIds ?? []).some((g) => p.groups.includes(g))) return true;
  return acl.groups.some((g) => { const k = g.toLowerCase(); return p.groupKeys.includes(k) || p.groupKeys.includes(k.split("@")[0]!); });
}

/** The audience of a space as a source ACL (uploads inherit it). */
export async function spaceAudience(db: Q, spaceId: string): Promise<SourceAcl> {
  const [s] = await db.select().from(spaces).where(eq(spaces.id, spaceId));
  if (!s) throw invalid("Unknown space");
  const ms = await db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, spaceId));
  const userIds = ms.filter((m) => m.principalType === "user" && m.principalId).map((m) => m.principalId!);
  if (s.kind === "personal" && s.ownerId) userIds.push(s.ownerId);
  return {
    publicInOrg: ms.some((m) => m.principalType === "org" && m.principalId === s.orgId),
    users: [], groups: [], userIds: [...new Set(userIds)], groupIds: ms.filter((m) => m.principalType === "group" && m.principalId).map((m) => m.principalId!),
  };
}
