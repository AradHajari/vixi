// LMS link, sync and grade passback for classes (contract §2.5) on top of the adapters in services/lms.
// - link: a class ↔ one Classroom/Canvas course (classes.lms).
// - roster sync: LMS students matched by email to Vixi AI accounts become class members (class_members.lms_user_id);
//   everyone on the course is kept in lms_roster, so students without a Vixi AI account are roster-only entries.
// - coursework sync: LMS assignments become Vixi AI `written` assignments (assignments.lms, origin "lms").
// - submissions sync: attachments are downloaded into edu blobs (images normalized, PDFs rendered to page images)
//   and stored as submissions with source classroom|canvas, one per LMS submission (lms_submission_id).
// - publish {lms:true}: createCoursework in the LMS (origin "tavix": Classroom then allows grade passback).
// - release {lms:true}: grades (+ feedback comment where the LMS has one) are posted; Classroom grades are returned.
// Every sync kind and every passback is recorded in lms_sync_runs.
import type { LmsPassback, LmsPassbackResult, LmsProvider, LmsSyncKind, LmsSyncRun } from "@hermes/protocol";
import { and, asc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import {
  assignments, classes, classMembers, lmsLinks, lmsRoster, lmsSyncRuns, questionGrades, submissions, users,
} from "../../db/schema";
import { conflict, HttpError, notFound } from "../../lib/errors";
import {
  type LmsAdapter, LmsError, LmsNotConnected, LmsPassbackNotAllowed, type LmsSubmission, lmsStatus,
} from "../lms";
import type { ClassRow } from "./access";
import { publishAssignment } from "./classwork";
import { appOrigin } from "./deps";
import { assignmentQuestions, type AssignmentRow, type SubmissionRow } from "./grading";
import { putEduBlob, putRenderedPage, sniffMime } from "./media";
import { logEvent } from "./progress";
import { rosterChanged } from "./school";
import { redisKey } from "../../lib/redis";

/** The adapter for a user's provider; throws LmsNotConnected. Tests inject their own. */
export type LmsResolver = (userId: string, provider: LmsProvider) => Promise<LmsAdapter>;
export type ClassLmsRef = NonNullable<ClassRow["lms"]>;
export type AssignmentLmsRef = NonNullable<AssignmentRow["lms"]>;

/** Pages kept per imported submission (like a student upload). */
const MAX_PAGES = 60;
/** Feedback comment length posted to the LMS. */
const MAX_COMMENT = 4000;
const SYNC_LOCK_SEC = 900;

export const lmsId = (l: AssignmentLmsRef | null | undefined) => l?.courseWorkId ?? l?.assignmentId ?? null;
export const lmsRef = (provider: LmsProvider, id: string, extra: Partial<AssignmentLmsRef>): AssignmentLmsRef =>
  ({ provider, ...(provider === "classroom" ? { courseWorkId: id } : { assignmentId: id }), ...extra });

/** LmsError → the API error (also used by the global error handler). */
export function lmsHttpError(e: LmsError): HttpError {
  const name = e.provider === "classroom" ? "Google Classroom" : "Canvas";
  if (e instanceof LmsNotConnected) {
    return e.missingScopes.length
      ? new HttpError(409, "lms_missing_scopes", e.message, { provider: e.provider, missingScopes: e.missingScopes })
      : new HttpError(409, "lms_not_connected", e.message, { provider: e.provider });
  }
  if (e instanceof LmsPassbackNotAllowed) return new HttpError(409, "lms_passback_not_allowed", e.guidance, { provider: e.provider });
  switch (e.code) {
    case "auth": return new HttpError(409, "reauth_required", `${name} rejected the saved sign-in. Reconnect ${name} in Connections.`, { provider: e.provider });
    case "forbidden": return new HttpError(403, "forbidden", `${name}: ${e.message}`);
    case "not_found": return new HttpError(404, "not_found", `${name}: ${e.message}`);
    case "rate_limited": return new HttpError(429, "rate_limited", `${name} is rate limiting requests. Try again in a minute.`);
    case "invalid": return new HttpError(400, "invalid", `${name}: ${e.message}`);
    default: return new HttpError(502, "upstream_error", `${name}: ${e.message}`);
  }
}

/** Minimal HTML → text for Canvas descriptions and text entries (Classroom sends plain text). */
export function htmlToText(html: string): string {
  if (!/<[a-z!/]/i.test(html)) return html.trim();
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<li[^>]*>/gi, "- ").replace(/<\/(p|div|li|h\d|tr|ul|ol)>/gi, "\n")
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) => `[${text}](${href})`)
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ── runs ──────────────────────────────────────────────────────────────────────
type RunRow = typeof lmsSyncRuns.$inferSelect;
export const runDto = (r: RunRow): LmsSyncRun => ({
  id: r.id, kind: r.kind, status: r.status, counts: r.counts, error: r.error, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
});

/** Runs `fn` as one lms_sync_runs row: done with its counts, or failed with the error (rethrown when `rethrow`). */
async function recorded(ctx: Ctx, classId: string, kind: RunRow["kind"], fn: (counts: Record<string, number>) => Promise<void>, o: { rethrow?: boolean } = {}): Promise<RunRow> {
  const counts: Record<string, number> = {};
  const [run] = await ctx.db.insert(lmsSyncRuns).values({ classId, kind, status: "running", startedAt: new Date(ctx.clock.now()) }).returning();
  try {
    await fn(counts);
    const [done] = await ctx.db.update(lmsSyncRuns).set({ status: "done", counts, finishedAt: new Date(ctx.clock.now()) }).where(eq(lmsSyncRuns.id, run!.id)).returning();
    return done!;
  } catch (err) {
    const msg = err instanceof LmsError ? lmsHttpError(err).message : err instanceof HttpError ? err.message : "Sync failed";
    if (!(err instanceof LmsError || err instanceof HttpError)) ctx.log.error({ err: String(err), classId, kind }, "lms sync failed");
    const [failed] = await ctx.db.update(lmsSyncRuns).set({ status: "failed", counts, error: msg, finishedAt: new Date(ctx.clock.now()) }).where(eq(lmsSyncRuns.id, run!.id)).returning();
    if (o.rethrow) throw err;
    return failed!;
  }
}
const bump = (c: Record<string, number>, k: string, n = 1) => { c[k] = (c[k] ?? 0) + n; };

// ── link ──────────────────────────────────────────────────────────────────────
export async function linkClass(ctx: Ctx, cls: ClassRow, userId: string, b: { provider: LmsProvider; courseId: string }): Promise<ClassRow> {
  if (cls.lms && cls.lms.provider === b.provider && cls.lms.courseId === b.courseId) return cls;
  if (cls.lms) {
    const [used] = await ctx.db.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.classId, cls.id), sql`${assignments.lms} is not null`)).limit(1);
    if (used) throw conflict("This class already has assignments linked to another course. Create a new class for the other course.");
  }
  const adapter = await ctx.edu.lms(userId, b.provider);
  const course = (await adapter.courses()).find((c) => c.id === b.courseId);
  if (!course) throw notFound(`Course not found in ${b.provider === "classroom" ? "Google Classroom" : "Canvas"}`);
  const host = b.provider === "canvas" ? (await lmsStatus(ctx, userId)).canvas.host ?? undefined : undefined;
  const lms: ClassLmsRef = { provider: b.provider, courseId: course.id, ...(host ? { host } : {}), linkedAt: new Date(ctx.clock.now()).toISOString() };
  const [row] = await ctx.db.update(classes).set({ lms }).where(eq(classes.id, cls.id)).returning();
  if (cls.lms) {
    // Another course: its roster and student ids no longer apply.
    await ctx.db.delete(lmsRoster).where(eq(lmsRoster.classId, cls.id));
    await ctx.db.update(classMembers).set({ lmsUserId: null }).where(eq(classMembers.classId, cls.id));
  }
  return row!;
}

// ── sync ──────────────────────────────────────────────────────────────────────
const ORDER: LmsSyncKind[] = ["roster", "coursework", "submissions"];

/**
 * Runs the requested kinds in order (roster → coursework → submissions), one lms_sync_runs row each. A failing kind
 * is recorded and the next still runs; "not connected" stops everything (nothing could run).
 */
export async function syncClass(ctx: Ctx, cls: ClassRow, userId: string, kinds: LmsSyncKind[]): Promise<RunRow[]> {
  const link = cls.lms;
  if (!link) throw new HttpError(409, "not_linked", "Link this class to Google Classroom or Canvas first.");
  const adapter = await ctx.edu.lms(userId, link.provider);
  const lock = redisKey("edu", "lms", "sync", cls.id);
  if ((await ctx.redis.set(lock, "1", "EX", SYNC_LOCK_SEC, "NX")) !== "OK") throw new HttpError(409, "sync_running", "A sync for this class is already running.");
  try {
    const runs: RunRow[] = [];
    for (const kind of ORDER.filter((k) => kinds.includes(k))) {
      const fn = kind === "roster" ? syncRoster : kind === "coursework" ? syncCoursework : syncSubmissions;
      runs.push(await recorded(ctx, cls.id, kind, (counts) => fn(ctx, cls, link, adapter, userId, counts)));
    }
    return runs;
  } finally {
    await ctx.redis.del(lock).catch(() => {});
  }
}

/** Missing-work rows for a new student on the class's published assignments (what joining does). */
async function addMissingRows(ctx: Ctx, classId: string, studentId: string, name: string) {
  const open = await ctx.db.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.classId, classId), eq(assignments.status, "published")));
  if (!open.length) return;
  const have = new Set((await ctx.db.select({ a: submissions.assignmentId }).from(submissions)
    .where(and(inArray(submissions.assignmentId, open.map((a) => a.id)), eq(submissions.studentId, studentId)))).map((r) => r.a));
  const t = new Date(ctx.clock.now());
  const rows = open.filter((a) => !have.has(a.id)).map((a) => ({ assignmentId: a.id, studentId, studentName: name, status: "missing" as const, createdAt: t }));
  if (rows.length) await ctx.db.insert(submissions).values(rows);
}

async function syncRoster(ctx: Ctx, cls: ClassRow, link: ClassLmsRef, adapter: LmsAdapter, userId: string, counts: Record<string, number>) {
  const joined: string[] = [];
  const list = await adapter.roster(link.courseId);
  const t = new Date(ctx.clock.now());
  const emails = [...new Set(list.map((s) => s.email?.trim().toLowerCase()).filter((e): e is string => !!e))];
  const found = emails.length
    ? await ctx.db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(inArray(sql`lower(${users.email})`, emails))
    : [];
  const byEmail = new Map(found.map((u) => [u.email.toLowerCase(), u]));
  const members = new Map((await ctx.db.select().from(classMembers).where(eq(classMembers.classId, cls.id))).map((m) => [m.userId, m]));
  counts.total = list.length;
  for (const s of list) {
    const u = s.email ? byEmail.get(s.email.trim().toLowerCase()) : undefined;
    const entry = { provider: link.provider, email: s.email?.trim().toLowerCase() || null, name: s.name, userId: u?.id ?? null, updatedAt: t };
    await ctx.db.insert(lmsRoster).values({ classId: cls.id, lmsUserId: s.id, ...entry, createdAt: t })
      .onConflictDoUpdate({ target: [lmsRoster.classId, lmsRoster.lmsUserId], set: entry });
    if (!u) { bump(counts, "rosterOnly"); continue; }
    const m = members.get(u.id);
    if (m && m.role !== "student") { bump(counts, "staff"); continue; }
    if (m?.status === "removed") { bump(counts, "removed"); continue; } // the teacher removed them in Vixi AI: keep it
    if (m) {
      if (m.status !== "active" || m.lmsUserId !== s.id) {
        await ctx.db.update(classMembers).set({ status: "active", lmsUserId: s.id, joinedAt: m.joinedAt ?? t }).where(and(eq(classMembers.classId, cls.id), eq(classMembers.userId, u.id)));
      }
      if (m.status !== "active") { await addMissingRows(ctx, cls.id, u.id, u.name); joined.push(u.id); }
      bump(counts, m.status === "active" ? "matched" : "added");
    } else {
      await ctx.db.insert(classMembers).values({ classId: cls.id, userId: u.id, role: "student", status: "active", lmsUserId: s.id, joinedAt: t, createdAt: t });
      await addMissingRows(ctx, cls.id, u.id, u.name);
      joined.push(u.id);
      bump(counts, "added");
    }
    // The account's identity on this LMS (one per user, provider and Canvas host).
    const host = link.host ?? null;
    const [l] = await ctx.db.select().from(lmsLinks).where(and(eq(lmsLinks.userId, u.id), eq(lmsLinks.provider, link.provider), host ? eq(lmsLinks.host, host) : isNull(lmsLinks.host)));
    if (!l) await ctx.db.insert(lmsLinks).values({ userId: u.id, provider: link.provider, host, externalUserId: s.id, createdAt: t });
    else if (l.externalUserId !== s.id) await ctx.db.update(lmsLinks).set({ externalUserId: s.id }).where(eq(lmsLinks.id, l.id));
  }
  // Students who left the course: roster-only entries go; matched members stay in Vixi AI (the teacher decides).
  const ids = list.map((s) => s.id);
  const gone = await ctx.db.delete(lmsRoster).where(and(eq(lmsRoster.classId, cls.id), isNull(lmsRoster.userId), ids.length ? notInArray(lmsRoster.lmsUserId, ids) : sql`true`)).returning({ id: lmsRoster.id });
  if (gone.length) counts.dropped = gone.length;
  // School classes: mirror into the class group + audit (Vixi AI School, contract §2.6).
  await rosterChanged(ctx, cls, { action: "edu.roster.add", userIds: joined, by: userId, actor: `user:${userId}`, via: `lms:${link.provider}` });
}

async function syncCoursework(ctx: Ctx, cls: ClassRow, link: ClassLmsRef, adapter: LmsAdapter, userId: string, counts: Record<string, number>) {
  const list = await adapter.listCoursework(link.courseId);
  const rows = await ctx.db.select().from(assignments).where(eq(assignments.classId, cls.id));
  const byLms = new Map(rows.filter((a) => a.lms?.provider === link.provider).map((a) => [lmsId(a.lms), a]));
  counts.total = list.length;
  for (const cw of list) {
    const row = byLms.get(cw.id);
    const fields = {
      title: (cw.title.trim() || "Untitled assignment").slice(0, 200), instructionsMd: htmlToText(cw.description ?? "").slice(0, 40_000),
      points: cw.maxPoints ?? 0, dueAt: cw.dueAt ? new Date(cw.dueAt) : null,
    };
    if (row) {
      const ref = { ...row.lms!, passback: cw.passback, url: cw.url };
      // Assignments Vixi AI created keep their Vixi AI text (the LMS copy is derived from it).
      const same = row.lms!.origin === "tavix" || (row.title === fields.title && row.instructionsMd === fields.instructionsMd && row.points === fields.points && row.dueAt?.getTime() === fields.dueAt?.getTime());
      await ctx.db.update(assignments).set({ ...(same ? {} : fields), lms: ref }).where(eq(assignments.id, row.id));
      bump(counts, same ? "unchanged" : "updated");
      continue;
    }
    const [a] = await ctx.db.insert(assignments).values({
      classId: cls.id, createdBy: userId, kind: "written", status: "draft", ...fields,
      lms: lmsRef(link.provider, cw.id, { passback: cw.passback, url: cw.url, origin: "lms" }), createdAt: new Date(ctx.clock.now()),
    }).returning();
    // It is live in the LMS already: publish in Vixi AI too (missing-work rows, "assigned" events).
    await publishAssignment(ctx, a!, { userId });
    bump(counts, "imported");
  }
}

/** Downloaded bytes → page images (images normalized, PDFs rendered). Null = not a page format. */
export async function toPages(ctx: Ctx, ownerId: string, bytes: Buffer): Promise<{ blob: string; w: number; h: number; questionIds: string[] }[] | null> {
  const mime = sniffMime(bytes);
  if (mime === "application/pdf") {
    const rendered = await ctx.edu.pdf.render(bytes, { dpi: 150, maxPx: 1600 });
    const out = [];
    for (const p of rendered) {
      const b = await putRenderedPage(ctx, ownerId, p.image, p.w, p.h);
      out.push({ blob: b.key, w: p.w, h: p.h, questionIds: [] });
    }
    return out;
  }
  if (mime?.startsWith("image/")) {
    const b = await putEduBlob(ctx, ownerId, bytes);
    return [{ blob: b.key, w: b.width ?? 0, h: b.height ?? 0, questionIds: [] }];
  }
  return null;
}

export const HANDED_IN = new Set<LmsSubmission["state"]>(["turned_in", "returned", "graded"]);

async function syncSubmissions(ctx: Ctx, cls: ClassRow, link: ClassLmsRef, adapter: LmsAdapter, userId: string, counts: Record<string, number>) {
  const linked = (await ctx.db.select().from(assignments).where(and(eq(assignments.classId, cls.id), sql`${assignments.lms} is not null`)))
    .filter((a) => a.lms!.provider === link.provider && lmsId(a.lms));
  const members = new Map((await ctx.db.select({ userId: classMembers.userId, lmsUserId: classMembers.lmsUserId, name: users.name }).from(classMembers)
    .innerJoin(users, eq(users.id, classMembers.userId))
    .where(and(eq(classMembers.classId, cls.id), eq(classMembers.role, "student"), eq(classMembers.status, "active"))))
    .filter((m) => m.lmsUserId).map((m) => [m.lmsUserId!, m]));
  const roster = new Map((await ctx.db.select().from(lmsRoster).where(eq(lmsRoster.classId, cls.id))).map((r) => [r.lmsUserId, r]));
  counts.assignments = linked.length;
  for (const a of linked) {
    const subs = await adapter.listSubmissions(link.courseId, lmsId(a.lms)!);
    const existing = await ctx.db.select().from(submissions).where(eq(submissions.assignmentId, a.id));
    for (const s of subs) {
      const hasWork = s.attachments.length > 0 || !!s.text?.trim() || !!s.links?.length;
      if (!HANDED_IN.has(s.state) || !hasWork) { bump(counts, "notTurnedIn"); continue; }
      const member = members.get(s.userId);
      const studentId = member?.userId ?? null;
      const studentName = member?.name ?? roster.get(s.userId)?.name ?? `Student ${s.userId}`;
      const byLms = existing.find((r) => r.lmsSubmissionId === s.id);
      const own = studentId ? existing.find((r) => r.studentId === studentId) : undefined;
      let row: SubmissionRow | undefined = byLms ?? own;

      if (byLms && byLms.status !== "missing") {
        // Already imported. Attach the student once their account is known (and drop the placeholder row).
        if (!byLms.studentId && studentId) {
          if (own && own.id !== byLms.id && own.status === "missing") await ctx.db.delete(submissions).where(eq(submissions.id, own.id));
          if (!own || own.status === "missing") {
            await ctx.db.update(submissions).set({ studentId, studentName }).where(eq(submissions.id, byLms.id));
            bump(counts, "attached");
          }
        }
        const newer = s.submittedAt && byLms.submittedAt && Date.parse(s.submittedAt) > byLms.submittedAt.getTime();
        if (!(newer && byLms.status === "submitted")) { bump(counts, "unchanged"); continue; }
        row = byLms; // resubmitted in the LMS before grading started: import again
      } else if (row && row.status !== "missing") {
        // The student handed in through Vixi AI as well: Vixi AI work wins; remember the LMS id for passback.
        if (!row.lmsSubmissionId) await ctx.db.update(submissions).set({ lmsSubmissionId: s.id }).where(eq(submissions.id, row.id));
        bump(counts, "keptTavix");
        continue;
      }

      const pages: { blob: string; w: number; h: number; questionIds: string[] }[] = [];
      for (const att of s.attachments) {
        if (pages.length >= MAX_PAGES) break;
        let bytes: Buffer;
        try { bytes = (await adapter.downloadAttachment(att.ref)).bytes; } catch (err) {
          if (err instanceof LmsError && (err.code === "not_found" || err.code === "forbidden" || err.code === "invalid")) { bump(counts, "unreadable"); continue; }
          throw err;
        }
        const got = await toPages(ctx, userId, bytes).catch((err) => { if (err instanceof HttpError) return null; throw err; });
        if (!got) { bump(counts, "unsupported"); continue; }
        pages.push(...got.slice(0, MAX_PAGES - pages.length));
      }
      const text = [s.text ? htmlToText(s.text) : "", ...(s.links ?? []).map((l) => `- ${l}`)].filter(Boolean).join("\n\n");
      if (!pages.length && !text) { bump(counts, "empty"); continue; }
      const t = new Date(ctx.clock.now());
      const values = {
        status: "submitted" as const, source: link.provider, submittedAt: s.submittedAt ? new Date(s.submittedAt) : t, late: s.late,
        pages, textMd: text || null, total: null, releasedAt: null, lmsSubmissionId: s.id,
      };
      let saved: SubmissionRow;
      if (row) {
        await ctx.db.delete(questionGrades).where(eq(questionGrades.submissionId, row.id));
        [saved] = await ctx.db.update(submissions).set({ ...values, ...(studentId && !row.studentId ? { studentId, studentName } : {}) }).where(eq(submissions.id, row.id)).returning() as [SubmissionRow];
        bump(counts, row.status === "missing" ? "imported" : "updated");
      } else {
        [saved] = await ctx.db.insert(submissions).values({ assignmentId: a.id, studentId, studentName, createdAt: t, ...values }).returning() as [SubmissionRow];
        existing.push(saved);
        bump(counts, "imported");
      }
      bump(counts, "pages", pages.length);
      if (saved.studentId) await logEvent(ctx.db, { userId: saved.studentId, kind: "submission", at: t, classId: cls.id, payload: { assignmentId: a.id, submissionId: saved.id, pages: pages.length, late: s.late, source: link.provider } });
    }
  }
}

// ── publish ───────────────────────────────────────────────────────────────────
export interface PublishLms { status: "created" | "exists" | "not_linked" | "not_connected" | "failed"; error?: string; assignment: AssignmentRow }

/** Creates the assignment in the linked course (once) and stores its id. Never fails the Vixi AI publish. */
export async function publishToLms(ctx: Ctx, a: AssignmentRow, userId: string): Promise<PublishLms> {
  const classId = a.classId;
  if (!classId) return { status: "not_linked", assignment: a };
  const [cls] = await ctx.db.select().from(classes).where(eq(classes.id, classId));
  const link = cls?.lms;
  if (!link) return { status: "not_linked", assignment: a };
  if (a.lms && lmsId(a.lms)) return { status: "exists", assignment: a };
  let out: PublishLms = { status: "failed", assignment: a };
  await recorded(ctx, classId, "coursework", async (counts) => {
    let adapter: LmsAdapter;
    try { adapter = await ctx.edu.lms(userId, link.provider); } catch (err) {
      if (err instanceof LmsNotConnected) { out = { status: "not_connected", error: lmsHttpError(err).message, assignment: a }; counts.notConnected = 1; return; }
      throw err;
    }
    try {
      const cw = await adapter.createCoursework(link.courseId, {
        title: a.title, description: a.instructionsMd || undefined, maxPoints: a.points, dueAt: a.dueAt?.toISOString() ?? null,
        materials: [{ url: `${appOrigin(ctx.env)}/app/learn/assignments/${a.id}`, title: "Open in Vixi AI" }],
      });
      const [row] = await ctx.db.update(assignments).set({ lms: lmsRef(link.provider, cw.id, { passback: cw.passback, url: cw.url, origin: "tavix" }) })
        .where(eq(assignments.id, a.id)).returning();
      out = { status: "created", assignment: row! };
      counts.created = 1;
    } catch (err) {
      if (!(err instanceof LmsError)) throw err;
      out = { status: "failed", error: lmsHttpError(err).message, assignment: a };
      throw err; // recorded as a failed run
    }
  }).catch(() => {});
  return out;
}

// ── passback ──────────────────────────────────────────────────────────────────
export interface PassbackOutcome { lmsStatus: string; lms?: LmsPassback }

/** The comment posted with a grade: per-question feedback and the link to the full feedback in Vixi AI. */
export async function feedbackComment(ctx: Ctx, a: AssignmentRow, s: SubmissionRow, labels: Map<string, string>): Promise<string> {
  const grades = await ctx.db.select().from(questionGrades).where(eq(questionGrades.submissionId, s.id)).orderBy(asc(questionGrades.questionId));
  const lines = grades.filter((g) => g.feedbackMd.trim() || g.score !== null)
    .map((g) => `${labels.get(g.questionId) ?? g.questionId} (${g.score ?? "–"}/${g.max})${g.feedbackMd.trim() ? `: ${g.feedbackMd.trim().replace(/\s+/g, " ")}` : ""}`);
  const link = `Full feedback in Vixi AI: ${appOrigin(ctx.env)}/app/learn/assignments/${a.id}`;
  let body = lines.join("\n");
  const room = MAX_COMMENT - link.length - 4;
  if (body.length > room) body = `${body.slice(0, room - 1)}…`;
  return body ? `${body}\n\n${link}` : link;
}

/**
 * Posts released grades of `a` to the linked LMS (all released submissions, or those in `ids`). Submissions made in
 * Vixi AI are matched to the LMS through the student's class_members.lms_user_id. Classroom grades are also returned
 * to the student; Canvas grades go in one bulk update.
 */
export async function passbackGrades(ctx: Ctx, a: AssignmentRow, userId: string, ids?: string[]): Promise<PassbackOutcome> {
  const classId = a.classId;
  if (!classId) return { lmsStatus: "not_linked" };
  const [cls] = await ctx.db.select().from(classes).where(eq(classes.id, classId));
  const link = cls?.lms;
  if (!link) return { lmsStatus: "not_linked" };
  const cwId = a.lms?.provider === link.provider ? lmsId(a.lms) : null;
  if (!cwId) return { lmsStatus: "not_in_lms" };
  let adapter: LmsAdapter;
  try { adapter = await ctx.edu.lms(userId, link.provider); } catch (err) {
    if (err instanceof LmsNotConnected) return { lmsStatus: "not_connected" };
    throw err;
  }
  const rows = await ctx.db.select().from(submissions)
    .where(and(eq(submissions.assignmentId, a.id), eq(submissions.status, "released"), ...(ids ? [inArray(submissions.id, ids)] : [])));
  if (!rows.length) return { lmsStatus: "posted", lms: { provider: link.provider, status: "posted", posted: 0, failed: 0, results: [] } };

  let passback!: LmsPassback;
  await recorded(ctx, classId, "grades", async (counts) => {
    // Find the LMS submission of students who handed in through Vixi AI.
    const unmapped = rows.filter((r) => !r.lmsSubmissionId && r.studentId);
    if (unmapped.length) {
      const lmsUser = new Map((await ctx.db.select({ userId: classMembers.userId, lmsUserId: classMembers.lmsUserId }).from(classMembers)
        .where(and(eq(classMembers.classId, classId), inArray(classMembers.userId, unmapped.map((r) => r.studentId!))))).map((m) => [m.userId, m.lmsUserId]));
      const subByUser = link.provider === "classroom" && unmapped.some((r) => lmsUser.get(r.studentId!))
        ? new Map((await adapter.listSubmissions(link.courseId, cwId)).map((s) => [s.userId, s.id]))
        : null;
      for (const r of unmapped) {
        const lu = lmsUser.get(r.studentId!);
        const sid = lu ? (link.provider === "canvas" ? lu : subByUser?.get(lu)) : undefined;
        if (!sid) continue;
        await ctx.db.update(submissions).set({ lmsSubmissionId: sid }).where(eq(submissions.id, r.id));
        r.lmsSubmissionId = sid;
      }
    }
    const labels = new Map((await assignmentQuestions(ctx.db, a)).map((q) => [q.id, `Question ${"label" in q && q.label ? q.label : q.id}`]));
    const results: LmsPassbackResult[] = [];
    const ready: { row: SubmissionRow; total: number; comment: string }[] = [];
    for (const r of rows) {
      if (!r.lmsSubmissionId) { results.push({ submissionId: r.id, ok: false, error: "no_lms_student" }); continue; }
      ready.push({ row: r, total: r.total ?? 0, comment: await feedbackComment(ctx, a, r, labels) });
    }
    let notAllowed = false;
    if (link.provider === "canvas" && ready.length) {
      try {
        const res = await adapter.postGrades(link.courseId, cwId, ready.map((x) => ({ submissionId: x.row.lmsSubmissionId!, grade: { assigned: x.total, comment: x.comment } })));
        for (const x of ready) results.push({ submissionId: x.row.id, ok: true, commentPosted: res.commentPosted });
      } catch (err) {
        if (!(err instanceof LmsError)) throw err;
        for (const x of ready) results.push({ submissionId: x.row.id, ok: false, error: err.code });
      }
    } else {
      for (const x of ready) {
        if (notAllowed) { results.push({ submissionId: x.row.id, ok: false, error: "passback_not_allowed" }); continue; }
        try {
          const res = await adapter.postGrade(link.courseId, cwId, x.row.lmsSubmissionId!, { draft: x.total, assigned: x.total, comment: x.comment });
          await adapter.returnSubmission(link.courseId, cwId, x.row.lmsSubmissionId!);
          results.push({ submissionId: x.row.id, ok: true, commentPosted: res.commentPosted });
        } catch (err) {
          if (err instanceof LmsPassbackNotAllowed) { notAllowed = true; results.push({ submissionId: x.row.id, ok: false, error: "passback_not_allowed" }); continue; }
          if (!(err instanceof LmsError)) throw err;
          results.push({ submissionId: x.row.id, ok: false, error: err.code });
        }
      }
    }
    const posted = results.filter((r) => r.ok).length;
    const failed = results.length - posted;
    counts.posted = posted;
    counts.failed = failed;
    passback = {
      provider: link.provider, posted, failed, results,
      status: notAllowed && !posted ? "not_allowed" : !failed ? "posted" : posted ? "partial" : "failed",
      ...(notAllowed ? { guidance: new LmsPassbackNotAllowed().guidance } : {}),
    };
    if (notAllowed) {
      // Remember it, so the UI can warn before the next release.
      await ctx.db.update(assignments).set({ lms: { ...a.lms!, passback: false } }).where(eq(assignments.id, a.id));
    }
  }, { rethrow: true });
  return { lmsStatus: passback.status, lms: passback };
}

/** Roster rows for the class (GET /edu/classes/:id/lms/roster). */
export async function rosterFor(ctx: Ctx, classId: string) {
  const rows = await ctx.db.select().from(lmsRoster).where(eq(lmsRoster.classId, classId)).orderBy(asc(lmsRoster.name));
  return rows.map((r) => ({ lmsUserId: r.lmsUserId, name: r.name, email: r.email, userId: r.userId }));
}
