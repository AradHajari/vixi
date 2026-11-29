// Vixi AI School edition (docs/education/CONTRACT.md §2.6): classes in school orgs, class spaces (knowledge, two-key ACL),
// school policy defaults + locks, guardians and their weekly digest, under-13 safety, admin overview numbers.
import {
  type ClassPolicy, effectiveClassPolicy, type EduSafety, type GuardianDigest, type GuardianLink, hasPermission, lockedViolations,
  type PolicyLocks, type Role, type SchoolAuditEntry, type SchoolClassRow, type SchoolOverview, type SchoolPerson, type SchoolPolicy,
  schoolPolicyFrom, type SchoolPolicyPatch, mergeSchoolPolicy,
} from "@hermes/protocol";
import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import {
  audit, blobs, classes, classMaterials, classMembers, documents, eduStudentFlags, groupMembers, groups, guardianLinks, memberships, orgs,
  sources, spaceMembers, spaces, streaks, users,
} from "../../db/schema";
import { randomToken, sha256 } from "../../lib/crypto";
import { conflict, forbidden, HttpError, notFound } from "../../lib/errors";
import { activeMembership, type OrgRow } from "../../lib/org";
import { writeAudit } from "../audit";
import { kdeps } from "../knowledge/deps";
import { auditRetrieval, retrieve } from "../knowledge/search";
import { markDeleted } from "../knowledge/ingest";
import { resolvePrincipal } from "../knowledge/acl";
import type { ClassRow } from "./access";
import { appOrigin } from "./deps";
import { selfUnder13 } from "./profile";

type Db = Ctx["db"];
const now = (ctx: Ctx) => new Date(ctx.clock.now());
const DAY = 86_400_000;
export const GUARDIAN_TOKEN_TTL_MS = 7 * DAY;
export const DIGEST_EVERY_MS = 7 * DAY;
/** Material types the class space can index (text is extracted by services/knowledge/extract.ts). */
const INDEXABLE = new Set(["application/pdf", "text/plain", "text/markdown", "text/html", "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);

// ── membership + policy ─────────────────────────────────────────────────────
export interface SchoolMember { org: OrgRow; role: Role }
/** The caller's active membership when its org is a school. */
export async function schoolMembership(db: Db, userId: string): Promise<SchoolMember | null> {
  const m = await activeMembership(db, userId);
  return m && m.org.kind === "school" ? { org: m.org, role: m.membership.role as Role } : null;
}
export const schoolPolicyOf = (org: Pick<OrgRow, "settings">) => schoolPolicyFrom(org.settings);

/** School policy per org id (only live school orgs). */
export async function schoolPolicies(db: Db, orgIds: Array<string | null | undefined>): Promise<Map<string, SchoolPolicy>> {
  const ids = [...new Set(orgIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const rows = await db.select({ id: orgs.id, settings: orgs.settings }).from(orgs).where(and(inArray(orgs.id, ids), eq(orgs.kind, "school"), isNull(orgs.deletedAt)));
  return new Map(rows.map((r) => [r.id, schoolPolicyOf(r)]));
}
export async function classSchoolPolicy(db: Db, cls: Pick<ClassRow, "orgId">): Promise<SchoolPolicy | null> {
  return cls.orgId ? (await schoolPolicies(db, [cls.orgId])).get(cls.orgId) ?? null : null;
}
/** Class policy with the school's locks applied (+ which fields are locked). */
export function classPolicyView(cls: Pick<ClassRow, "policy">, school: SchoolPolicy | null): { policy: ClassPolicy; locks: PolicyLocks } {
  return effectiveClassPolicy(school, cls.policy);
}
/** Refuses a class/assignment policy change that loosens a school-locked field (403 `policy_locked`). */
export function assertNotLocked(school: SchoolPolicy | null, patch: Partial<ClassPolicy> | null | undefined) {
  const bad = patch ? lockedViolations(school, patch) : [];
  if (bad.length) throw new HttpError(403, "policy_locked", `Your school locked ${bad.join(", ")}; a class can only be stricter there.`, { fields: bad });
}

export async function updateSchoolPolicy(ctx: Ctx, org: OrgRow, actor: { userId: string; actor: string }, patch: SchoolPolicyPatch): Promise<SchoolPolicy> {
  const cur = schoolPolicyOf(org);
  const next = mergeSchoolPolicy(cur, patch);
  const changed: string[] = [];
  for (const [k, v] of Object.entries(next) as Array<[keyof SchoolPolicy, unknown]>) {
    const before = cur[k];
    if (v && typeof v === "object") {
      for (const [kk, vv] of Object.entries(v)) if ((before as Record<string, unknown>)[kk] !== vv) changed.push(`${k}.${kk}`);
    } else if (before !== v) changed.push(k);
  }
  await ctx.db.update(orgs).set({ settings: sql`coalesce(${orgs.settings}, '{}'::jsonb) || jsonb_build_object('edu', ${JSON.stringify(next)}::jsonb)` })
    .where(eq(orgs.id, org.id));
  if (changed.length) {
    await writeAudit(ctx.db, { userId: actor.userId, orgId: org.id, actor: actor.actor, action: "edu.school.policy", target: org.id, meta: { changed, policy: next } });
  }
  return next;
}

// ── class spaces ─────────────────────────────────────────────────────────────
/**
 * The class space (kind 'class') and the org group mirroring its roster; created on first use for classes in a school
 * org. Group = reader (students, TAs, teacher), class owner = space owner. Idempotent.
 */
export async function ensureClassSpace(ctx: Ctx, cls: ClassRow): Promise<{ spaceId: string; groupId: string } | null> {
  if (!cls.orgId) return null;
  if (cls.spaceId && cls.groupId) return { spaceId: cls.spaceId, groupId: cls.groupId };
  const t = now(ctx);
  const out = await ctx.db.transaction(async (tx) => {
    const [c] = await tx.select().from(classes).where(eq(classes.id, cls.id)).for("update");
    if (!c?.orgId) return null;
    let groupId = c.groupId;
    if (!groupId) {
      const ext = `edu-class:${c.id}`;
      const [have] = await tx.select({ id: groups.id }).from(groups).where(and(eq(groups.orgId, c.orgId), eq(groups.externalId, ext)));
      groupId = have?.id ?? (await tx.insert(groups).values({ orgId: c.orgId, name: `${c.name.slice(0, 80)} · class ${c.id.slice(0, 8)}`, externalId: ext, createdAt: t }).returning())[0]!.id;
    }
    let spaceId = c.spaceId;
    if (!spaceId) {
      const [sp] = await tx.insert(spaces).values({
        orgId: c.orgId, kind: "class", name: c.name, description: `Class materials for ${c.name}.`, ownerId: c.ownerId,
        classification: "internal", discoverable: false, createdAt: t,
      }).returning();
      spaceId = sp!.id;
      await tx.insert(spaceMembers).values([
        { spaceId, principalType: "group", principalId: groupId, role: "reader" },
        { spaceId, principalType: "user", principalId: c.ownerId, role: "owner" },
      ]).onConflictDoNothing();
    }
    await tx.update(classes).set({ spaceId, groupId }).where(eq(classes.id, c.id));
    return { spaceId, groupId };
  });
  if (out) {
    cls.spaceId = out.spaceId; cls.groupId = out.groupId;
    await syncClassGroup(ctx, cls.id);
  }
  return out;
}

/** Makes the class group = the class's active members who are active members of the class's org. */
export async function syncClassGroup(ctx: Ctx, classId: string): Promise<number> {
  const [cls] = await ctx.db.select().from(classes).where(eq(classes.id, classId));
  if (!cls?.groupId || !cls.orgId) return 0;
  const want = (await ctx.db.select({ userId: classMembers.userId }).from(classMembers)
    .innerJoin(memberships, and(eq(memberships.userId, classMembers.userId), eq(memberships.orgId, cls.orgId), eq(memberships.status, "active")))
    .where(and(eq(classMembers.classId, classId), eq(classMembers.status, "active")))).map((r) => r.userId);
  await ctx.db.transaction(async (tx) => {
    const have = (await tx.select({ userId: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, cls.groupId!))).map((r) => r.userId);
    const drop = have.filter((u) => !want.includes(u));
    const add = want.filter((u) => !have.includes(u));
    if (drop.length) await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, cls.groupId!), inArray(groupMembers.userId, drop)));
    if (add.length) await tx.insert(groupMembers).values(add.map((userId) => ({ groupId: cls.groupId!, userId }))).onConflictDoNothing();
  });
  return want.length;
}

/** Roster change hook: mirror into the class group and audit it (school classes only). */
export async function rosterChanged(ctx: Ctx, cls: Pick<ClassRow, "id" | "orgId">, change: { action: "edu.roster.add" | "edu.roster.remove"; userIds: string[]; by: string | null; actor: string; via?: string }) {
  if (!cls.orgId || !change.userIds.length) return;
  await syncClassGroup(ctx, cls.id);
  await writeAudit(ctx.db, { userId: change.by, orgId: cls.orgId, actor: change.actor, action: change.action, target: cls.id, meta: { userIds: change.userIds, via: change.via ?? null } });
}

type MaterialRow = typeof classMaterials.$inferSelect;
/**
 * Publishing a file material in a school class indexes it into the class space: the file is copied to a knowledge
 * blob key (so deleting the knowledge document never touches the class file), a documents row is upserted under the
 * space's upload source and the ingest job runs. Returns the updated material.
 */
export async function indexMaterial(ctx: Ctx, m: MaterialRow, actorId: string): Promise<MaterialRow> {
  const [cls] = await ctx.db.select().from(classes).where(eq(classes.id, m.classId));
  if (!cls?.orgId || !m.published || m.kind !== "file" || !m.ref.startsWith("edu/")) return m;
  const space = await ensureClassSpace(ctx, cls);
  if (!space) return m;
  const [bl] = await ctx.db.select().from(blobs).where(eq(blobs.key, m.ref));
  if (!bl || !INDEXABLE.has(bl.mime)) return m;
  const obj = await ctx.blobs.get(m.ref);
  if (!obj) return m;
  const t = now(ctx);
  let [src] = await ctx.db.select().from(sources).where(and(eq(sources.spaceId, space.spaceId), eq(sources.provider, "upload")));
  if (!src) [src] = await ctx.db.insert(sources).values({ orgId: cls.orgId, spaceId: space.spaceId, provider: "upload", createdBy: actorId, createdAt: t }).returning();
  const blobKey = `knowledge/${cls.orgId}/${space.spaceId}/${m.id}`;
  await kdeps(ctx).blobs.putBlob(blobKey, new Uint8Array(obj.body), bl.mime);
  const [owner] = await ctx.db.select({ email: users.email }).from(users).where(eq(users.id, cls.ownerId));
  const values = { title: m.title, mime: bl.mime, ownerEmail: owner?.email ?? null, ownerId: cls.ownerId, classification: "internal" as const, blobKey, updatedAtSource: t, deletedAt: null };
  const [doc] = await ctx.db.insert(documents).values({ orgId: cls.orgId, sourceId: src!.id, spaceId: space.spaceId, externalId: m.id, ...values, createdAt: t })
    .onConflictDoUpdate({ target: [documents.sourceId, documents.externalId], set: { ...values, contentHash: null } }).returning({ id: documents.id });
  const [row] = await ctx.db.update(classMaterials).set({ sourceId: src!.id, documentId: doc!.id }).where(eq(classMaterials.id, m.id)).returning();
  await kdeps(ctx).queue.add({ name: "ingest", documentId: doc!.id });
  return row!;
}
/** Unpublishing (or deleting) removes the material's chunks and the knowledge copy of the file. */
export async function unindexMaterial(ctx: Ctx, m: MaterialRow): Promise<MaterialRow> {
  if (!m.documentId) return m;
  await markDeleted(ctx, { documentId: m.documentId }, now(ctx));
  const [row] = await ctx.db.update(classMaterials).set({ documentId: null }).where(eq(classMaterials.id, m.id)).returning();
  return row!;
}

/**
 * `/internal/edu/search` with a classId for a school class: enterprise knowledge retrieval over the class space only.
 * Both keys apply in SQL (space membership via the class group, source ACL = the space audience). null when the class
 * has no space or the caller is not an active member of its org (callers fall back to study_chunks).
 */
export async function searchClassSpace(ctx: Ctx, cls: ClassRow, userId: string, query: string, k: number) {
  if (!cls.orgId) return null;
  const space = cls.spaceId ? { spaceId: cls.spaceId } : await ensureClassSpace(ctx, cls);
  if (!space) return null;
  const p = await resolvePrincipal(ctx.db, userId, cls.orgId);
  if (!p) return null;
  const { hits } = await retrieve(ctx, { principals: [p], query, spaceIds: [space.spaceId], limit: k, channel: "agent" });
  await auditRetrieval(ctx, { principal: p, actor: "instance", action: "edu.search", query, documentIds: hits.map((h) => h.documentId), channel: "agent", meta: { classId: cls.id, results: hits.length } });
  return hits.map((h) => ({ text: h.text, sourceId: h.documentId, page: null as number | null, score: h.score, title: h.title }));
}

// ── safety ───────────────────────────────────────────────────────────────────
export async function eduSafety(ctx: Ctx, userId: string): Promise<EduSafety> {
  const s = await schoolMembership(ctx.db, userId);
  // Under 13 if the school says so or the person said so on their own profile (the stricter answer wins).
  const self = await selfUnder13(ctx, userId);
  if (!s) return { schoolId: null, under13: self, contentFilter: self, browsing: !self };
  const [f] = await ctx.db.select({ under13: eduStudentFlags.under13 }).from(eduStudentFlags)
    .where(and(eq(eduStudentFlags.orgId, s.org.id), eq(eduStudentFlags.userId, userId)));
  const under13 = !!f?.under13 || self;
  const policy = schoolPolicyOf(s.org);
  return { schoolId: s.org.id, under13, contentFilter: under13 || (policy.contentFilter && s.role === "student"), browsing: !under13 };
}
export async function setUnder13(ctx: Ctx, org: OrgRow, by: string, userId: string, under13: boolean) {
  const [m] = await ctx.db.select().from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.userId, userId)));
  if (!m || m.role !== "student") throw notFound("Student not found");
  const t = now(ctx);
  await ctx.db.insert(eduStudentFlags).values({ orgId: org.id, userId, under13, updatedBy: by, updatedAt: t, createdAt: t })
    .onConflictDoUpdate({ target: [eduStudentFlags.orgId, eduStudentFlags.userId], set: { under13, updatedBy: by, updatedAt: t } });
  await writeAudit(ctx.db, { userId: by, orgId: org.id, actor: `user:${by}`, action: "edu.school.student.under13", target: userId, meta: { under13 } });
}

// ── overview + lists ─────────────────────────────────────────────────────────
const n = (v: unknown) => Number(v ?? 0);
/** Estimated study minutes: card review time + 1 min per quiz answer + 2 min per tutor turn. */
const minutesSql = (userFilter: ReturnType<typeof sql>, since: Date) => sql`
  select coalesce((select sum(duration_ms) from review_log where reviewed_at >= ${since.toISOString()}::timestamptz and user_id in (${userFilter})), 0)::float8 / 60000
    + coalesce((select count(*) from edu_events where at >= ${since.toISOString()}::timestamptz and kind = 'quiz_answer' and user_id in (${userFilter})), 0)
    + 2 * coalesce((select count(*) from edu_events where at >= ${since.toISOString()}::timestamptz and kind = 'tutor_turn' and user_id in (${userFilter})), 0) as minutes`;

export async function schoolOverview(ctx: Ctx, org: OrgRow, role: Role): Promise<SchoolOverview> {
  const t = ctx.clock.now();
  const week = new Date(t - 7 * DAY), month = new Date(t - 30 * DAY);
  const members = sql`select user_id from memberships where org_id = ${org.id} and status = 'active'`;
  const [c] = await ctx.db.execute<Record<string, number>>(sql`select
    (select count(*) from classes where org_id = ${org.id} and archived_at is null)::int as classes,
    (select count(*) from memberships where org_id = ${org.id} and status = 'active' and role = 'teacher')::int as teachers,
    (select count(*) from memberships where org_id = ${org.id} and status = 'active' and role = 'student')::int as students,
    (select count(*) from guardian_links where org_id = ${org.id} and verified_at is not null)::int as guardians,
    (select count(*) from memberships where org_id = ${org.id} and status = 'active' and role in ('owner','admin','school_admin'))::int as admins,
    (select count(*) from edu_student_flags where org_id = ${org.id} and under13)::int as under13`);
  const [u] = await ctx.db.execute<Record<string, unknown>>(sql`select
    (select count(distinct user_id) from edu_events where at >= ${week.toISOString()}::timestamptz and user_id in (${members}))::int as weekly_active,
    (select count(*) from submissions s join assignments a on a.id = s.assignment_id join classes c on c.id = a.class_id
      where c.org_id = ${org.id} and s.submitted_at >= ${week.toISOString()}::timestamptz)::int as submissions7d,
    (select percentile_cont(0.5) within group (order by extract(epoch from (s.released_at - s.submitted_at)) / 3600)
      from submissions s join assignments a on a.id = s.assignment_id join classes c on c.id = a.class_id
      where c.org_id = ${org.id} and s.released_at >= ${month.toISOString()}::timestamptz and s.submitted_at is not null)::float8 as turnaround`);
  const [mins] = await ctx.db.execute<{ minutes: number }>(minutesSql(members, week));
  const byTool = await ctx.db.execute<{ tool: string; count: number }>(sql`select kind as tool, count(*)::int as count from edu_events
    where at >= ${week.toISOString()}::timestamptz and user_id in (${members}) group by kind order by count desc`);
  const dailyRows = await ctx.db.execute<{ day: string; active: number }>(sql`select to_char(date_trunc('day', at at time zone 'UTC'), 'YYYY-MM-DD') as day,
    count(distinct user_id)::int as active from edu_events where at >= ${new Date(t - 6 * DAY - (t % DAY)).toISOString()}::timestamptz and user_id in (${members}) group by 1`);
  const daily = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(t - (6 - i) * DAY).toISOString().slice(0, 10);
    return { day, active: n(dailyRows.find((r) => r.day === day)?.active) };
  });
  const policy = schoolPolicyOf(org);
  const [l] = await ctx.db.execute<{ classroom: number; canvas: number }>(sql`select
    count(*) filter (where lms->>'provider' = 'classroom')::int as classroom, count(*) filter (where lms->>'provider' = 'canvas')::int as canvas
    from classes where org_id = ${org.id} and archived_at is null`);
  return {
    org: { id: org.id, name: org.name, slug: org.slug, kind: org.kind }, role,
    counts: { classes: n(c?.classes), teachers: n(c?.teachers), students: n(c?.students), guardians: n(c?.guardians), admins: n(c?.admins), under13: n(c?.under13) },
    usage: {
      weeklyActive: n(u?.weekly_active), studyMinutes: Math.round(n(mins?.minutes)),
      gradingTurnaroundHours: u?.turnaround == null ? null : Math.round(Number(u.turnaround) * 10) / 10,
      submissions7d: n(u?.submissions7d), byTool: byTool.map((r) => ({ tool: r.tool, count: n(r.count) })), daily,
    },
    policy,
    lms: {
      classroom: { domain: policy.lms.classroomDomain, linkedClasses: n(l?.classroom) },
      canvas: { host: policy.lms.canvasHost, keyConfigured: !!policy.lms.canvasClientId, linkedClasses: n(l?.canvas) },
    },
  };
}

export async function schoolClasses(ctx: Ctx, org: OrgRow): Promise<SchoolClassRow[]> {
  const rows = await ctx.db.select({ c: classes, name: users.name, email: users.email }).from(classes).leftJoin(users, eq(users.id, classes.ownerId))
    .where(eq(classes.orgId, org.id)).orderBy(classes.name);
  if (!rows.length) return [];
  const counts = await ctx.db.execute<{ id: string; students: number; assignments: number }>(sql`select c.id,
    (select count(*)::int from class_members m where m.class_id = c.id and m.role = 'student' and m.status = 'active') as students,
    (select count(*)::int from assignments a where a.class_id = c.id) as assignments
    from classes c where c.org_id = ${org.id}`);
  const school = schoolPolicyOf(org);
  const out: SchoolClassRow[] = [];
  for (const r of rows) {
    if (!r.c.spaceId && !r.c.archivedAt) await ensureClassSpace(ctx, r.c).catch((err: unknown) => ctx.log.warn({ err: String(err), classId: r.c.id }, "class space"));
    const k = counts.find((x) => x.id === r.c.id);
    const v = classPolicyView(r.c, school);
    out.push({
      id: r.c.id, name: r.c.name, subject: r.c.subject, gradeLevel: r.c.gradeLevel, section: r.c.section, color: r.c.color,
      teacher: r.name ? { id: r.c.ownerId, name: r.name, email: r.email! } : null, students: n(k?.students), assignments: n(k?.assignments),
      spaceId: r.c.spaceId, policy: v.policy, locks: v.locks, lms: r.c.lms?.provider ?? null, archived: !!r.c.archivedAt, createdAt: r.c.createdAt.toISOString(),
    });
  }
  return out;
}

export async function schoolPeople(ctx: Ctx, org: OrgRow, kind: "teachers" | "students", q?: string): Promise<SchoolPerson[]> {
  const roles = kind === "teachers" ? ["teacher"] : ["student"];
  const like = q?.trim() ? `%${q.trim().toLowerCase().replace(/[%_\\]/g, "\\$&")}%` : null;
  const rows = await ctx.db.execute<{ user_id: string; name: string; email: string; role: string; status: string; classes: number; last_active: Date | string | null; under13: boolean | null; guardians: number }>(sql`
    select m.user_id, u.name, u.email, m.role, m.status,
      (select count(*)::int from class_members cm join classes c on c.id = cm.class_id
        where cm.user_id = m.user_id and cm.status = 'active' and c.org_id = ${org.id} and c.archived_at is null
          and cm.role ${kind === "teachers" ? sql`in ('teacher','ta')` : sql`= 'student'`}) as classes,
      (select max(at) from edu_events e where e.user_id = m.user_id) as last_active,
      (select under13 from edu_student_flags f where f.org_id = ${org.id} and f.user_id = m.user_id) as under13,
      (select count(*)::int from guardian_links g where g.student_user_id = m.user_id and g.org_id = ${org.id}) as guardians
    from memberships m join users u on u.id = m.user_id
    where m.org_id = ${org.id} and u.kind = 'person' and m.status <> 'suspended' and m.role = any(${`{${roles.join(",")}}`}::text[])
      ${like ? sql`and (lower(u.name) like ${like} or lower(u.email) like ${like})` : sql``}
    order by u.name limit 500`);
  return rows.map((r) => ({
    userId: r.user_id, name: r.name, email: r.email, role: r.role, status: r.status, classes: n(r.classes),
    lastActiveAt: r.last_active ? new Date(r.last_active).toISOString() : null,
    ...(kind === "students" ? { under13: !!r.under13, guardians: n(r.guardians) } : {}),
  }));
}

export async function schoolAudit(ctx: Ctx, org: OrgRow, limit: number): Promise<SchoolAuditEntry[]> {
  const rows = await ctx.db.select({ a: audit, name: users.name }).from(audit).leftJoin(users, eq(users.id, audit.userId))
    .where(and(eq(audit.orgId, org.id), sql`${audit.action} like 'edu.%'`)).orderBy(desc(audit.id)).limit(Math.min(Math.max(limit, 1), 200));
  return rows.map(({ a, name }) => ({
    id: String(a.id), action: a.action, actor: a.actor, actorName: name ?? null, target: a.target, meta: (a.meta as Record<string, unknown> | null) ?? {}, at: a.at.toISOString(),
  }));
}

export async function schoolExport(ctx: Ctx, org: OrgRow) {
  return {
    exportedAt: now(ctx).toISOString(), org: { id: org.id, name: org.name, slug: org.slug, kind: org.kind }, policy: schoolPolicyOf(org),
    classes: await schoolClasses(ctx, org), teachers: await schoolPeople(ctx, org, "teachers"), students: await schoolPeople(ctx, org, "students"),
    guardians: await listGuardians(ctx, org),
  };
}

// ── guardians ────────────────────────────────────────────────────────────────
type LinkRow = typeof guardianLinks.$inferSelect;
const linkDto = (g: LinkRow, studentName: string): GuardianLink => ({
  id: g.id, studentId: g.studentUserId, studentName, guardianEmail: g.guardianEmail, guardianUserId: g.guardianUserId,
  status: g.verifiedAt ? "verified" : "invited", verifiedAt: g.verifiedAt?.toISOString() ?? null, lastDigestAt: g.lastDigestAt?.toISOString() ?? null,
  createdAt: g.createdAt.toISOString(),
});
export async function listGuardians(ctx: Ctx, org: OrgRow): Promise<GuardianLink[]> {
  const rows = await ctx.db.select({ g: guardianLinks, name: users.name }).from(guardianLinks).innerJoin(users, eq(users.id, guardianLinks.studentUserId))
    .where(eq(guardianLinks.orgId, org.id)).orderBy(users.name);
  return rows.map((r) => linkDto(r.g, r.name));
}
async function orgLink(ctx: Ctx, org: OrgRow, id: string) {
  const [r] = await ctx.db.select({ g: guardianLinks, name: users.name }).from(guardianLinks).innerJoin(users, eq(users.id, guardianLinks.studentUserId))
    .where(and(eq(guardianLinks.id, id), eq(guardianLinks.orgId, org.id)));
  if (!r) throw notFound("Guardian link not found");
  return r;
}
async function sendGuardianInvite(ctx: Ctx, org: OrgRow, link: LinkRow, studentName: string, token: string) {
  const url = `${appOrigin(ctx.env)}/app/learn/guardian?token=${encodeURIComponent(token)}`;
  const notice = {
    kind: "guardian_invite", subject: `${org.name}: weekly Vixi AI summaries for ${studentName}`,
    text: `${org.name} invited you to receive a weekly summary of ${studentName}'s schoolwork on Vixi AI: work that's due, feedback their teachers released, and study time.\n\nConfirm with the email address this was sent to: ${url}\n\nThe link expires in 7 days. If you weren't expecting this, ignore it.`,
    url, idempotencyKey: `guardian-invite:${link.id}:${sha256(token).slice(0, 12)}`,
  };
  if (ctx.email.sendNotice) await ctx.email.sendNotice(link.guardianEmail, notice);
  else ctx.log.info({ kind: notice.kind, linkId: link.id }, "guardian invite (no email transport; dry run)");
}
export async function inviteGuardian(ctx: Ctx, org: OrgRow, by: string, studentId: string, email: string): Promise<GuardianLink> {
  if (!schoolPolicyOf(org).guardiansEnabled) throw conflict("Turn on guardian summaries in Policies first");
  const [s] = await ctx.db.select({ name: users.name, role: memberships.role }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, org.id), eq(memberships.userId, studentId), eq(memberships.status, "active")));
  if (!s || s.role !== "student") throw notFound("Student not found");
  const addr = email.trim().toLowerCase();
  const token = randomToken(32);
  const t = now(ctx);
  const [existing] = await ctx.db.select().from(guardianLinks).where(and(eq(guardianLinks.studentUserId, studentId), sql`lower(${guardianLinks.guardianEmail}) = ${addr}`));
  if (existing?.verifiedAt) return linkDto(existing, s.name);
  const fields = { orgId: org.id, tokenHash: sha256(token), tokenExpiresAt: new Date(t.getTime() + GUARDIAN_TOKEN_TTL_MS), createdBy: by };
  const [link] = existing
    ? await ctx.db.update(guardianLinks).set(fields).where(eq(guardianLinks.id, existing.id)).returning()
    : await ctx.db.insert(guardianLinks).values({ guardianEmail: addr, studentUserId: studentId, ...fields, createdAt: t }).returning();
  await sendGuardianInvite(ctx, org, link!, s.name, token);
  await writeAudit(ctx.db, { userId: by, orgId: org.id, actor: `user:${by}`, action: "edu.school.guardian.invite", target: link!.id, meta: { studentId } });
  return linkDto(link!, s.name);
}
export async function resendGuardian(ctx: Ctx, org: OrgRow, by: string, id: string): Promise<GuardianLink> {
  const r = await orgLink(ctx, org, id);
  if (r.g.verifiedAt) throw conflict("Already confirmed");
  return inviteGuardian(ctx, org, by, r.g.studentUserId, r.g.guardianEmail);
}
export async function removeGuardian(ctx: Ctx, org: OrgRow, by: string, id: string) {
  const r = await orgLink(ctx, org, id);
  await ctx.db.delete(guardianLinks).where(eq(guardianLinks.id, r.g.id));
  await writeAudit(ctx.db, { userId: by, orgId: org.id, actor: `user:${by}`, action: "edu.school.guardian.remove", target: r.g.id, meta: { studentId: r.g.studentUserId } });
}
/**
 * The guardian opens the emailed link while signed in with that address: the link is verified, and a person who is
 * in no org joins the school as a free `guardian` (read-only: no class, space or knowledge access beyond summaries).
 */
export async function verifyGuardian(ctx: Ctx, user: { id: string; email: string }, token: string): Promise<GuardianLink> {
  const [g] = await ctx.db.select().from(guardianLinks).where(eq(guardianLinks.tokenHash, sha256(token)));
  if (!g || !g.tokenExpiresAt || g.tokenExpiresAt.getTime() < ctx.clock.now()) throw notFound("This link is invalid or has expired");
  if (g.guardianEmail.toLowerCase() !== user.email.toLowerCase()) throw forbidden("This link was sent to a different email address");
  const t = now(ctx);
  const [link] = await ctx.db.update(guardianLinks).set({ verifiedAt: t, guardianUserId: user.id, tokenHash: null, tokenExpiresAt: null }).where(eq(guardianLinks.id, g.id)).returning();
  if (g.orgId && !(await activeMembership(ctx.db, user.id))) {
    const [any] = await ctx.db.select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, user.id)).limit(1);
    if (!any) {
      await ctx.db.insert(memberships).values({ orgId: g.orgId, userId: user.id, role: "guardian", status: "active", createdAt: t }).onConflictDoNothing();
      await ctx.db.update(users).set({ orgId: g.orgId }).where(eq(users.id, user.id));
      await ctx.orchestrator.refreshInstance(user.id);
    }
  }
  if (g.orgId) await writeAudit(ctx.db, { userId: user.id, orgId: g.orgId, actor: `user:${user.id}`, action: "edu.school.guardian.verify", target: g.id, meta: { studentId: g.studentUserId } });
  const [s] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, g.studentUserId));
  return linkDto(link!, s?.name ?? "");
}

/** Due work, released feedback and study streak for one student over the last week (school classes only). */
export async function buildGuardianDigest(ctx: Ctx, link: Pick<LinkRow, "studentUserId" | "orgId">): Promise<GuardianDigest> {
  const t = ctx.clock.now();
  const week = new Date(t - 7 * DAY), ahead = new Date(t + 7 * DAY);
  const [student] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, link.studentUserId));
  const [org] = link.orgId ? await ctx.db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, link.orgId)) : [];
  const inOrg = link.orgId ? sql`c.org_id = ${link.orgId}` : sql`true`;
  const due = await ctx.db.execute<{ id: string; title: string; class_name: string; due_at: Date | string | null; status: string | null }>(sql`
    select a.id, a.title, c.name as class_name, a.due_at, s.status from assignments a join classes c on c.id = a.class_id
      join class_members m on m.class_id = c.id and m.user_id = ${link.studentUserId} and m.status = 'active' and m.role = 'student'
      left join submissions s on s.assignment_id = a.id and s.student_id = ${link.studentUserId}
    where ${inOrg} and a.status = 'published' and c.archived_at is null
      and (a.due_at is null or a.due_at <= ${ahead.toISOString()}::timestamptz) and (a.due_at is null or a.due_at >= ${week.toISOString()}::timestamptz or coalesce(s.status, 'missing') = 'missing')
      and coalesce(s.status, 'missing') in ('missing', 'returned')
    order by a.due_at asc nulls last limit 20`);
  const released = await ctx.db.execute<{ id: string; title: string; class_name: string; total: number | null; points: number; released_at: Date | string }>(sql`
    select a.id, a.title, c.name as class_name, s.total, a.points, s.released_at from submissions s join assignments a on a.id = s.assignment_id
      join classes c on c.id = a.class_id
    where ${inOrg} and s.student_id = ${link.studentUserId} and s.status in ('released', 'returned') and s.released_at >= ${week.toISOString()}::timestamptz
    order by s.released_at desc limit 20`);
  const [st] = await ctx.db.select().from(streaks).where(eq(streaks.userId, link.studentUserId));
  const [mins] = await ctx.db.execute<{ minutes: number }>(minutesSql(sql`select ${link.studentUserId}::uuid`, week));
  return {
    studentId: link.studentUserId, studentName: student?.name ?? "", schoolName: org?.name ?? "", weekOf: week.toISOString().slice(0, 10),
    due: due.map((r) => ({ assignmentId: r.id, title: r.title, className: r.class_name, dueAt: r.due_at ? new Date(r.due_at).toISOString() : null, status: r.status ?? "missing" })),
    released: released.map((r) => ({ assignmentId: r.id, title: r.title, className: r.class_name, total: r.total == null ? null : Number(r.total), points: Number(r.points), releasedAt: new Date(r.released_at).toISOString() })),
    streak: { current: st?.current ?? 0, best: st?.best ?? 0 }, studyMinutes: Math.round(n(mins?.minutes)),
  };
}
export function digestText(d: GuardianDigest): string {
  const lines = [`Week of ${d.weekOf}: ${d.studentName}${d.schoolName ? ` at ${d.schoolName}` : ""}`, ""];
  lines.push(d.due.length ? "Due or missing:" : "Nothing due this week.");
  for (const x of d.due) lines.push(`- ${x.title} (${x.className})${x.dueAt ? `, due ${x.dueAt.slice(0, 10)}` : ""}${x.status === "missing" ? "" : `: ${x.status}`}`);
  lines.push("");
  lines.push(d.released.length ? "Feedback released:" : "No new feedback released.");
  for (const x of d.released) lines.push(`- ${x.title} (${x.className}): ${x.total ?? "–"} / ${x.points}`);
  lines.push("", `Study streak: ${d.streak.current} day${d.streak.current === 1 ? "" : "s"} (best ${d.streak.best}). About ${d.studyMinutes} minutes of study this week.`);
  return lines.join("\n");
}
export async function guardianSummaries(ctx: Ctx, guardianUserId: string): Promise<GuardianDigest[]> {
  const rows = await ctx.db.select({ g: guardianLinks, settings: orgs.settings }).from(guardianLinks).leftJoin(orgs, eq(orgs.id, guardianLinks.orgId))
    .where(and(eq(guardianLinks.guardianUserId, guardianUserId), sql`${guardianLinks.verifiedAt} is not null`));
  const out: GuardianDigest[] = [];
  for (const r of rows) if (!r.g.orgId || schoolPolicyFrom(r.settings).guardiansEnabled) out.push(await buildGuardianDigest(ctx, r.g));
  return out;
}
export async function guardianDigestPreview(ctx: Ctx, org: OrgRow, id: string) {
  const r = await orgLink(ctx, org, id);
  return buildGuardianDigest(ctx, r.g);
}

/**
 * Cron (hourly from startJobs; reaper pattern): every verified guardian of a school with summaries on gets one digest
 * per 7 days through the email transport (LogTransport = dry run that logs no body). Also applies the school's data
 * retention to learning events. Returns what was sent.
 */
export async function runGuardianDigests(ctx: Ctx): Promise<{ sent: number; dryRun: boolean; purged: number }> {
  const t = ctx.clock.now();
  const schools = await ctx.db.select().from(orgs).where(and(eq(orgs.kind, "school"), isNull(orgs.deletedAt)));
  let sent = 0, purged = 0;
  const dryRun = !ctx.email.sendNotice || ctx.email.name === "log";
  for (const org of schools) {
    const policy = schoolPolicyOf(org);
    const cut = new Date(t - policy.retentionDays * DAY);
    // An organization under legal hold keeps everything: retention is suspended until the hold is lifted.
    if (!org.legalHold) {
      const del = await ctx.db.execute(sql`delete from edu_events where at < ${cut.toISOString()}::timestamptz and (class_id in (select id from classes where org_id = ${org.id})
        or user_id in (select user_id from memberships where org_id = ${org.id} and role = 'student'))`);
      purged += Number((del as unknown as { count?: number }).count ?? 0);
    }
    if (!policy.guardiansEnabled) continue;
    const links = await ctx.db.select().from(guardianLinks).where(and(eq(guardianLinks.orgId, org.id), sql`${guardianLinks.verifiedAt} is not null`,
      or(isNull(guardianLinks.lastDigestAt), lte(guardianLinks.lastDigestAt, new Date(t - DIGEST_EVERY_MS + 3_600_000)))));
    for (const g of links) {
      try {
        const d = await buildGuardianDigest(ctx, g);
        const notice = { kind: "guardian_digest", subject: `${d.studentName}'s week at ${org.name}`, text: digestText(d), url: `${appOrigin(ctx.env)}/app/learn/guardian`, idempotencyKey: `guardian-digest:${g.id}:${d.weekOf}` };
        if (ctx.email.sendNotice) await ctx.email.sendNotice(g.guardianEmail, notice);
        else ctx.log.info({ kind: notice.kind, linkId: g.id }, "guardian digest (no email transport; dry run)");
        await ctx.db.update(guardianLinks).set({ lastDigestAt: new Date(t) }).where(eq(guardianLinks.id, g.id));
        await writeAudit(ctx.db, { userId: null, orgId: org.id, actor: "system:digest", action: "edu.guardian.digest", target: g.id, meta: { studentId: g.studentUserId, due: d.due.length, released: d.released.length, dryRun } });
        sent++;
      } catch (err) { ctx.log.warn({ err: String(err), linkId: g.id }, "guardian digest failed"); }
    }
  }
  return { sent, dryRun, purged };
}

/**
 * School guardians are read-only (contract §2.6: summaries only). They can't join a class by code or keep study
 * objects in Learn; every other school role (and anyone outside a school) can.
 */
export async function assertNotGuardianOnly(db: Db, userId: string) {
  const s = await schoolMembership(db, userId);
  if (s && !hasPermission(s.role, "edu.study")) throw forbidden("Guardian accounts can only see the guardian summary");
}

// ── who may use classes ──────────────────────────────────────────────────────
// EDU_CLASSES_ENABLED is the "everyone" switch. With it off, classes are Vixi AI for schools: members of a school org
// (sales-provisioned by a platform admin) create classes, and a school's classes are joinable by code. Pure, so the
// routes and the agent's feature flag agree and the rules are testable without a database.

/** May this user create classes? */
export function canUseClasses(o: { envOn: boolean; school: SchoolMember | null }): boolean {
  return o.envOn || !!o.school;
}

/** May this class be joined (code), get a new code or take invites? A school's class yes; a personal class only when on. */
export function canJoinClass(o: { envOn: boolean; cls: Pick<ClassRow, "orgId"> }): boolean {
  return o.envOn || !!o.cls.orgId;
}

/**
 * A school class's code only works for people the school brought in: members of the school org, or someone the class
 * already invited (a class_members row that is not removed). Outsiders get 403 with plain-language copy. Personal
 * classes (no org) keep the open code flow. Pure so it is testable without a database.
 */
export function canJoinWithCode(o: { cls: Pick<ClassRow, "orgId">; isOrgMember: boolean; memberStatus?: string | null }): boolean {
  if (!o.cls.orgId) return true;
  return o.isOrgMember || (!!o.memberStatus && o.memberStatus !== "removed");
}
export const SCHOOL_INVITE_ONLY_MESSAGE = "This class belongs to a school, and only people the school has added can join it. Ask your teacher or school admin to add your account, then try the code again.";

/** May this user create a school org themselves? Platform admins, or (staging QA) EDU_SCHOOL_SELF_SERVE_EMAILS. */
export function canSelfServeSchool(o: { envOn: boolean; isAdmin: boolean; email: string; selfServe?: RegExp }): boolean {
  return o.envOn || o.isAdmin || !!o.selfServe?.test(o.email);
}

/** Teachers (and admins) of a school may create classes there; students and guardians may not. */
export function assertCanCreateClass(s: SchoolMember) {
  if (!hasPermission(s.role, "edu.class.create")) throw forbidden("Only teachers and school admins can create classes in your school");
}
