// Grading worker (contract §6). Redis list EDU_GRADING_QUEUE holds job ids; each submission × question is one model
// call with that question's pages as images. Concurrency: EDU_GRADER_TEACHER_CONCURRENCY per teacher and
// EDU_GRADER_CONCURRENCY in this process. Progress → Events.event(teacher, "edu", {type:"grading", ...}).
// A job left "running" by a crashed process is not resumed automatically; POST /edu/assignments/:id/grade again.
import type { AssignmentQuestion, EduEvent } from "@hermes/protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Redis } from "ioredis";
import sharp from "sharp";
import type { Ctx } from "../../context";
import { assignments, classMembers, gradingJobs, questionGrades, quizAttempts, submissions, users } from "../../db/schema";
import type { StoredAdjustment, StoredAnchor } from "../../db/edu-schema";
import { assignmentQuestions, type AssignmentRow, refreshSubmission, type RubricRow, rubricFor, scoreFor, type SubmissionRow } from "./grading";
import type { ChatMessage, ContentPart } from "./llm";
import { gradingModel, parseJsonReply } from "./llm";
import { NAME_BOX } from "./pdf";
import { redisKey } from "../../lib/redis";

export type JobRow = typeof gradingJobs.$inferSelect;
export interface GradeOutput { applied_item_ids: string[]; item_anchors: StoredAnchor[]; adjustments: StoredAdjustment[]; feedback_md: string; confidence: number }

class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private n: number) {}
  active = 0;
  async acquire() {
    if (this.active < this.n) { this.active++; return; }
    await new Promise<void>((r) => this.queue.push(r));
    this.active++;
  }
  release() { this.active--; this.queue.shift()?.(); }
}

/** Validates a model reply against the rubric for one question (contract §6). Throws on anything invalid. */
export function validateGrade(raw: unknown, rubric: RubricRow[], pageCount: number): GradeOutput {
  const o = raw as Partial<GradeOutput>;
  if (!o || typeof o !== "object") throw new Error("not an object");
  const ids = new Set(rubric.map((r) => r.id));
  const applied = Array.isArray(o.applied_item_ids) ? o.applied_item_ids.map(String) : [];
  const bad = applied.filter((id) => !ids.has(id));
  if (bad.length) throw new Error(`unknown rubric item ${bad[0]}`);
  const appliedSet = new Set(applied);
  // item_anchors: where each applied item was seen. Unknown ids / bad boxes fail the call (retried); an anchor for an
  // item that was not applied is dropped, and only the first anchor per item is kept (contract §1.2).
  const anchors: StoredAnchor[] = [];
  for (const raw of Array.isArray(o.item_anchors) ? (o.item_anchors as unknown[]) : []) {
    const x = (raw ?? {}) as { item_id?: unknown; itemId?: unknown; page?: unknown; box?: unknown };
    const itemId = String(x.item_id ?? x.itemId ?? "");
    if (!ids.has(itemId)) throw new Error(`anchor for unknown rubric item ${itemId}`);
    const page = x.page === undefined || x.page === null ? 1 : x.page;
    if (!Number.isInteger(page) || (page as number) < 1 || (page as number) > Math.max(1, pageCount)) throw new Error("anchor page out of range");
    if (!isBox(x.box)) throw new Error("anchor box outside 0..1");
    if (!appliedSet.has(itemId) || anchors.some((a) => a.itemId === itemId)) continue;
    anchors.push({ itemId, page: page as number, box: x.box });
  }
  const adjustments: StoredAdjustment[] = [];
  for (const a of Array.isArray(o.adjustments) ? o.adjustments : []) {
    const points = Number((a as StoredAdjustment).points);
    if (!Number.isFinite(points)) throw new Error("adjustment points");
    const adj: StoredAdjustment = { points, reason: String((a as StoredAdjustment).reason ?? "").slice(0, 1000) };
    const page = (a as StoredAdjustment).page;
    if (page !== undefined && page !== null) {
      if (!Number.isInteger(page) || page < 1 || page > Math.max(1, pageCount)) throw new Error("adjustment page out of range");
      adj.page = page;
    }
    const box = (a as StoredAdjustment).box;
    if (box !== undefined && box !== null) {
      if (!isBox(box)) throw new Error("box outside 0..1");
      adj.box = box;
    }
    adjustments.push(adj);
  }
  const confidence = Math.min(1, Math.max(0, Number(o.confidence ?? 0.5) || 0));
  return { applied_item_ids: [...appliedSet], item_anchors: anchors, adjustments, feedback_md: String(o.feedback_md ?? "").slice(0, 4000), confidence };
}

const isBox = (b: unknown): b is [number, number, number, number] =>
  Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1);

// ── Jaro-Winkler roster matching ──────────────────────────────────────────────
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return a.length ? 1 : 0;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array<boolean>(a.length).fill(false), bm = new Array<boolean>(b.length).fill(false);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true; m++; break;
    }
  }
  if (!m) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (m / a.length + m / b.length + (m - t / 2) / m) / 3;
  let p = 0;
  while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
  return jaro + p * 0.1 * (1 - jaro);
}
const normName = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
export const MATCH_THRESHOLD = 0.88;
/** Best roster match ≥ 0.88 that is unique (no other student also ≥ 0.88); handles "Last, First". */
export function matchRoster(name: string | null, roster: { id: string; name: string }[]): string | null {
  if (!name) return null;
  const raw = name.includes(",") ? name.split(",").reverse().join(" ") : name;
  const n = normName(raw);
  if (!n) return null;
  const scored = roster.map((r) => {
    const rn = normName(r.name);
    const rev = rn.split(" ").reverse().join(" ");
    return { id: r.id, s: Math.max(jaroWinkler(n, rn), jaroWinkler(n, rev)) };
  }).sort((x, y) => y.s - x.s);
  const best = scored[0];
  if (!best || best.s < MATCH_THRESHOLD) return null;
  if (scored.filter((x) => x.s >= MATCH_THRESHOLD).length > 1) return null;
  return best.id;
}

/** Active students of a class; a personal batch (no class) has no roster. */
export async function classRoster(ctx: Ctx, classId: string | null): Promise<{ id: string; name: string; email: string }[]> {
  if (!classId) return [];
  return ctx.db.select({ id: users.id, name: users.name, email: users.email }).from(classMembers).innerJoin(users, eq(users.id, classMembers.userId))
    .where(and(eq(classMembers.classId, classId), eq(classMembers.role, "student"), eq(classMembers.status, "active")));
}

// ── worker ─────────────────────────────────────────────────────────────────────
export class Grader {
  private running = false;
  private conn: Redis | null = null;
  private inflight = new Set<Promise<void>>();
  private global: Semaphore;
  private perTeacher = new Map<string, Semaphore>();
  private loopDone: Promise<void> | null = null;

  constructor(private ctx: Ctx) { this.global = new Semaphore(ctx.env.EDU_GRADER_CONCURRENCY); }

  private get queue() { return redisKey(this.ctx.env.EDU_GRADING_QUEUE); }

  start() {
    if (this.running) return;
    this.running = true;
    this.conn = this.ctx.redis.duplicate();
    this.conn.on("error", () => {});
    this.loopDone = this.loop();
  }

  private async loop() {
    while (this.running) {
      let popped: [string, string] | null = null;
      try { popped = await this.conn!.blpop(this.queue, 1); } catch { if (!this.running) break; await new Promise((r) => setTimeout(r, 500)); continue; }
      if (!popped) continue;
      const p = this.runJob(popped[1]).catch((err) => this.ctx.log.error({ err: String(err), jobId: popped![1] }, "grading job crashed"));
      this.inflight.add(p);
      void p.finally(() => this.inflight.delete(p));
    }
  }

  async stop() {
    this.running = false;
    this.conn?.disconnect();
    await this.loopDone;
    await this.idle();
  }

  /** Resolves when no job is running in this process. */
  async idle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

  async enqueue(jobId: string) { await this.ctx.redis.rpush(this.queue, jobId); }

  /** Creates a job (status queued) for the submissions/questions in scope and enqueues it. */
  async createJob(a: AssignmentRow, requestedBy: string, scope: { submissionIds?: string[]; questionIds?: string[]; force?: boolean }): Promise<JobRow> {
    await gradingModel(this.ctx, requestedBy); // 403 upgrade_required before anything is queued (plan gate)
    const qs = (await assignmentQuestions(this.ctx.db, a)).filter((q) => !scope.questionIds || scope.questionIds.includes(q.id));
    const subs = await this.gradableSubmissions(a.id, scope.submissionIds);
    const now = new Date(this.ctx.clock.now());
    const [job] = await this.ctx.db.insert(gradingJobs).values({ assignmentId: a.id, requestedBy, scope, total: subs.length * qs.length, createdAt: now }).returning();
    if (subs.length) await this.ctx.db.update(submissions).set({ status: "grading" }).where(and(inArray(submissions.id, subs.map((s) => s.id)), inArray(submissions.status, ["submitted", "graded"])));
    await this.enqueue(job!.id);
    return job!;
  }

  private async gradableSubmissions(assignmentId: string, ids?: string[]): Promise<SubmissionRow[]> {
    const rows = await this.ctx.db.select().from(submissions).where(and(eq(submissions.assignmentId, assignmentId), inArray(submissions.status, ["submitted", "grading", "graded", "reviewed"])));
    return ids ? rows.filter((r) => ids.includes(r.id)) : rows;
  }

  private teacherSem(id: string) {
    let s = this.perTeacher.get(id);
    if (!s) { s = new Semaphore(this.ctx.env.EDU_GRADER_TEACHER_CONCURRENCY); this.perTeacher.set(id, s); }
    return s;
  }

  private progress(job: JobRow, status: Extract<EduEvent, { type: "grading" }>["status"]) {
    const body: EduEvent = { type: "grading", jobId: job.id, assignmentId: job.assignmentId, done: job.done, total: job.total, failed: job.failed, status };
    return this.ctx.events.event(job.requestedBy, "edu", body);
  }

  async runJob(jobId: string) {
    const db = this.ctx.db;
    const [claimed] = await db.update(gradingJobs).set({ status: "running", startedAt: new Date(this.ctx.clock.now()) })
      .where(and(eq(gradingJobs.id, jobId), eq(gradingJobs.status, "queued"))).returning();
    if (!claimed) return;
    const job = claimed;
    const [a] = await db.select().from(assignments).where(eq(assignments.id, job.assignmentId));
    if (!a) { await db.update(gradingJobs).set({ status: "failed", error: "assignment deleted" }).where(eq(gradingJobs.id, jobId)); return; }
    const allQs = await assignmentQuestions(db, a);
    const qs = allQs.filter((q) => !job.scope.questionIds || job.scope.questionIds.includes(q.id));
    const subs = await this.gradableSubmissions(a.id, job.scope.submissionIds);
    const rubric = await rubricFor(db, a.id);
    const force = (job.scope as { force?: boolean }).force === true;
    let model: string;
    try { model = await gradingModel(this.ctx, job.requestedBy); } catch (err) {
      // The plan changed between queueing and running (downgrade): nothing is graded, the drafts stay as they were.
      await db.update(gradingJobs).set({ status: "failed", error: (err as Error).message.slice(0, 300), finishedAt: new Date(this.ctx.clock.now()) }).where(eq(gradingJobs.id, jobId));
      for (const s of subs) await refreshSubmission(db, s.id, allQs.length);
      await this.progress(job, "failed");
      return;
    }
    const tasks = subs.flatMap((s) => qs.map((q) => ({ s, q })));
    job.total = tasks.length;
    await db.update(gradingJobs).set({ total: job.total }).where(eq(gradingJobs.id, jobId));
    await this.progress(job, "running");
    const sem = this.teacherSem(job.requestedBy);
    const pageCache = new Map<string, Promise<ContentPart | null>>();

    await Promise.all(tasks.map(async ({ s, q }) => {
      await sem.acquire();
      await this.global.acquire();
      let ok = true;
      try {
        ok = await this.gradeTask(job, a, s, q, rubric.filter((r) => r.questionId === q.id), force, pageCache, model);
      } catch (err) {
        ok = false;
        this.ctx.log.warn({ err: String(err), jobId }, "grading task failed");
      } finally {
        this.global.release();
        sem.release();
      }
      const [row] = await db.update(gradingJobs).set(ok ? { done: sqlInc(gradingJobs.done) } : { done: sqlInc(gradingJobs.done), failed: sqlInc(gradingJobs.failed) })
        .where(eq(gradingJobs.id, jobId)).returning();
      job.done = row!.done; job.failed = row!.failed;
      await this.progress(job, "running");
    }));

    for (const s of subs) await refreshSubmission(db, s.id, allQs.length);
    const status = job.total > 0 && job.failed === job.total ? "failed" : "done";
    await db.update(gradingJobs).set({ status, finishedAt: new Date(this.ctx.clock.now()), error: status === "failed" ? "every grading call failed" : null }).where(eq(gradingJobs.id, jobId));
    await this.progress(job, status);
  }

  /** One submission × question. Returns false when the model failed twice (the grade is left pending with a note). */
  private async gradeTask(job: JobRow, a: AssignmentRow, s: SubmissionRow, q: AssignmentQuestion, rubric: RubricRow[], force: boolean, cache: Map<string, Promise<ContentPart | null>>, model: string): Promise<boolean> {
    const db = this.ctx.db;
    const [existing] = await db.select().from(questionGrades).where(and(eq(questionGrades.submissionId, s.id), eq(questionGrades.questionId, q.id)));
    if (existing && (existing.status === "approved" || existing.status === "edited") && !force) return true;
    const now = new Date(this.ctx.clock.now());
    const upsert = async (v: Partial<typeof questionGrades.$inferInsert>) => {
      if (existing) await db.update(questionGrades).set({ ...v, updatedAt: now }).where(eq(questionGrades.id, existing.id));
      else await db.insert(questionGrades).values({ submissionId: s.id, questionId: q.id, max: q.points, createdAt: now, updatedAt: now, ...v });
    };

    // Quiz assignments: the attempt was already checked server-side; copy its scores.
    if (s.quizAttemptId) {
      const [att] = await db.select().from(quizAttempts).where(eq(quizAttempts.id, s.quizAttemptId));
      const ans = att?.answers.find((x) => x.questionId === q.id);
      await upsert({ score: ans ? Math.min(q.points, ans.score) : 0, status: "ai", aiModel: "auto", aiConfidence: 1, feedbackMd: ans?.feedback ?? "" });
      return true;
    }

    const pages = s.pages.map((p, i) => ({ ...p, n: i + 1 })).filter((p) => !p.questionIds.length || p.questionIds.includes(q.id));
    const images = (await Promise.all(pages.map((p) => {
      if (!cache.has(p.blob)) cache.set(p.blob, this.imagePart(p.blob));
      return cache.get(p.blob)!.then((part) => (part ? { part, n: p.n } : null));
    }))).filter((x): x is { part: ContentPart; n: number } => !!x);
    const calibration = await db.select({ g: questionGrades }).from(questionGrades).innerJoin(submissions, eq(submissions.id, questionGrades.submissionId))
      .where(and(eq(submissions.assignmentId, a.id), eq(questionGrades.questionId, q.id), inArray(questionGrades.status, ["approved", "edited"]))).limit(3);

    const rubricText = rubric.length
      ? rubric.map((r) => `- id=${r.id} | ${r.kind} | ${r.points > 0 ? "+" : ""}${r.points} | ${r.label}${r.description ? ` — ${r.description}` : ""}`).join("\n")
      : "(no rubric items: award points with adjustments, positive values, total at most the question's points)";
    const examples = calibration.map(({ g }, i) => `Example ${i + 1}: applied ${JSON.stringify(g.appliedItems)}, adjustments ${JSON.stringify(g.adjustments.map((x) => ({ points: x.points, reason: x.reason })))}, score ${g.score}/${g.max}, feedback: ${g.feedbackMd.slice(0, 300)}`).join("\n");
    const content: ContentPart[] = [
      { type: "text", text: [
        `Question ${q.label} (${q.points} points):\n${q.prompt_md}`,
        `Expected answer:\n${q.expected_md ?? "(not given; use your own correct solution)"}`,
        `Rubric items for this question:\n${rubricText}`,
        examples ? `Teacher-approved grades on this question (follow their standard):\n${examples}` : "",
        s.textMd ? `Typed answer:\n${s.textMd}` : "",
        images.length ? `The student's work follows as ${images.length} page image(s), in order: pages ${images.map((x) => x.n).join(", ")}.` : "",
      ].filter(Boolean).join("\n\n") },
      ...images.map((x) => x.part),
    ];
    const messages: ChatMessage[] = [
      { role: "system", content: "You are a careful, fair teacher's grading assistant. Grade only the given question. Apply rubric items by id when they match the work, and for each applied item give one item_anchors entry with the page and box [x,y,w,h] (0..1 page fractions) where you saw it; use adjustments (with a short reason, and page + box [x,y,w,h] in 0..1 page fractions when you can locate it) for anything the rubric does not cover. Feedback is for the student: specific, kind, two to four sentences, Markdown with LaTeX allowed. Reply with JSON only: {\"applied_item_ids\": string[], \"item_anchors\": [{\"item_id\": string, \"page\": number, \"box\": [number,number,number,number]}], \"adjustments\": [{\"points\": number, \"reason\": string, \"page\"?: number, \"box\"?: [number,number,number,number]}], \"feedback_md\": string, \"confidence\": number 0..1}." },
      { role: "user", content },
    ];
    let lastErr = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await this.ctx.edu.chat.chat(job.requestedBy, { model, json: true, messages, maxTokens: 1500 });
        const out = validateGrade(parseJsonReply(reply), rubric, s.pages.length);
        const score = scoreFor(q.points, rubric, q.id, out.applied_item_ids, out.adjustments);
        await upsert({ score, status: "ai", appliedItems: out.applied_item_ids, itemAnchors: out.item_anchors, adjustments: out.adjustments, feedbackMd: out.feedback_md, aiConfidence: out.confidence, aiModel: model });
        return true;
      } catch (err) {
        lastErr = (err as Error).message;
      }
    }
    await upsert({ status: "pending", score: null, feedbackMd: `AI grading failed (${lastErr.slice(0, 200)}). Grade this question by hand.`, aiModel: model });
    return false;
  }

  private async imagePart(key: string): Promise<ContentPart | null> {
    const obj = await this.ctx.blobs.get(key).catch(() => null);
    if (!obj || !/^image\/(jpeg|png|webp)$/.test(obj.mime)) return null;
    return { type: "image_url", image_url: { url: `data:${obj.mime};base64,${obj.body.toString("base64")}` } };
  }

  /**
   * Reads the handwritten name in the template's name box (page 1 of a student's chunk). First the NAME_BOX crop (a
   * flat scan lines up with it); when that reads nothing, the top third of the page, which also covers phone photos
   * where the page sits rotated inside desk background (L6 eval: the crop alone read 3 of 8 phone photos).
   */
  async readName(userId: string, image: Buffer): Promise<string | null> {
    const meta = await sharp(image).metadata();
    const W = meta.width ?? 0, H = meta.height ?? 0;
    if (!W || !H) return null;
    const [x, y, w, h] = NAME_BOX;
    const pad = 0.03;
    const left = Math.max(0, Math.floor((x - pad) * W)), top = Math.max(0, Math.floor((y - pad) * H));
    const crop = await sharp(image).extract({ left, top, width: Math.min(W - left, Math.ceil((w + 2 * pad) * W)), height: Math.min(H - top, Math.ceil((h + 2 * pad) * H)) }).jpeg({ quality: 85 }).toBuffer();
    const first = await this.askName(userId, crop, "Read the student's handwritten name in the box. Reply with JSON only: {\"name\": string | null}. null when the box is empty, cut off or unreadable.");
    if (first) return first;
    const band = await sharp(image).extract({ left: 0, top: 0, width: W, height: Math.max(1, Math.floor(H * 0.34)) }).resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    return this.askName(userId, band, "This is the top of a student's worksheet, possibly photographed at an angle. Read the handwritten name (not printed text) written in or next to the box labelled \"Name\". Ignore all printed text (titles, labels, questions). Reply with JSON only: {\"name\": string | null}. null when no handwritten name is visible.");
  }

  private async askName(userId: string, jpeg: Buffer, instruction: string): Promise<string | null> {
    const reply = await this.ctx.edu.chat.chat(userId, {
      // Plan gate: a Free teacher's bulk upload reads no names (bulk.ts catches; the rows are left to confirm).
      model: await gradingModel(this.ctx, userId), json: true, maxTokens: 200,
      messages: [
        { role: "system", content: instruction },
        { role: "user", content: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpeg.toString("base64")}` } }] },
      ],
    });
    try {
      const j = parseJsonReply(reply) as { name?: unknown };
      return typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 120) : null;
    } catch { return null; }
  }
}

const sqlInc = (c: PgColumn) => sql`${c} + 1`;
