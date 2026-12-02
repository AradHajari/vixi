// Agent API (docs/education/CONTRACT.md §2.4): `Instance <token>`, the instance acts as its user. Creates return
// {id, url, cardMarkdown} where cardMarkdown is the chat link the apps render as a live card (contract §4).
import { DEFAULT_CLASS_POLICY, eduLink, type EduLinkKind, type EduMistakes, type GradingSummary, type InternalGradingJob, partialPatch } from "@hermes/protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import {
  assignments, blobs, classes, classMembers, decks, gradingJobs, notes, quizAttempts, quizzes, studyChunks, studyPlans, studySets, studySources,
  submissions,
} from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { forbidden, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { assignmentRole, canReadObject, canWriteObject, classRole, isStaff, requireClass } from "../services/edu/access";
import { batchDto, batchSummary, importLmsWork, lmsWork, passbackBatch } from "../services/edu/batches";
import { bulkDraft } from "../services/edu/bulk";
import { classRoster } from "../services/edu/grader";
import { AssignmentInput, assignmentDto, confirmDraft, createAssignment, DraftInput, replaceRubric, RubricPut, submissionDto, updateAssignment } from "../services/edu/classwork";
import { expectedText } from "../services/edu/check";
import { appOrigin } from "../services/edu/deps";
import { assignmentQuestions, type AssignmentRow, gradesFor, rubricFor } from "../services/edu/grading";
import { classInsights } from "../services/edu/insights";
import { canGrade } from "../services/edu/llm";
import { getProfile } from "../services/edu/profile";
import { logEvent } from "../services/edu/progress";
import {
  cardDto, createDeck, DeckInput, deckCards, deckDto, NotesInput, notesDto, PlanInput, planDto, QuizInput, quizDto, replaceCards, SetInput, setDto,
  sourceDto, validateQuestions,
} from "../services/edu/study";
import { jobDto } from "./edu-classes";
import { assertNotLocked, canUseClasses, classPolicyView, classSchoolPolicy, eduSafety, schoolMembership, schoolPolicies, searchClassSpace } from "../services/edu/school";

const Id = z.string().uuid();
const WithId = { id: Id.optional() };
const PATHS: Record<EduLinkKind, string> = { set: "sets", notes: "notes", deck: "decks", quiz: "quizzes", test: "tests", plan: "plans", assignment: "assignments", batch: "batches" };

/** Splits page text into ~1200-char chunks on paragraph/sentence boundaries with a little overlap. */
export function chunkText(text: string, size = 1200, overlap = 150): string[] {
  const clean = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const out: string[] = [];
  let i = 0;
  while (i < clean.length) {
    let end = Math.min(clean.length, i + size);
    if (end < clean.length) {
      const win = clean.slice(i, end);
      const cut = Math.max(win.lastIndexOf("\n\n"), win.lastIndexOf(". "), win.lastIndexOf("\n"));
      if (cut > size * 0.5) end = i + cut + 1;
    }
    out.push(clean.slice(i, end).trim());
    if (end >= clean.length) break;
    i = Math.max(end - overlap, i + 1);
  }
  return out.filter(Boolean);
}

/** A grade below this AI confidence is counted as "low confidence" in grading summaries. */
export const LOW_CONFIDENCE = 0.6;

let vectorColumn: Promise<boolean> | null = null;
export const resetVectorProbe = () => { vectorColumn = null; };

export function eduInternalRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const inst = { preHandler: hooks.requireInstance };
  const now = () => new Date(ctx.clock.now());
  const uid = (req: FastifyRequest) => instanceAuth(req).userId;
  const card = (kind: EduLinkKind, id: string, title: string) => ({ id, url: `${appOrigin(ctx.env)}/app/learn/${PATHS[kind]}/${id}`, cardMarkdown: `[${title.replace(/[[\]]/g, "")}](${eduLink(kind, id)})` });
  const hasVector = () => (vectorColumn ??= ctx.db.execute(sql`select 1 from information_schema.columns where table_name = 'study_chunks' and column_name = 'embedding'`).then((r) => r.length > 0).catch(() => false));

  async function writableSet(setId: string, userId: string) {
    const [s] = await ctx.db.select().from(studySets).where(eq(studySets.id, setId));
    if (!s || !(await canWriteObject(ctx.db, s, userId))) throw notFound("Study set not found");
    return s;
  }
  const staffOf = async (classId: string | null | undefined, userId: string) => { if (classId) await requireClass(ctx.db, classId, userId, { staff: true }); };
  /** A class assignment's card, or a personal batch's results card (`tavix-batch:`). */
  const assignmentCard = (a: AssignmentRow) => card(a.classId ? "assignment" : "batch", a.id, a.title);
  /** Staff of the assignment's class, or a personal batch's creator; 404 otherwise. */
  async function staffAssignment(assignmentId: string, userId: string) {
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, assignmentId));
    if (!a || !isStaff(await assignmentRole(ctx.db, a, userId))) throw notFound("Assignment not found");
    return a;
  }

  // ── create / update ────────────────────────────────────────────────────────
  app.post("/internal/edu/sets", inst, async (req) => {
    const b = parse(partialPatch(SetInput).extend(WithId), req.body);
    const t = now();
    if (b.id) {
      const s = await writableSet(b.id, uid(req));
      const { id: _i, ...rest } = b;
      if (rest.classId !== undefined && rest.classId !== s.classId) await staffOf(rest.classId, uid(req));
      const [row] = await ctx.db.update(studySets).set({ ...rest, updatedAt: t }).where(eq(studySets.id, s.id)).returning();
      return card("set", row!.id, row!.title);
    }
    const c = parse(SetInput, req.body);
    await staffOf(c.classId, uid(req));
    const [s] = await ctx.db.insert(studySets).values({ ownerId: uid(req), title: c.title, subject: c.subject ?? "", level: c.level ?? null, description: c.description ?? "", color: c.color ?? null, emoji: c.emoji ?? null, classId: c.classId ?? null, createdAt: t, updatedAt: t }).returning();
    return card("set", s!.id, s!.title);
  });

  app.post("/internal/edu/notes", inst, async (req) => {
    const t = now();
    const b = parse(partialPatch(NotesInput).extend(WithId), req.body);
    if (b.id) {
      const [n] = await ctx.db.select().from(notes).where(eq(notes.id, b.id));
      if (!n) throw notFound("Notes not found");
      await writableSet(n.setId, uid(req));
      const { id: _i, setId: _s, ...rest } = b;
      const [row] = await ctx.db.update(notes).set({ ...rest, updatedAt: t }).where(eq(notes.id, n.id)).returning();
      return card("notes", row!.id, row!.title);
    }
    const c = parse(NotesInput, req.body);
    await writableSet(c.setId, uid(req));
    const [n] = await ctx.db.insert(notes).values({ ...c, level: c.level ?? null, ownerId: uid(req), createdAt: t, updatedAt: t }).returning();
    await ctx.db.update(studySets).set({ updatedAt: t }).where(eq(studySets.id, c.setId));
    return card("notes", n!.id, n!.title);
  });

  app.post("/internal/edu/decks", inst, async (req) => {
    const b = parse(partialPatch(DeckInput).extend(WithId), req.body);
    if (b.id) {
      const [d] = await ctx.db.select().from(decks).where(eq(decks.id, b.id));
      if (!d || !(await canWriteObject(ctx.db, d, uid(req)))) throw notFound("Deck not found");
      const { id: _i, cards: list, classId: _c, ...rest } = b;
      if (rest.setId && rest.setId !== d.setId) await writableSet(rest.setId, uid(req));
      const [row] = await ctx.db.update(decks).set({ ...rest, updatedAt: now() }).where(eq(decks.id, d.id)).returning();
      if (list) await replaceCards(ctx, d.id, list);
      return card("deck", row!.id, row!.title);
    }
    const c = parse(DeckInput, req.body);
    if (c.setId) await writableSet(c.setId, uid(req));
    await staffOf(c.classId, uid(req));
    const d = await createDeck(ctx, uid(req), c);
    return { ...card("deck", d.id, d.title), cardCount: d.cardCount };
  });

  app.post("/internal/edu/quizzes", inst, async (req) => {
    const t = now();
    const b = parse(partialPatch(QuizInput).extend(WithId), req.body);
    if (b.id) {
      const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, b.id));
      if (!q || !(await canWriteObject(ctx.db, q, uid(req)))) throw notFound("Quiz not found");
      if (b.questions) validateQuestions(b.questions);
      const { id: _i, classId: _c, ...rest } = b;
      if (rest.setId && rest.setId !== q.setId) await writableSet(rest.setId, uid(req));
      const [row] = await ctx.db.update(quizzes).set({ ...rest, updatedAt: t }).where(eq(quizzes.id, q.id)).returning();
      return card(row!.mode === "test" ? "test" : "quiz", row!.id, row!.title);
    }
    const c = parse(QuizInput, req.body);
    validateQuestions(c.questions);
    if (c.setId) await writableSet(c.setId, uid(req));
    await staffOf(c.classId, uid(req));
    const [q] = await ctx.db.insert(quizzes).values({ ...c, ownerId: uid(req), setId: c.setId ?? null, classId: c.classId ?? null, timeLimitSec: c.timeLimitSec ?? null, examFormat: c.examFormat ?? null, createdAt: t, updatedAt: t }).returning();
    return { ...card(q!.mode === "test" ? "test" : "quiz", q!.id, q!.title), questionCount: q!.questions.length };
  });

  app.post("/internal/edu/plans", inst, async (req) => {
    const b = parse(partialPatch(PlanInput).extend(WithId), req.body);
    const examAt = b.examAt === undefined ? undefined : b.examAt ? new Date(b.examAt) : null;
    if (b.id) {
      const [p] = await ctx.db.select().from(studyPlans).where(and(eq(studyPlans.id, b.id), eq(studyPlans.ownerId, uid(req))));
      if (!p) throw notFound("Plan not found");
      const { id: _i, examAt: _e, ...rest } = b;
      const [row] = await ctx.db.update(studyPlans).set({ ...rest, ...(examAt !== undefined ? { examAt } : {}) }).where(eq(studyPlans.id, p.id)).returning();
      return card("plan", row!.id, row!.title);
    }
    const c = parse(PlanInput, req.body);
    if (c.setId) await writableSet(c.setId, uid(req));
    const [p] = await ctx.db.insert(studyPlans).values({ ownerId: uid(req), title: c.title, setId: c.setId ?? null, examAt: examAt ?? null, items: c.items, createdAt: now() }).returning();
    return card("plan", p!.id, p!.title);
  });

  app.post("/internal/edu/assignments", inst, async (req) => {
    const b = parse(partialPatch(AssignmentInput).extend({ ...WithId, classId: Id.optional() }), req.body);
    if (b.id) {
      const a = await staffAssignment(b.id, uid(req));
      const { id: _i, classId: _c, ...rest } = b;
      // Same school locks as the app route (PATCH /v1/edu/assignments/:id): the agent may not loosen what the school locked.
      if (rest.policy && a.classId) { const [c] = await ctx.db.select().from(classes).where(eq(classes.id, a.classId)); if (c) assertNotLocked(await classSchoolPolicy(ctx.db, c), rest.policy); }
      const row = await updateAssignment(ctx, a, uid(req), rest);
      return { ...assignmentCard(row), status: row.status, ...(row.classId ? {} : { personal: true }) };
    }
    // No class: a personal grading batch (contract §2.9), published at once and owned by the caller.
    if (!b.classId) {
      const { classId: _c, id: _i, ...rest } = b;
      const a = await createAssignment(ctx, null, uid(req), parse(AssignmentInput.omit({ quizId: true, policy: true, dueAt: true }), rest));
      return { ...assignmentCard(a), status: a.status, personal: true };
    }
    const { cls } = await requireClass(ctx.db, b.classId, uid(req), { staff: true });
    const input = parse(AssignmentInput, req.body);
    assertNotLocked(await classSchoolPolicy(ctx.db, cls), input.policy);
    const a = await createAssignment(ctx, b.classId, uid(req), input);
    return { ...card("assignment", a.id, a.title), status: a.status };
  });

  app.post("/internal/edu/rubric", inst, async (req) => {
    const b = parse(RubricPut.extend({ assignmentId: Id }), req.body);
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, b.assignmentId));
    const role = a ? await assignmentRole(ctx.db, a, uid(req)) : null;
    if (!a || !role) throw notFound("Assignment not found");
    if (!isStaff(role)) throw forbidden("Only the class's teachers can edit the rubric");
    const r = await replaceRubric(ctx, a, b.items);
    return { ...assignmentCard(a), items: r.items, affected: r.affected };
  });

  // ── sources → chunks (+ embeddings) ────────────────────────────────────────
  app.post<{ Params: { id: string } }>("/internal/edu/sets/:id/sources", { preHandler: hooks.requireInstance, bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const s = await writableSet(parse(Id, req.params.id), uid(req));
    const b = parse(z.object({
      sourceId: Id.optional(), kind: z.enum(["file", "url", "youtube", "topic", "class_material", "capture"]).default("file"),
      title: z.string().max(300).default(""), ref: z.string().max(2000).default(""),
      pages: z.array(z.object({ page: z.number().int().min(1).nullable().optional(), text: z.string().max(200_000) })).max(2000),
    }), req.body);
    const t = now();
    let sourceId = b.sourceId;
    if (sourceId) {
      const [src] = await ctx.db.select().from(studySources).where(and(eq(studySources.id, sourceId), eq(studySources.setId, s.id)));
      if (!src) throw notFound("Source not found");
      await ctx.db.delete(studyChunks).where(eq(studyChunks.sourceId, sourceId));
    } else {
      const [src] = await ctx.db.insert(studySources).values({ setId: s.id, kind: b.kind, title: b.title || b.ref.slice(0, 120) || "Source", ref: b.ref, status: "pending", createdAt: t }).returning();
      sourceId = src!.id;
    }
    const rows: { ord: number; page: number | null; text: string }[] = [];
    for (const p of b.pages) for (const c of chunkText(p.text)) rows.push({ ord: rows.length, page: p.page ?? null, text: c });
    const inserted = rows.length ? await ctx.db.insert(studyChunks).values(rows.map((r) => ({ ...r, setId: s.id, sourceId: sourceId!, createdAt: t }))).returning({ id: studyChunks.id, text: studyChunks.text }) : [];
    let embedded = 0;
    let embedError: string | null = null;
    if (ctx.edu.embedder && inserted.length && (await hasVector())) {
      try {
        for (let i = 0; i < inserted.length; i += 64) {
          const batch = inserted.slice(i, i + 64);
          const vecs = await ctx.edu.embedder.embed(uid(req), batch.map((x) => x.text));
          for (const [j, v] of vecs.entries()) {
            if (v.length !== ctx.edu.embedder.dims) throw new Error(`embedding has ${v.length} dims, want ${ctx.edu.embedder.dims}`);
            await ctx.db.execute(sql`update study_chunks set embedding = ${`[${v.join(",")}]`}::vector where id = ${batch[j]!.id}`);
            embedded++;
          }
        }
      } catch (err) {
        embedError = (err as Error).message.slice(0, 200);
        req.log.warn({ err: embedError }, "chunk embedding failed; full-text search still works");
      }
    }
    const chars = b.pages.reduce((n, p) => n + p.text.length, 0);
    await ctx.db.update(studySources).set({ status: "ready", pages: b.pages.length, textChars: chars, error: null }).where(eq(studySources.id, sourceId));
    await ctx.db.update(studySets).set({ updatedAt: t }).where(eq(studySets.id, s.id));
    return { sourceId, chunks: inserted.length, embedded, ...(embedError ? { embedError } : {}) };
  });

  app.post("/internal/edu/search", inst, async (req) => {
    const b = parse(z.object({ setId: Id.optional(), classId: Id.optional(), query: z.string().trim().min(1).max(2000), k: z.number().int().min(1).max(50).default(8) }), req.body);
    const u = uid(req);
    let setIds: string[];
    if (b.setId) {
      const [s] = await ctx.db.select().from(studySets).where(eq(studySets.id, b.setId));
      if (!s || !(await canReadObject(ctx.db, s, u))) throw notFound("Study set not found");
      setIds = [s.id];
    } else if (b.classId) {
      const { cls } = await requireClass(ctx.db, b.classId, u);
      // School classes: published material lives in the class space; enterprise retrieval enforces both keys.
      const spaceHits = await searchClassSpace(ctx, cls, u, b.query, b.k);
      if (spaceHits?.length) return spaceHits;
      setIds = (await ctx.db.select({ id: studySets.id }).from(studySets).where(eq(studySets.classId, b.classId))).map((r) => r.id);
    } else setIds = (await ctx.db.select({ id: studySets.id }).from(studySets).where(and(eq(studySets.ownerId, u), isNull(studySets.archivedAt)))).map((r) => r.id);
    if (!setIds.length) return [];
    const inSets = sql`set_id in (${sql.join(setIds.map((i) => sql`${i}::uuid`), sql`, `)})`;
    const hits = new Map<number, { text: string; sourceId: string; page: number | null; score: number }>();
    if (ctx.edu.embedder && (await hasVector())) {
      try {
        const [v] = await ctx.edu.embedder.embed(u, [b.query], "query");
        if (v) {
          const rows = await ctx.db.execute<{ id: number; text: string; source_id: string; page: number | null; score: number }>(sql`
            select id, text, source_id, page, (1 - (embedding <=> ${`[${v.join(",")}]`}::vector))::float8 as score
            from study_chunks where ${inSets} and embedding is not null order by embedding <=> ${`[${v.join(",")}]`}::vector limit ${b.k}`);
          for (const r of rows) hits.set(Number(r.id), { text: r.text, sourceId: r.source_id, page: r.page, score: r.score });
        }
      } catch (err) { req.log.warn({ err: String(err) }, "vector search failed; using full-text"); }
    }
    if (hits.size < b.k) {
      const rows = await ctx.db.execute<{ id: number; text: string; source_id: string; page: number | null; score: number }>(sql`
        select id, text, source_id, page, ts_rank(to_tsvector('simple', text), websearch_to_tsquery('simple', ${b.query}))::float8 as score
        from study_chunks where ${inSets} and to_tsvector('simple', text) @@ websearch_to_tsquery('simple', ${b.query})
        order by score desc limit ${b.k}`);
      for (const r of rows) if (!hits.has(Number(r.id))) hits.set(Number(r.id), { text: r.text, sourceId: r.source_id, page: r.page, score: r.score });
    }
    if (hits.size < b.k) {
      const words = b.query.toLowerCase().split(/\W+/).filter((w) => w.length > 2).slice(0, 8);
      if (words.length) {
        const any = sql.join(words.map((w) => sql`text ilike ${`%${w.replace(/[%_\\]/g, "\\$&")}%`}`), sql` or `);
        const rows = await ctx.db.execute<{ id: number; text: string; source_id: string; page: number | null }>(sql`select id, text, source_id, page from study_chunks where ${inSets} and (${any}) limit ${b.k * 3}`);
        for (const r of rows) {
          if (hits.size >= b.k) break;
          if (hits.has(Number(r.id))) continue;
          const lower = r.text.toLowerCase();
          hits.set(Number(r.id), { text: r.text, sourceId: r.source_id, page: r.page, score: (words.filter((w) => lower.includes(w)).length / words.length) * 0.01 });
        }
      }
    }
    const top = [...hits.values()].sort((x, y) => y.score - x.score).slice(0, b.k);
    // The source's title so citations read "(notes.pdf, p. 3)" (fix spec edu-agent-cards F3): one lookup of the hits.
    const ids = [...new Set(top.map((h) => h.sourceId))];
    const titles = new Map(ids.length ? (await ctx.db.select({ id: studySources.id, title: studySources.title }).from(studySources)
      .where(inArray(studySources.id, ids))).map((r) => [r.id, r.title]) : []);
    return top.map((h) => ({ ...h, sourceTitle: titles.get(h.sourceId) ?? null }));
  });

  // ── read ───────────────────────────────────────────────────────────────────
  app.get("/internal/edu/context", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const u = uid(req);
    const sets = await ctx.db.select().from(studySets).where(and(eq(studySets.ownerId, u), isNull(studySets.archivedAt))).orderBy(desc(studySets.updatedAt)).limit(20);
    const mem = await ctx.db.select({ c: classes, role: classMembers.role }).from(classMembers).innerJoin(classes, eq(classes.id, classMembers.classId))
      .where(and(eq(classMembers.userId, u), eq(classMembers.status, "active"), isNull(classes.archivedAt)));
    const schools = await schoolPolicies(ctx.db, mem.map((m) => m.c.orgId));
    const clsPolicy = (c: (typeof mem)[number]["c"], extra?: Partial<typeof c.policy> | null) =>
      classPolicyView({ policy: { ...c.policy, ...(extra ?? {}) } }, c.orgId ? schools.get(c.orgId) ?? null : null).policy;
    const studentClasses = mem.filter((m) => m.role === "student");
    const t = ctx.clock.now();
    const active = studentClasses.length ? await ctx.db.select({ a: assignments, s: submissions }).from(assignments)
      .leftJoin(submissions, and(eq(submissions.assignmentId, assignments.id), eq(submissions.studentId, u)))
      .where(and(inArray(assignments.classId, studentClasses.map((m) => m.c.id)), eq(assignments.status, "published"))) : [];
    const activeAssignments = active.filter(({ a, s }) => (!a.dueAt || a.dueAt.getTime() > t - 86_400_000) && (!s || ["missing", "submitted", "returned"].includes(s.status)))
      .map(({ a, s }) => {
        const cls = mem.find((m) => m.c.id === a.classId)!.c;
        const policy = clsPolicy(cls, a.policy); // school locks clamp class + assignment overrides
        return { id: a.id, classId: a.classId, className: cls.name, title: a.title, kind: a.kind, dueAt: a.dueAt?.toISOString() ?? null, status: s?.status ?? "missing", policy };
      });
    // The strictest policy among active assignments governs the tutor (Socratic enforcement, contract §5).
    const strict = activeAssignments.find((x) => !x.policy.allowFinalAnswers) ?? activeAssignments.find((x) => x.policy.tutorMode !== "student_choice");
    const policy = strict ? { ...strict.policy, source: { assignmentId: strict.id, classId: strict.classId } } : { ...DEFAULT_CLASS_POLICY, source: null };
    const profile = await getProfile(ctx, u);
    return {
      sets: sets.map((s) => ({ id: s.id, title: s.title, subject: s.subject, level: s.level, classId: s.classId })),
      classes: mem.map((m) => ({ id: m.c.id, name: m.c.name, subject: m.c.subject, role: m.role, policy: clsPolicy(m.c) })),
      activeAssignments, policy,
      // Who they are on Vixi AI for Education (sign-up / Learn first-run): the agent keeps the tools that role uses
      // every day eager and names the role in its prompt section (fix spec edu-agent-cards C1).
      profile: { role: profile.role, level: profile.level },
      // Class tools exactly when the API allows classes (EDU_CLASSES_ENABLED, or a school-org member: canUseClasses).
      // aiGrading: the teacher's plan can start AI grading (Plus/Pro); the agent says so up front instead of a 403.
      features: { classes: canUseClasses({ envOn: ctx.env.EDU_CLASSES_ENABLED, school: await schoolMembership(ctx.db, u) }), aiGrading: await canGrade(ctx, u) },
      // Vixi AI School: content filter / no web browsing (under 13), applied by the agent's prompt section and guard.
      safety: await eduSafety(ctx, u),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { status?: string } }>("/internal/edu/classes/:id/submissions", inst, async (req) => {
    const { cls } = await requireClass(ctx.db, parse(Id, req.params.id), uid(req), { staff: true });
    const status = req.query.status ? parse(z.enum(["missing", "submitted", "grading", "graded", "reviewed", "released", "returned"]), req.query.status) : null;
    const rows = await ctx.db.select({ s: submissions, title: assignments.title }).from(submissions).innerJoin(assignments, eq(assignments.id, submissions.assignmentId))
      .where(status ? and(eq(assignments.classId, cls.id), eq(submissions.status, status)) : eq(assignments.classId, cls.id)).limit(2000);
    const grades = await gradesFor(ctx.db, rows.map((r) => r.s.id));
    return rows.map(({ s, title }) => ({ ...submissionDto(ctx, s, grades.filter((g) => g.submissionId === s.id)), assignmentTitle: title }));
  });

  app.get<{ Params: { classId: string } }>("/internal/edu/insights/:classId", inst, async (req) => {
    const { cls } = await requireClass(ctx.db, parse(Id, req.params.classId), uid(req), { staff: true });
    return classInsights(ctx, cls.id);
  });

  // ── object reads (export_pdf by id, edits): same access as the /v1 GETs; answers only for owner / class staff ──
  async function readable<T extends { ownerId: string; classId: string | null }>(row: T | undefined, what: string, userId: string) {
    const access = row ? await canReadObject(ctx.db, row, userId) : null;
    if (!row || !access) throw notFound(`${what} not found`);
    return { row, canKey: access.owner || isStaff(access.role) };
  }

  app.get<{ Params: { id: string }; Querystring: { key?: string } }>("/internal/edu/quizzes/:id", inst, async (req) => {
    const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, parse(Id, req.params.id)));
    const { row, canKey } = await readable(q, "Quiz", uid(req));
    if (row.assignmentId && !canKey) {
      const [a] = await ctx.db.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, row.assignmentId));
      if (!a || a.status === "draft") throw notFound("Quiz not found");
    }
    return quizDto(row, canKey && req.query.key !== "0");
  });

  app.get<{ Params: { id: string } }>("/internal/edu/decks/:id", inst, async (req) => {
    const [d] = await ctx.db.select().from(decks).where(eq(decks.id, parse(Id, req.params.id)));
    const { row } = await readable(d, "Deck", uid(req));
    return { ...deckDto(row), cards: (await deckCards(ctx, row.id)).map((c) => cardDto(ctx, c)) };
  });

  async function readableSet(setId: string, userId: string) {
    const [s] = await ctx.db.select().from(studySets).where(eq(studySets.id, setId));
    return (await readable(s, "Study set", userId)).row;
  }

  app.get<{ Params: { id: string } }>("/internal/edu/notes/:id", inst, async (req) => {
    const [n] = await ctx.db.select().from(notes).where(eq(notes.id, parse(Id, req.params.id)));
    if (!n) throw notFound("Notes not found");
    await readableSet(n.setId, uid(req)).catch(() => { throw notFound("Notes not found"); });
    return notesDto(n);
  });

  app.get<{ Params: { id: string } }>("/internal/edu/plans/:id", inst, async (req) => {
    const [p] = await ctx.db.select().from(studyPlans).where(and(eq(studyPlans.id, parse(Id, req.params.id)), eq(studyPlans.ownerId, uid(req))));
    if (!p) throw notFound("Plan not found");
    return planDto(p);
  });

  app.get<{ Params: { id: string } }>("/internal/edu/sets/:id", inst, async (req) => {
    const s = await readableSet(parse(Id, req.params.id), uid(req));
    const [sources, ns, ds, qs, ps] = await Promise.all([
      ctx.db.select().from(studySources).where(eq(studySources.setId, s.id)).orderBy(asc(studySources.createdAt)),
      ctx.db.select().from(notes).where(eq(notes.setId, s.id)).orderBy(desc(notes.updatedAt)),
      ctx.db.select().from(decks).where(eq(decks.setId, s.id)).orderBy(desc(decks.updatedAt)),
      ctx.db.select().from(quizzes).where(eq(quizzes.setId, s.id)).orderBy(desc(quizzes.updatedAt)),
      ctx.db.select().from(studyPlans).where(and(eq(studyPlans.setId, s.id), eq(studyPlans.ownerId, uid(req)))).orderBy(desc(studyPlans.createdAt)),
    ]);
    return {
      ...setDto(s), sources: sources.map(sourceDto), notes: ns.map((n) => ({ id: n.id, title: n.title, depth: n.depth, updatedAt: n.updatedAt.toISOString() })),
      decks: ds.map(deckDto), quizzes: qs.map((q) => ({ id: q.id, title: q.title, mode: q.mode, questionCount: q.questions.length, assignmentId: q.assignmentId })),
      plans: ps.map(planDto),
    };
  });

  /**
   * The caller's recent wrong quiz answers (question + response + expected) and cards they lapsed on or rated
   * "again", for make_flashcards / make_quiz `from_mistakes`. Answers of test/assignment quizzes appear only once
   * their key is revealed to the caller (finished non-assignment tests; owners and class staff always).
   */
  app.get<{ Querystring: { setId?: string; classId?: string; limit?: string } }>("/internal/edu/mistakes", inst, async (req) => {
    const u = uid(req);
    const setId = req.query.setId ? parse(Id, req.query.setId) : null;
    const classId = req.query.classId ? parse(Id, req.query.classId) : null;
    const limit = req.query.limit ? parse(z.coerce.number().int().min(1).max(100), req.query.limit) : 30;
    if (setId) await readableSet(setId, u);
    if (classId) await requireClass(ctx.db, classId, u);
    const quizScope = setId ? sql`q.set_id = ${setId}::uuid` : classId
      ? sql`(q.class_id = ${classId}::uuid or q.assignment_id in (select id from assignments where class_id = ${classId}::uuid))` : sql`true`;
    const atts = await ctx.db.execute<{ id: string; quiz_id: string; finished_at: Date | null; started_at: Date; answers: unknown }>(sql`
      select qa.id, qa.quiz_id, qa.finished_at, qa.started_at, qa.answers from quiz_attempts qa join quizzes q on q.id = qa.quiz_id
      where qa.user_id = ${u}::uuid and ${quizScope} order by coalesce(qa.finished_at, qa.started_at) desc limit 50`);
    const quizRows = atts.length ? await ctx.db.select().from(quizzes).where(inArray(quizzes.id, [...new Set(atts.map((x) => x.quiz_id))])) : [];
    const keyFor = new Map<string, boolean>();
    for (const q of quizRows) {
      const access = await canReadObject(ctx.db, q, u);
      keyFor.set(q.id, !!access && (access.owner || isStaff(access.role)));
    }
    const out: EduMistakes["mistakes"] = [];
    const seen = new Set<string>();
    for (const att of atts) {
      const q = quizRows.find((x) => x.id === att.quiz_id);
      if (!q) continue;
      const revealed = keyFor.get(q.id) || (!q.assignmentId && (q.mode === "practice" || !!att.finished_at));
      if (!revealed) continue;
      for (const ans of (att.answers as typeof quizAttempts.$inferSelect["answers"]) ?? []) {
        if (ans.correct || seen.has(`${q.id}:${ans.questionId}`)) continue;
        const qq = q.questions.find((x) => x.id === ans.questionId);
        if (!qq) continue;
        seen.add(`${q.id}:${ans.questionId}`);
        out.push({
          questionId: qq.id, quizId: q.id, quizTitle: q.title, kind: qq.kind, prompt_md: qq.prompt_md, expected: expectedText(qq) ?? null,
          response: ans.response, topic: qq.topic ?? null, ...(qq.explanation_md ? { explanation_md: qq.explanation_md } : {}), at: ans.at,
        });
      }
      if (out.length >= limit) break;
    }
    const deckScope = setId ? sql`d.set_id = ${setId}::uuid` : classId ? sql`d.class_id = ${classId}::uuid` : sql`true`;
    const cardRows = await ctx.db.execute<{ card_id: string; deck_id: string; deck_title: string; front_md: string; back_md: string; lapses: number; last_review: Date | null; last_rating: number | null }>(sql`
      select c.id as card_id, d.id as deck_id, d.title as deck_title, c.front_md, c.back_md, cs.lapses, cs.last_review,
        (select rating from review_log r where r.card_id = c.id and r.user_id = ${u}::uuid order by r.reviewed_at desc limit 1) as last_rating
      from card_states cs join cards c on c.id = cs.card_id join decks d on d.id = c.deck_id
      where cs.user_id = ${u}::uuid and ${deckScope} and (cs.lapses > 0 or exists (
        select 1 from review_log r where r.card_id = c.id and r.user_id = ${u}::uuid and r.rating = 1 and r.reviewed_at > ${new Date(ctx.clock.now() - 30 * 86_400_000).toISOString()}::timestamptz))
      order by cs.last_review desc nulls last limit ${limit}`);
    const result: EduMistakes = {
      mistakes: out.slice(0, limit),
      cards: cardRows.map((r) => ({
        cardId: r.card_id, deckId: r.deck_id, deckTitle: r.deck_title, front_md: r.front_md, back_md: r.back_md, lapses: Number(r.lapses),
        lastRating: r.last_rating === null ? null : Number(r.last_rating), lastReview: r.last_review ? new Date(r.last_review).toISOString() : null,
      })),
    };
    return result;
  });

  // ── grading ────────────────────────────────────────────────────────────────
  const assignmentRef = (a: AssignmentRow) => {
    const c = assignmentCard(a);
    return { assignment: { id: a.id, title: a.title, url: c.url }, cardMarkdown: c.cardMarkdown };
  };

  /** Scores so far for the job's submissions: average of fully graded ones, most applied rubric items, low confidence. */
  async function gradingSummary(a: AssignmentRow, scope: { submissionIds?: string[] }): Promise<GradingSummary> {
    const qs = await assignmentQuestions(ctx.db, a);
    const subs = (await ctx.db.select({ id: submissions.id, status: submissions.status }).from(submissions).where(eq(submissions.assignmentId, a.id)))
      .filter((s) => (scope.submissionIds ? scope.submissionIds.includes(s.id) : s.status !== "missing"));
    const grades = await gradesFor(ctx.db, subs.map((s) => s.id));
    const rubric = await rubricFor(ctx.db, a.id);
    const totals: number[] = [];
    for (const s of subs) {
      const mine = grades.filter((g) => g.submissionId === s.id);
      if (qs.length && mine.length >= qs.length && mine.every((g) => g.score !== null)) totals.push(mine.reduce((t, g) => t + g.score!, 0));
    }
    const counts = new Map<string, number>();
    for (const g of grades) for (const id of g.appliedItems) counts.set(id, (counts.get(id) ?? 0) + 1);
    const topItems = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).flatMap(([itemId, count]) => {
      const it = rubric.find((r) => r.id === itemId);
      return it ? [{ itemId, questionId: it.questionId, label: it.label, points: it.points, kind: it.kind, count }] : [];
    });
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return {
      submissions: subs.length, graded: totals.length, maxPoints: r2(qs.reduce((t, q) => t + q.points, 0)),
      avgScore: totals.length ? r2(totals.reduce((t, x) => t + x, 0) / totals.length) : null,
      lowConfidence: grades.filter((g) => g.status === "ai" && g.aiConfidence !== null && g.aiConfidence < LOW_CONFIDENCE).length,
      pending: grades.filter((g) => g.status === "pending").length, topItems,
    };
  }

  app.post("/internal/edu/grade", inst, async (req, reply) => {
    const b = parse(z.object({ assignmentId: Id, submissionIds: z.array(Id).max(1000).optional() }), req.body);
    const a = await staffAssignment(b.assignmentId, uid(req));
    const job = await ctx.edu.grader.createJob(a, uid(req), { submissionIds: b.submissionIds });
    const out: InternalGradingJob = { jobId: job.id, job: jobDto(job), ...assignmentRef(a) };
    return reply.status(202).send(out);
  });

  app.get<{ Params: { id: string } }>("/internal/edu/grading-jobs/:id", inst, async (req) => {
    const [j] = await ctx.db.select().from(gradingJobs).where(eq(gradingJobs.id, parse(Id, req.params.id)));
    if (!j) throw notFound("Job not found");
    const a = await staffAssignment(j.assignmentId, uid(req)).catch(() => { throw notFound("Job not found"); });
    const out: InternalGradingJob = { jobId: j.id, job: jobDto(j), ...assignmentRef(a), summary: await gradingSummary(a, j.scope) };
    return out;
  });

  // ── whole-class scans: split + roster match proposal, then confirm (mirrors /v1/edu/assignments/:id/bulk) ──
  const FileRef = z.object({ fileId: z.string().max(200).optional(), blob: z.string().max(200).optional(), studentName: z.string().max(200).optional(), filename: z.string().max(300).optional() })
    .refine((f) => f.blob || f.fileId, "blob (or fileId) is required");

  app.post("/internal/edu/submissions/bulk", inst, async (req) => {
    const b = parse(z.object({
      assignmentId: Id, files: z.array(FileRef).min(1).max(200),
      split: z.enum(["per_file", "pages_per_student"]).default("per_file"), pagesPerStudent: z.number().int().min(1).max(50).optional(),
      matchBy: z.enum(["name_box", "filename"]).optional(),
    }), req.body);
    const a = await staffAssignment(b.assignmentId, uid(req));
    if (b.split === "pages_per_student" && !b.pagesPerStudent) throw invalid("pagesPerStudent is required with split pages_per_student");
    const items = b.files.map((f) => ({ key: (f.blob ?? f.fileId)!, studentName: f.studentName, filename: f.filename }));
    const matchBy = b.matchBy ?? (b.split === "per_file" && items.every((i) => i.filename) ? "filename" : "name_box");
    const draft = await bulkDraft(ctx, a, uid(req), { items, split: b.split, pagesPerStudent: b.pagesPerStudent, matchBy });
    const roster = await classRoster(ctx, a.classId);
    const matched = draft.filter((d) => d.studentId).length;
    return {
      ...(a.classId ? {} : { personal: true }),
      draft: draft.map((d) => ({ ...d, pages: d.pages.map((p) => ({ ...p, url: ctx.blobs.signedUrl(p.blob) })) })),
      matched, unmatched: draft.length - matched, allMatched: draft.length > 0 && matched === draft.length,
      roster: roster.map((r) => ({ id: r.id, name: r.name })), ...assignmentRef(a),
    };
  });

  app.post("/internal/edu/submissions/bulk/confirm", inst, async (req) => {
    const b = parse(DraftInput.extend({ assignmentId: Id }), req.body);
    const a = await staffAssignment(b.assignmentId, uid(req));
    const keys = [...new Set(b.draft.flatMap((d) => d.pages.map((p) => p.blob)))];
    const owned = await ctx.db.select({ key: blobs.key }).from(blobs).where(and(inArray(blobs.key, keys), eq(blobs.ownerId, uid(req))));
    if (owned.length !== keys.length) throw notFound("Page image not found");
    const rows = await confirmDraft(ctx, a, b.draft);
    await logEvent(ctx.db, { userId: uid(req), kind: "submission", at: now(), classId: a.classId, payload: { assignmentId: a.id, imported: rows.length, source: "agent_bulk" } });
    return {
      submissions: rows.map((s) => ({ id: s.id, studentId: s.studentId, studentName: s.studentName, pages: s.pages.length })),
      unmatched: rows.filter((s) => !s.studentId).length, ...assignmentRef(a),
    };
  });

  /** Files the instance uploaded with POST /internal/blobs become submissions (one file per student). */
  app.post("/internal/edu/submissions/import", inst, async (req) => {
    const b = parse(z.object({
      assignmentId: Id,
      files: z.array(z.object({ fileId: z.string().max(200).optional(), blob: z.string().max(200).optional(), studentName: z.string().max(200).optional(), filename: z.string().max(300).optional() })
        .refine((f) => f.blob || f.fileId, "blob (or fileId) is required")).min(1).max(200),
    }), req.body);
    const a = await staffAssignment(b.assignmentId, uid(req));
    const items = b.files.map((f) => ({ key: (f.blob ?? f.fileId)!, studentName: f.studentName, filename: f.filename }));
    const draft = await bulkDraft(ctx, a, uid(req), { items, split: "per_file", matchBy: items.some((i) => i.filename) ? "filename" : "name_box" });
    const rows = await confirmDraft(ctx, a, draft.map((d) => ({ studentId: d.studentId, studentName: d.studentName, pages: d.pages })));
    await logEvent(ctx.db, { userId: uid(req), kind: "submission", at: now(), classId: a.classId, payload: { assignmentId: a.id, imported: rows.length, source: "agent" } });
    return {
      assignment: assignmentDto(a, true), ...assignmentCard(a),
      submissions: rows.map((s) => ({ id: s.id, studentId: s.studentId, studentName: s.studentName, pages: s.pages.length })),
      unmatched: rows.filter((s) => !s.studentId).length,
    };
  });

  // ── personal batches + LMS through the teacher's own login (contract §2.9) ──
  app.get<{ Params: { id: string } }>("/internal/edu/assignments/:id/summary", inst, async (req) => {
    const u = uid(req);
    const a = await staffAssignment(parse(Id, req.params.id), u);
    return { ...(await batchSummary(ctx, a, u)), ...assignmentCard(a) };
  });
  app.post<{ Params: { id: string } }>("/internal/edu/assignments/:id/passback", inst, async (req) => {
    const a = await staffAssignment(parse(Id, req.params.id), uid(req));
    if (a.classId) throw invalid("Class assignments pass grades back on release");
    const b = parse(z.object({ submissionIds: z.array(Id).min(1).max(1000).optional() }), req.body ?? {});
    return passbackBatch(ctx, a, uid(req), b.submissionIds);
  });
  const Provider = z.enum(["classroom", "canvas"]);
  const CourseId = z.string().trim().min(1).max(200);
  app.get<{ Params: { provider: string } }>("/internal/edu/lms/:provider/courses", inst, async (req) => {
    const courses = await (await ctx.edu.lms(uid(req), parse(Provider, req.params.provider))).courses();
    return courses.map((c) => ({ id: c.id, name: c.name, ...(c.section ? { section: c.section } : {}), ...(c.studentCount !== undefined ? { students: c.studentCount } : {}), url: c.url }));
  });
  app.get<{ Params: { provider: string; courseId: string } }>("/internal/edu/lms/:provider/courses/:courseId/work", inst, async (req) =>
    lmsWork(ctx, uid(req), parse(Provider, req.params.provider), parse(CourseId, req.params.courseId)));
  app.post<{ Params: { provider: string } }>("/internal/edu/lms/:provider/import", inst, async (req) => {
    const b = parse(z.object({ courseId: CourseId, workId: CourseId }), req.body);
    const r = await importLmsWork(ctx, uid(req), parse(Provider, req.params.provider), b.courseId, b.workId);
    return { ...(await batchDto(ctx, r.batch)), imported: r.imported, ...assignmentCard(r.batch) };
  });

  app.post("/internal/edu/events", inst, async (req, reply) => {
    const b = parse(z.object({
      kind: z.enum(["tutor_turn", "card_review", "quiz_answer", "quiz_done", "submission", "capture"]), classId: Id.nullable().optional(), setId: Id.nullable().optional(),
      topicKey: z.string().max(120).nullable().optional(), payload: z.record(z.string(), z.unknown()).default({}),
    }), req.body);
    if (b.classId && !(await classRole(ctx.db, b.classId, uid(req)))) throw notFound("Class not found");
    if (JSON.stringify(b.payload).length > 16_000) throw invalid("payload too large");
    await logEvent(ctx.db, { userId: uid(req), kind: b.kind, at: now(), classId: b.classId ?? null, setId: b.setId ?? null, topicKey: b.topicKey ?? null, payload: b.payload });
    return reply.status(204).send();
  });
}
