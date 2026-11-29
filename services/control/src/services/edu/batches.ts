// Personal grading batches (contract §2.9): a teacher grades a stack of student work in chat, with no class and no
// student accounts. A batch is an assignment with class_id null, owned by created_by (access.assignmentRole), so the
// rubric, bulk split, grading and review routes all work on it. This file adds what only batches need: the list with
// counts, the results summary (chat card), grade/feedback exports, and LMS work through the teacher's own login
// (import a piece of coursework with its turned-in work, pass approved totals back).
import type {
  BatchCounts, BatchPassbackResult, BatchRow, BatchSummary, LmsProvider, LmsWork, PersonalBatch, SubmissionStatus,
} from "@hermes/protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { assignments, questionGrades, submissions } from "../../db/schema";
import { conflict, HttpError, notFound } from "../../lib/errors";
import { type LmsAdapter, LmsError, LmsPassbackNotAllowed } from "../lms";
import { assignmentDto } from "./classwork";
import { canGrade } from "./llm";
import { esc, mdToHtml } from "./export";
import { typesetHtml } from "./math";
import { assignmentQuestions, type AssignmentRow, gradesFor, type GradeRow, rubricFor, type SubmissionRow } from "./grading";
import { toCsv } from "./importer";
import { HANDED_IN, htmlToText, lmsHttpError, lmsId, lmsRef, toPages } from "./lms";

/** AI grades below this confidence are flagged for review first (same threshold as the agent's grading summary). */
const LOW_CONFIDENCE = 0.6;
/** Pages kept per imported LMS submission (like a student upload). */
const MAX_PAGES = 60;
const MAX_COMMENT = 4000;

const GRADED: SubmissionStatus[] = ["graded", "reviewed", "released", "returned"];
const APPROVED: SubmissionStatus[] = ["reviewed", "released", "returned"];
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function batchCounts(ctx: Ctx, ids: string[]): Promise<Map<string, BatchCounts>> {
  const out = new Map<string, BatchCounts>(ids.map((id) => [id, { submissions: 0, graded: 0, approved: 0 }]));
  if (!ids.length) return out;
  const rows = await ctx.db.select({ a: submissions.assignmentId, status: submissions.status, n: sql<number>`count(*)::int` }).from(submissions)
    .where(inArray(submissions.assignmentId, ids)).groupBy(submissions.assignmentId, submissions.status);
  for (const r of rows) {
    const c = out.get(r.a)!;
    if (r.status === "missing") continue;
    c.submissions += r.n;
    if (GRADED.includes(r.status)) c.graded += r.n;
    if (APPROVED.includes(r.status)) c.approved += r.n;
  }
  return out;
}

export async function batchDto(ctx: Ctx, a: AssignmentRow): Promise<PersonalBatch> {
  return { ...assignmentDto(a, true), counts: (await batchCounts(ctx, [a.id])).get(a.id)! };
}

/** The caller's personal batches, newest first. */
export async function listBatches(ctx: Ctx, userId: string): Promise<PersonalBatch[]> {
  const rows = await ctx.db.select().from(assignments).where(and(isNull(assignments.classId), eq(assignments.createdBy, userId))).orderBy(desc(assignments.createdAt)).limit(500);
  const counts = await batchCounts(ctx, rows.map((a) => a.id));
  return rows.map((a) => ({ ...assignmentDto(a, true), counts: counts.get(a.id)! }));
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * The results card: one row per handed-in submission, flagged rows first in review, mean/median of graded totals, and
 * whether `viewer`'s plan can AI-grade (Free: the card shows the upgrade, fix spec edu-agent-cards E3).
 */
export async function batchSummary(ctx: Ctx, a: AssignmentRow, viewer: string): Promise<BatchSummary> {
  const qs = await assignmentQuestions(ctx.db, a);
  const max = r2(qs.reduce((t, q) => t + q.points, 0) || a.points);
  const subs = (await ctx.db.select().from(submissions).where(eq(submissions.assignmentId, a.id)).orderBy(asc(submissions.studentName), asc(submissions.createdAt)))
    .filter((s) => s.status !== "missing");
  const grades = await gradesFor(ctx.db, subs.map((s) => s.id));
  const rows: BatchRow[] = subs.map((s) => {
    const mine = grades.filter((g) => g.submissionId === s.id);
    const flagged = mine.some((g) => g.status === "pending" && !["submitted", "grading"].includes(s.status))
      || mine.some((g) => g.status === "ai" && g.aiConfidence !== null && g.aiConfidence < LOW_CONFIDENCE);
    return { submissionId: s.id, studentName: s.studentName, total: s.total, max, status: s.status, flagged };
  });
  const totals = subs.filter((s) => GRADED.includes(s.status) && s.total !== null).map((s) => s.total!);
  const dto = assignmentDto(a, true);
  const aiGrading = await canGrade(ctx, viewer);
  return {
    assignment: dto, rows,
    stats: { graded: totals.length, total: subs.length, mean: totals.length ? r2(totals.reduce((t, x) => t + x, 0) / totals.length) : null, median: totals.length ? r2(median(totals)!) : null },
    ...(dto.lms ? { lms: dto.lms } : {}),
    aiGrading, upgradePlan: aiGrading || ctx.env.EDU_GRADING_MIN_PLAN === "free" ? null : ctx.env.EDU_GRADING_MIN_PLAN,
  };
}

// ── exports ───────────────────────────────────────────────────────────────────
/** Question labels are bare ("1", "2a"); exports and comments, which have no UI to add a prefix, print "Q1". */
export const qCol = (label: string) => `Q${label}`;

/** `student, Q<label> (<points>)…, total`: one row per handed-in submission. */
export async function gradesCsv(ctx: Ctx, a: AssignmentRow): Promise<string> {
  const qs = await assignmentQuestions(ctx.db, a);
  const subs = (await ctx.db.select().from(submissions).where(eq(submissions.assignmentId, a.id)).orderBy(asc(submissions.studentName))).filter((s) => s.status !== "missing");
  const grades = await gradesFor(ctx.db, subs.map((s) => s.id));
  const score = (sid: string, qid: string) => grades.find((g) => g.submissionId === sid && g.questionId === qid)?.score ?? "";
  const head = ["student", ...qs.map((q) => `${qCol(q.label)} (${q.points})`), "total"];
  return toCsv([head, ...subs.map((s) => [s.studentName, ...qs.map((q) => score(s.id, q.id)), s.total ?? ""])]);
}

export interface FeedbackDoc { title: string; studentName: string; total: string; html: string; md: string; rows: { label: string; score: number | null; max: number; notes: string[]; feedbackMd: string; promptMd: string }[] }

/** Per-question score, applied rubric items / adjustments and feedback for one submission (export + PDF). */
export async function feedbackDoc(ctx: Ctx, a: AssignmentRow, s: SubmissionRow, pre?: { grades?: GradeRow[]; rubric?: Awaited<ReturnType<typeof rubricFor>> }): Promise<FeedbackDoc> {
  const qs = await assignmentQuestions(ctx.db, a);
  const grades = pre?.grades ?? await ctx.db.select().from(questionGrades).where(eq(questionGrades.submissionId, s.id));
  const rubric = pre?.rubric ?? await rubricFor(ctx.db, a.id);
  const label = (id: string) => rubric.find((r) => r.id === id);
  const sign = (n: number) => `${n > 0 ? "+" : ""}${n}`;
  const rows = qs.map((q) => {
    const g = grades.find((x) => x.questionId === q.id);
    const items = (g?.appliedItems ?? []).map(label).filter(Boolean).map((r) => `${r!.label} (${sign(r!.points)})`);
    const adj = (g?.adjustments ?? []).map((x) => `${x.reason} (${sign(x.points)})`);
    return { label: q.label, score: g?.score ?? null, max: q.points, notes: [...items, ...adj], feedbackMd: g?.feedbackMd ?? "", promptMd: q.prompt_md };
  });
  const studentName = s.studentName || "Student";
  const title = `${a.title}: feedback for ${studentName}`;
  const total = `${s.total ?? "—"} / ${a.points}`;
  const md = [`# ${title}`, "", `**Total:** ${total}`, "", ...rows.flatMap((r) => [`## ${qCol(r.label)}. ${r.score ?? "—"} / ${r.max}`, "", ...r.notes.map((x) => `- ${x}`), "", r.feedbackMd, ""])].join("\n");
  const html = `<p><strong>Total:</strong> ${esc(total)}</p>` + rows.map((r) => `<section class="q"><h3><span>${esc(qCol(r.label))}.</span> <span class="pts">${r.score ?? "—"} / ${r.max}</span></h3>${mdToHtml(r.promptMd)}${r.notes.length ? `<ul>${r.notes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}${r.feedbackMd ? mdToHtml(r.feedbackMd) : ""}</section>`).join("\n");
  return { title, studentName, total, html, md, rows };
}

/**
 * One self-contained HTML page per student for the PDF renderer. It runs no scripts (html-typst.ts), so math
 * is typeset here (`typesetHtml`: MathJax → PNG on the baseline; TeX source in a monospace span if it can't be).
 */
export async function feedbackPageHtml(d: FeedbackDoc, assignmentTitle: string): Promise<string> {
  const body = await typesetHtml(d.html);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body { font-family: sans-serif; font-size: 11pt; color: #16181d; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 2pt; } .sub { color: #5b6270; font-size: 9pt; margin-bottom: 10pt; }
.q { border-top: 1px solid #d9dde4; padding: 6pt 0; } .q h3 { font-size: 11pt; margin: 0 0 4pt; } .pts { color: #5b6270; font-weight: normal; padding-left: 12pt; }
code.m, code { font-family: monospace; font-size: 10pt; } .mdisp { text-align: center; margin: 4pt 0; } ul { margin: 4pt 0 4pt 14pt; padding: 0; }
.foot { color: #5b6270; font-size: 8pt; margin-top: 14pt; }
</style></head><body><h1>${esc(d.studentName)}</h1><div class="sub">${esc(assignmentTitle)} · feedback</div>${body}<div class="foot">Made with Vixi AI</div></body></html>`;
}

// ── LMS through the teacher's own login ───────────────────────────────────────
export const lmsName = (p: LmsProvider) => (p === "classroom" ? "Google Classroom" : "Canvas");

/** LmsError → API error; anything else rethrown. */
async function lmsCall<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (err) { if (err instanceof LmsError) throw lmsHttpError(err); throw err; }
}

/** The course's coursework with how many students handed work in. */
export async function lmsWork(ctx: Ctx, userId: string, provider: LmsProvider, courseId: string): Promise<LmsWork[]> {
  return lmsCall(async () => {
    const adapter = await ctx.edu.lms(userId, provider);
    const list = await adapter.listCoursework(courseId);
    const out: LmsWork[] = [];
    // A few at a time: one submissions call per piece of coursework.
    for (let i = 0; i < list.length; i += 4) {
      const part = await Promise.all(list.slice(i, i + 4).map(async (cw) => {
        const subs = await adapter.listSubmissions(courseId, cw.id).catch((err) => { if (err instanceof LmsError && err.code !== "auth") return []; throw err; });
        const n = subs.filter((s) => HANDED_IN.has(s.state) && (s.attachments.length > 0 || !!s.text?.trim() || !!s.links?.length)).length;
        return { id: cw.id, title: cw.title, dueAt: cw.dueAt, maxPoints: cw.maxPoints, submissionCount: n, passback: cw.passback, url: cw.url };
      }));
      out.push(...part);
    }
    return out;
  });
}

/**
 * Imports one piece of coursework as a personal batch with its handed-in work (student names from the course roster,
 * attachments as page images, typed answers and links as text). Importing the same work again reuses the batch and
 * adds only submissions it doesn't have yet.
 */
export async function importLmsWork(ctx: Ctx, userId: string, provider: LmsProvider, courseId: string, workId: string): Promise<{ batch: AssignmentRow; imported: number }> {
  return lmsCall(async () => {
    const adapter = await ctx.edu.lms(userId, provider);
    const cw = (await adapter.listCoursework(courseId)).find((c) => c.id === workId);
    if (!cw) throw notFound(`Assignment not found in ${lmsName(provider)}`);
    const idKey = provider === "classroom" ? "courseWorkId" : "assignmentId";
    const [existing] = await ctx.db.select().from(assignments).where(and(
      isNull(assignments.classId), eq(assignments.createdBy, userId),
      sql`${assignments.lms}->>'provider' = ${provider}`, sql`${assignments.lms}->>'courseId' = ${courseId}`, sql`${assignments.lms}->>${idKey} = ${workId}`,
    )).limit(1);
    const t = new Date(ctx.clock.now());
    const ref = lmsRef(provider, cw.id, { courseId, passback: cw.passback, url: cw.url, origin: "lms" });
    let batch: AssignmentRow;
    if (existing) {
      [batch] = await ctx.db.update(assignments).set({ lms: ref }).where(eq(assignments.id, existing.id)).returning() as [AssignmentRow];
    } else {
      [batch] = await ctx.db.insert(assignments).values({
        classId: null, createdBy: userId, kind: "written", status: "published", publishedAt: t,
        title: (cw.title.trim() || "Untitled assignment").slice(0, 200), instructionsMd: htmlToText(cw.description ?? "").slice(0, 40_000),
        points: cw.maxPoints ?? 0, dueAt: cw.dueAt ? new Date(cw.dueAt) : null, lms: ref, createdAt: t,
      }).returning() as [AssignmentRow];
    }
    const names = new Map((await adapter.roster(courseId).catch((err) => { if (err instanceof LmsError && err.code !== "auth") return []; throw err; })).map((s) => [s.id, s.name]));
    const have = new Set((await ctx.db.select({ id: submissions.lmsSubmissionId }).from(submissions).where(eq(submissions.assignmentId, batch.id))).map((r) => r.id));
    let imported = 0;
    for (const s of await adapter.listSubmissions(courseId, cw.id)) {
      if (!HANDED_IN.has(s.state) || have.has(s.id)) continue;
      const pages = await attachmentPages(ctx, adapter, userId, s.attachments.map((x) => x.ref));
      const text = [s.text ? htmlToText(s.text) : "", ...(s.links ?? []).map((l) => `- ${l}`)].filter(Boolean).join("\n\n");
      if (!pages.length && !text) continue;
      await ctx.db.insert(submissions).values({
        assignmentId: batch.id, studentId: null, studentName: names.get(s.userId) ?? `Student ${s.userId}`, status: "submitted", source: provider,
        submittedAt: s.submittedAt ? new Date(s.submittedAt) : t, late: s.late, pages, textMd: text || null, lmsSubmissionId: s.id, createdAt: t,
      }).onConflictDoNothing();
      imported++;
    }
    return { batch, imported };
  });
}

/** Attachments the adapter can fetch, as page images (unreadable or non-page files are skipped). */
async function attachmentPages(ctx: Ctx, adapter: LmsAdapter, userId: string, refs: string[]) {
  const pages: { blob: string; w: number; h: number; questionIds: string[] }[] = [];
  for (const ref of refs) {
    if (pages.length >= MAX_PAGES) break;
    let bytes: Buffer;
    try { bytes = (await adapter.downloadAttachment(ref)).bytes; } catch (err) {
      if (err instanceof LmsError && (err.code === "not_found" || err.code === "forbidden" || err.code === "invalid")) continue;
      throw err;
    }
    const got = await toPages(ctx, userId, bytes).catch((err: unknown) => { if (err instanceof HttpError) return null; throw err; });
    if (got) pages.push(...got.slice(0, MAX_PAGES - pages.length));
  }
  return pages;
}

/** Per-question scores and feedback as the LMS comment (Canvas posts it; Classroom has no comment API). */
async function passbackComment(ctx: Ctx, a: AssignmentRow, s: SubmissionRow): Promise<string> {
  const d = await feedbackDoc(ctx, a, s);
  const body = d.rows.filter((r) => r.score !== null || r.feedbackMd.trim())
    .map((r) => `${qCol(r.label)} (${r.score ?? "–"}/${r.max})${r.feedbackMd.trim() ? `: ${r.feedbackMd.trim().replace(/\s+/g, " ")}` : ""}`).join("\n");
  return body.length > MAX_COMMENT ? `${body.slice(0, MAX_COMMENT - 1)}…` : body;
}

/**
 * Sends teacher-approved totals of an imported batch back to the LMS (all approved submissions with an LMS id, or
 * those in `ids`). Unreviewed ones fail with `not_reviewed`; sent ones become `returned`.
 */
export async function passbackBatch(ctx: Ctx, a: AssignmentRow, userId: string, ids?: string[]): Promise<BatchPassbackResult> {
  const l = a.lms;
  const workId = lmsId(l);
  if (!l || !workId || !l.courseId) throw new HttpError(409, "not_in_lms", "This batch wasn't imported from Google Classroom or Canvas: export the grades instead.");
  const rows = await ctx.db.select().from(submissions).where(and(eq(submissions.assignmentId, a.id), ...(ids ? [inArray(submissions.id, ids)] : [])));
  if (ids) for (const id of ids) if (!rows.some((r) => r.id === id)) throw notFound("Submission not found");
  const failed: BatchPassbackResult["failed"] = [];
  const ready: { row: SubmissionRow; total: number; comment: string }[] = [];
  for (const r of rows) {
    if (r.status === "missing") continue;
    if (!APPROVED.includes(r.status)) { if (ids) failed.push({ submissionId: r.id, error: "not_reviewed" }); continue; }
    if (!r.lmsSubmissionId) { failed.push({ submissionId: r.id, error: "no_lms_submission" }); continue; }
    ready.push({ row: r, total: r.total ?? 0, comment: await passbackComment(ctx, a, r) });
  }
  if (!ready.length) return { sent: 0, failed };
  const adapter = await lmsCall(() => ctx.edu.lms(userId, l.provider));
  const sentIds: string[] = [];
  if (l.provider === "canvas") {
    try {
      await adapter.postGrades(l.courseId, workId, ready.map((x) => ({ submissionId: x.row.lmsSubmissionId!, grade: { assigned: x.total, ...(x.comment ? { comment: x.comment } : {}) } })));
      sentIds.push(...ready.map((x) => x.row.id));
    } catch (err) {
      if (!(err instanceof LmsError)) throw err;
      for (const x of ready) failed.push({ submissionId: x.row.id, error: err.code });
    }
  } else {
    let notAllowed = false;
    for (const x of ready) {
      if (notAllowed) { failed.push({ submissionId: x.row.id, error: "passback_not_allowed" }); continue; }
      try {
        await adapter.postGrade(l.courseId, workId, x.row.lmsSubmissionId!, { draft: x.total, assigned: x.total });
        await adapter.returnSubmission(l.courseId, workId, x.row.lmsSubmissionId!);
        sentIds.push(x.row.id);
      } catch (err) {
        if (err instanceof LmsPassbackNotAllowed) { notAllowed = true; failed.push({ submissionId: x.row.id, error: "passback_not_allowed" }); continue; }
        if (!(err instanceof LmsError)) throw err;
        failed.push({ submissionId: x.row.id, error: err.code });
      }
    }
    if (notAllowed) await ctx.db.update(assignments).set({ lms: { ...l, passback: false } }).where(eq(assignments.id, a.id));
  }
  if (sentIds.length) await ctx.db.update(submissions).set({ status: "returned", releasedAt: new Date(ctx.clock.now()) }).where(inArray(submissions.id, sentIds));
  return { sent: sentIds.length, failed };
}

/** Personal batches only (`classId` null); class assignments use release. */
export function assertPersonal(a: AssignmentRow) {
  if (a.classId) throw conflict("This assignment belongs to a class: release it to pass grades back.");
}

