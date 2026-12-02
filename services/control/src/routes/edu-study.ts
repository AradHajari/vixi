// Study API (docs/education/CONTRACT.md §2.1): sets, sources, notes, decks, review (FSRS), quizzes and attempts
// (server-side checking + short-answer judge), plans, mastery, streaks, home.
import type { Rating } from "@hermes/protocol";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { partialPatch } from "@hermes/protocol";
import type { Ctx } from "../context";
import {
  assignments, cards, cardStates, classes, classMembers, decks, mastery, notes, quizAttempts, quizzes, reviewLog,
  questionGrades, studyPlans, studySets, studySources, submissions, users,
} from "../db/schema";
import type { StoredAnswer } from "../db/edu-schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { conflict, forbidden, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { canReadObject, canWriteObject, classRole, isStaff, requireClass } from "../services/edu/access";
import { checkAnswer, expectedText } from "../services/edu/check";
import { fsrsNext, fsrsPreview } from "../services/edu/fsrs";
import { assignmentQuestions, refreshSubmission } from "../services/edu/grading";
import { importCards } from "../services/edu/importer";
import { assertNotGuardianOnly } from "../services/edu/school";
import { logEvent, RATING_EVIDENCE, readStreak, touchStreak, updateMastery } from "../services/edu/progress";
import {
  appendCards, cardDto, createDeck, DeckCardInput, DeckInput, deckCards, deckDto, notesDto, PlanInput, planDto, QuizInput,
  quizDto, replaceCards, SetInput, setCounts, setDto, sourceDto, stateDto, validateQuestions,
} from "../services/edu/study";

const Id = z.string().uuid();
const id = (v: unknown) => parse(Id, v);
const tzOf = (req: FastifyRequest) => (typeof req.headers["x-timezone"] === "string" ? req.headers["x-timezone"] : null);

export function eduStudyRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const now = () => new Date(ctx.clock.now());
  const uid = (req: FastifyRequest) => userAuth(req).user.id;

  async function memberClassIds(userId: string): Promise<string[]> {
    return (await ctx.db.select({ id: classMembers.classId }).from(classMembers).where(and(eq(classMembers.userId, userId), eq(classMembers.status, "active")))).map((r) => r.id);
  }
  async function assertClassStaff(classId: string | null | undefined, userId: string) {
    if (classId) await requireClass(ctx.db, classId, userId, { staff: true });
  }

  // ── sets ───────────────────────────────────────────────────────────────────
  async function loadSet(setId: string, userId: string, write = false) {
    const [s] = await ctx.db.select().from(studySets).where(eq(studySets.id, setId));
    if (!s) throw notFound("Study set not found");
    if (write ? !(await canWriteObject(ctx.db, s, userId)) : !(await canReadObject(ctx.db, s, userId))) throw notFound("Study set not found");
    return s;
  }

  app.get("/v1/edu/sets", auth, async (req) => {
    const u = uid(req);
    const cls = await memberClassIds(u);
    const rows = await ctx.db.select().from(studySets).where(and(isNull(studySets.archivedAt), cls.length ? or(eq(studySets.ownerId, u), inArray(studySets.classId, cls)) : eq(studySets.ownerId, u)))
      .orderBy(desc(studySets.updatedAt)).limit(500);
    const counts = await setCounts(ctx, rows.map((r) => r.id), u);
    return rows.map((r) => setDto(r, counts.get(r.id)));
  });

  app.post("/v1/edu/sets", auth, async (req, reply) => {
    const b = parse(SetInput, req.body);
    await assertNotGuardianOnly(ctx.db, uid(req));
    await assertClassStaff(b.classId, uid(req));
    const t = now();
    const [s] = await ctx.db.insert(studySets).values({ ownerId: uid(req), title: b.title, subject: b.subject ?? "", level: b.level ?? null, description: b.description ?? "", color: b.color ?? null, emoji: b.emoji ?? null, classId: b.classId ?? null, createdAt: t, updatedAt: t }).returning();
    return reply.status(201).send(setDto(s!));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/sets/:id", auth, async (req) => {
    const s = await loadSet(id(req.params.id), uid(req));
    const [sources, ns, ds, qs, ps, counts] = await Promise.all([
      ctx.db.select().from(studySources).where(eq(studySources.setId, s.id)).orderBy(asc(studySources.createdAt)),
      ctx.db.select().from(notes).where(eq(notes.setId, s.id)).orderBy(desc(notes.updatedAt)),
      ctx.db.select().from(decks).where(eq(decks.setId, s.id)).orderBy(desc(decks.updatedAt)),
      ctx.db.select().from(quizzes).where(eq(quizzes.setId, s.id)).orderBy(desc(quizzes.updatedAt)),
      // Plans are their owner's own (GET /edu/plans/:id is owner-only), even in a class set.
      ctx.db.select().from(studyPlans).where(and(eq(studyPlans.setId, s.id), eq(studyPlans.ownerId, uid(req)))).orderBy(desc(studyPlans.createdAt)),
      setCounts(ctx, [s.id], uid(req)),
    ]);
    const owner = s.ownerId === uid(req) || isStaff(await classRole(ctx.db, s.classId, uid(req)));
    // Students don't see quizzes of draft assignments (GET /edu/quizzes/:id is 404 for them).
    const linked = owner ? [] : qs.flatMap((q) => (q.assignmentId ? [q.assignmentId] : []));
    const drafts = new Set(linked.length ? (await ctx.db.select({ id: assignments.id }).from(assignments).where(and(inArray(assignments.id, linked), eq(assignments.status, "draft")))).map((r) => r.id) : []);
    return {
      ...setDto(s, counts.get(s.id)), sources: sources.map(sourceDto), notes: ns.map(notesDto), decks: ds.map(deckDto),
      quizzes: qs.filter((q) => !q.assignmentId || !drafts.has(q.assignmentId)).map((q) => ({ ...quizDto(q, false), questions: undefined, questionCount: q.questions.length, hasKey: owner })),
      plans: ps.map(planDto),
    };
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/sets/:id", auth, async (req) => {
    const s = await loadSet(id(req.params.id), uid(req), true);
    const b = parse(partialPatch(SetInput).extend({ archived: z.boolean().optional() }), req.body);
    if (b.classId !== undefined && b.classId !== s.classId) await assertClassStaff(b.classId, uid(req));
    const { archived, ...rest } = b;
    const [row] = await ctx.db.update(studySets).set({ ...rest, ...(archived !== undefined ? { archivedAt: archived ? now() : null } : {}), updatedAt: now() }).where(eq(studySets.id, s.id)).returning();
    return setDto(row!);
  });

  app.delete<{ Params: { id: string } }>("/v1/edu/sets/:id", auth, async (req, reply) => {
    const s = await loadSet(id(req.params.id), uid(req), true);
    await ctx.db.delete(studySets).where(eq(studySets.id, s.id));
    return reply.status(204).send();
  });

  app.post<{ Params: { id: string } }>("/v1/edu/sets/:id/sources", auth, async (req, reply) => {
    const s = await loadSet(id(req.params.id), uid(req), true);
    const b = parse(z.object({ kind: z.enum(["file", "url", "youtube", "topic", "class_material", "capture"]), ref: z.string().trim().min(1).max(2000), title: z.string().trim().max(300).default("") }), req.body);
    if (b.kind === "url" || b.kind === "youtube") {
      try { const u = new URL(b.ref); if (!/^https?:$/.test(u.protocol)) throw new Error(); } catch { throw invalid("ref must be an http(s) URL"); }
    }
    const [row] = await ctx.db.insert(studySources).values({ setId: s.id, kind: b.kind, ref: b.ref, title: b.title || b.ref.slice(0, 120), status: b.kind === "topic" ? "ready" : "pending", createdAt: now() }).returning();
    await ctx.db.update(studySets).set({ updatedAt: now() }).where(eq(studySets.id, s.id));
    return reply.status(201).send(sourceDto(row!));
  });

  app.delete<{ Params: { id: string; sid: string } }>("/v1/edu/sets/:id/sources/:sid", auth, async (req, reply) => {
    const s = await loadSet(id(req.params.id), uid(req), true);
    const del = await ctx.db.delete(studySources).where(and(eq(studySources.id, id(req.params.sid)), eq(studySources.setId, s.id))).returning();
    if (!del.length) throw notFound("Source not found");
    return reply.status(204).send();
  });

  // ── notes ──────────────────────────────────────────────────────────────────
  async function loadNotes(notesId: string, userId: string, write = false) {
    const [n] = await ctx.db.select().from(notes).where(eq(notes.id, notesId));
    if (!n) throw notFound("Notes not found");
    await loadSet(n.setId, userId, write).catch(() => { throw notFound("Notes not found"); });
    return n;
  }
  app.get<{ Params: { id: string } }>("/v1/edu/notes/:id", auth, async (req) => notesDto(await loadNotes(id(req.params.id), uid(req))));
  app.patch<{ Params: { id: string } }>("/v1/edu/notes/:id", auth, async (req) => {
    const n = await loadNotes(id(req.params.id), uid(req), true);
    const b = parse(z.object({ title: z.string().trim().min(1).max(200).optional(), bodyMd: z.string().max(400_000).optional(), depth: z.enum(["summary", "standard", "comprehensive"]).optional() }), req.body);
    const [row] = await ctx.db.update(notes).set({ ...b, updatedAt: now() }).where(eq(notes.id, n.id)).returning();
    return notesDto(row!);
  });
  app.delete<{ Params: { id: string } }>("/v1/edu/notes/:id", auth, async (req, reply) => {
    const n = await loadNotes(id(req.params.id), uid(req), true);
    await ctx.db.delete(notes).where(eq(notes.id, n.id));
    return reply.status(204).send();
  });

  // ── decks ──────────────────────────────────────────────────────────────────
  async function loadDeck(deckId: string, userId: string, write = false) {
    const [d] = await ctx.db.select().from(decks).where(eq(decks.id, deckId));
    if (!d) throw notFound("Deck not found");
    if (write ? !(await canWriteObject(ctx.db, d, userId)) : !(await canReadObject(ctx.db, d, userId))) throw notFound("Deck not found");
    return d;
  }

  app.post("/v1/edu/decks", auth, async (req, reply) => {
    const b = parse(DeckInput, req.body);
    await assertNotGuardianOnly(ctx.db, uid(req));
    if (b.setId) await loadSet(b.setId, uid(req), true);
    await assertClassStaff(b.classId, uid(req));
    return reply.status(201).send(deckDto(await createDeck(ctx, uid(req), b)));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/decks/:id", auth, async (req) => {
    const d = await loadDeck(id(req.params.id), uid(req));
    const list = await deckCards(ctx, d.id);
    const states = list.length ? await ctx.db.select().from(cardStates).where(and(eq(cardStates.userId, uid(req)), inArray(cardStates.cardId, list.map((c) => c.id)))) : [];
    const byCard = new Map(states.map((s) => [s.cardId, stateDto(s)]));
    return { ...deckDto(d), cards: list.map((c) => ({ ...cardDto(ctx, c), state: byCard.get(c.id) ?? null })) };
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/decks/:id", auth, async (req) => {
    const d = await loadDeck(id(req.params.id), uid(req), true);
    const b = parse(z.object({ title: z.string().trim().min(1).max(200).optional(), description: z.string().max(4000).optional(), setId: Id.nullable().optional() }), req.body);
    if (b.setId) await loadSet(b.setId, uid(req), true);
    const [row] = await ctx.db.update(decks).set({ ...b, updatedAt: now() }).where(eq(decks.id, d.id)).returning();
    return deckDto(row!);
  });

  app.delete<{ Params: { id: string } }>("/v1/edu/decks/:id", auth, async (req, reply) => {
    const d = await loadDeck(id(req.params.id), uid(req), true);
    await ctx.db.delete(decks).where(eq(decks.id, d.id));
    return reply.status(204).send();
  });

  app.put<{ Params: { id: string } }>("/v1/edu/decks/:id/cards", auth, async (req) => {
    const d = await loadDeck(id(req.params.id), uid(req), true);
    const b = parse(z.object({ cards: z.array(DeckCardInput).max(5000) }), req.body);
    await replaceCards(ctx, d.id, b.cards);
    return { ...deckDto((await ctx.db.select().from(decks).where(eq(decks.id, d.id)))[0]!), cards: (await deckCards(ctx, d.id)).map((c) => cardDto(ctx, c)) };
  });

  app.post<{ Params: { id: string } }>("/v1/edu/decks/:id/import", auth, async (req) => {
    const d = await loadDeck(id(req.params.id), uid(req), true);
    const b = parse(z.object({ format: z.enum(["quizlet", "anki", "csv"]), text: z.string().min(1).max(200_000), delimiter: z.string().min(1).max(8).optional() }), req.body);
    const list = importCards(b.format, b.text, b.delimiter);
    if (!list.length) throw invalid("No cards found in the text");
    await appendCards(ctx, d.id, list.map((c) => ({ ...c, kind: c.kind ?? "basic" })));
    return { added: list.length };
  });

  // ── review ─────────────────────────────────────────────────────────────────
  app.get<{ Querystring: { deckId?: string; limit?: string } }>("/v1/edu/review/due", auth, async (req) => {
    const u = uid(req);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
    let deckIds: string[];
    if (req.query.deckId) deckIds = [(await loadDeck(id(req.query.deckId), u)).id];
    else {
      const cls = await memberClassIds(u);
      deckIds = (await ctx.db.select({ id: decks.id }).from(decks).where(cls.length ? or(eq(decks.ownerId, u), inArray(decks.classId, cls)) : eq(decks.ownerId, u))).map((r) => r.id);
    }
    if (!deckIds.length) return { cards: [], counts: { new: 0, learning: 0, review: 0 } };
    const t = now();
    const rows = await ctx.db.select({ c: cards, s: cardStates }).from(cards)
      .leftJoin(cardStates, and(eq(cardStates.cardId, cards.id), eq(cardStates.userId, u)))
      .where(and(inArray(cards.deckId, deckIds), eq(cards.suspended, false), or(isNull(cardStates.cardId), lte(cardStates.due, t))))
      .orderBy(sql`${cardStates.due} asc nulls last`, asc(cards.ord)).limit(2000);
    const counts = { new: 0, learning: 0, review: 0 };
    for (const r of rows) {
      if (!r.s) counts.new++;
      else if (r.s.state === "review") counts.review++;
      else counts.learning++;
    }
    const due = rows.filter((r) => r.s);
    const fresh = rows.filter((r) => !r.s).slice(0, 20);
    return { cards: [...due, ...fresh].slice(0, limit).map((r) => ({ card: cardDto(ctx, r.c), state: r.s ? stateDto(r.s) : null })), counts };
  });

  app.post("/v1/edu/review", auth, async (req) => {
    const u = uid(req);
    const b = parse(z.object({ cardId: Id, rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), durationMs: z.number().int().min(0).max(3_600_000).optional() }), req.body);
    const [c] = await ctx.db.select().from(cards).where(eq(cards.id, b.cardId));
    if (!c) throw notFound("Card not found");
    const d = await loadDeck(c.deckId, u).catch(() => { throw notFound("Card not found"); });
    const t = now();
    const [prev] = await ctx.db.select().from(cardStates).where(and(eq(cardStates.cardId, c.id), eq(cardStates.userId, u)));
    const fsrs = { seed: c.id };
    const next = fsrsNext(prev ? stateDto(prev) : null, b.rating as Rating, t, fsrs);
    const values = {
      due: new Date(next.due), stability: next.stability, difficulty: next.difficulty, elapsedDays: next.elapsedDays, scheduledDays: next.scheduledDays,
      reps: next.reps, lapses: next.lapses, state: next.state, step: next.step ?? null, lastReview: t,
    };
    await ctx.db.insert(cardStates).values({ cardId: c.id, userId: u, ...values, createdAt: t }).onConflictDoUpdate({ target: [cardStates.cardId, cardStates.userId], set: values });
    await ctx.db.insert(reviewLog).values({
      cardId: c.id, userId: u, rating: b.rating, state: prev?.state ?? "new", due: values.due, stability: next.stability, difficulty: next.difficulty,
      elapsedDays: next.elapsedDays, scheduledDays: next.scheduledDays, reviewedAt: t, durationMs: b.durationMs ?? null, createdAt: t,
    });
    for (const tag of c.tags.slice(0, 5)) await updateMastery(ctx.db, u, tag, RATING_EVIDENCE[b.rating as Rating], t, { setId: d.setId, classId: d.classId });
    await touchStreak(ctx.db, u, t, tzOf(req));
    await logEvent(ctx.db, { userId: u, kind: "card_review", at: t, classId: d.classId, setId: d.setId, topicKey: c.tags[0] ?? null, payload: { cardId: c.id, deckId: d.id, rating: b.rating, durationMs: b.durationMs ?? null } });
    return { state: next, next: fsrsPreview(next, t, fsrs) };
  });

  // ── quizzes ────────────────────────────────────────────────────────────────
  async function loadQuiz(quizId: string, userId: string) {
    const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, quizId));
    if (!q) throw notFound("Quiz not found");
    const access = await canReadObject(ctx.db, q, userId);
    if (!access) throw notFound("Quiz not found");
    // A student sees an assignment quiz only once it is published.
    if (q.assignmentId && !access.owner && !isStaff(access.role)) {
      const [a] = await ctx.db.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, q.assignmentId));
      if (!a || a.status === "draft") throw notFound("Quiz not found");
    }
    return { q, canKey: access.owner || isStaff(access.role) };
  }
  /** Students learn correctness per answer only on non-assignment practice quizzes; tests reveal at finish. */
  const revealNow = (q: typeof quizzes.$inferSelect, canKey: boolean) => canKey || (!q.assignmentId && q.mode === "practice");
  const revealAtFinish = (q: typeof quizzes.$inferSelect, canKey: boolean) => canKey || !q.assignmentId;

  app.post("/v1/edu/quizzes", auth, async (req, reply) => {
    const b = parse(QuizInput, req.body);
    validateQuestions(b.questions);
    await assertNotGuardianOnly(ctx.db, uid(req));
    if (b.setId) await loadSet(b.setId, uid(req), true);
    await assertClassStaff(b.classId, uid(req));
    const t = now();
    const [q] = await ctx.db.insert(quizzes).values({ ...b, ownerId: uid(req), setId: b.setId ?? null, classId: b.classId ?? null, timeLimitSec: b.timeLimitSec ?? null, examFormat: b.examFormat ?? null, createdAt: t, updatedAt: t }).returning();
    return reply.status(201).send(quizDto(q!, true));
  });

  app.get<{ Params: { id: string }; Querystring: { key?: string } }>("/v1/edu/quizzes/:id", auth, async (req) => {
    const { q, canKey } = await loadQuiz(id(req.params.id), uid(req));
    return quizDto(q, canKey && req.query.key !== "0");
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/quizzes/:id", auth, async (req) => {
    const { q } = await loadQuiz(id(req.params.id), uid(req));
    if (!(await canWriteObject(ctx.db, q, uid(req)))) throw notFound("Quiz not found");
    const b = parse(partialPatch(QuizInput), req.body);
    if (b.questions) validateQuestions(b.questions);
    if (b.setId && b.setId !== q.setId) await loadSet(b.setId, uid(req), true);
    if (b.classId !== undefined && b.classId !== q.classId) await assertClassStaff(b.classId, uid(req));
    const [row] = await ctx.db.update(quizzes).set({ ...b, updatedAt: now() }).where(eq(quizzes.id, q.id)).returning();
    return quizDto(row!, true);
  });

  app.delete<{ Params: { id: string } }>("/v1/edu/quizzes/:id", auth, async (req, reply) => {
    const { q } = await loadQuiz(id(req.params.id), uid(req));
    if (!(await canWriteObject(ctx.db, q, uid(req)))) throw notFound("Quiz not found");
    await ctx.db.delete(quizzes).where(eq(quizzes.id, q.id));
    return reply.status(204).send();
  });

  app.post<{ Params: { id: string } }>("/v1/edu/quizzes/:id/attempts", auth, async (req, reply) => {
    const { q, canKey } = await loadQuiz(id(req.params.id), uid(req));
    if (q.assignmentId && !canKey) {
      const [a] = await ctx.db.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, q.assignmentId));
      if (a?.status !== "published") throw conflict("This assignment is not open");
    }
    const t = now();
    const max = q.questions.reduce((s, x) => s + (x.points ?? 1), 0);
    const [att] = await ctx.db.insert(quizAttempts).values({ quizId: q.id, userId: uid(req), startedAt: t, maxScore: max, createdAt: t }).returning();
    return reply.status(201).send({ id: att!.id, quizId: q.id, startedAt: t.toISOString(), max, timeLimitSec: q.timeLimitSec });
  });

  async function loadAttempt(attemptId: string, userId: string) {
    const [att] = await ctx.db.select().from(quizAttempts).where(eq(quizAttempts.id, attemptId));
    if (!att) throw notFound("Attempt not found");
    const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, att.quizId));
    if (!q) throw notFound("Attempt not found");
    const staff = q.ownerId === userId || isStaff(await classRole(ctx.db, q.classId, userId));
    if (att.userId !== userId && !staff) throw notFound("Attempt not found");
    return { att, q, canKey: staff };
  }

  app.post<{ Params: { id: string } }>("/v1/edu/attempts/:id/answer", auth, async (req) => {
    const u = uid(req);
    const { att, q, canKey } = await loadAttempt(id(req.params.id), u);
    if (att.userId !== u) throw forbidden("Not your attempt");
    if (att.finishedAt) throw conflict("Attempt already finished");
    if (q.timeLimitSec && ctx.clock.now() > att.startedAt.getTime() + (q.timeLimitSec + 30) * 1000) throw conflict("Time is up");
    const b = parse(z.object({ questionId: z.string().max(40), response: z.union([z.string().max(10_000), z.array(z.string().max(200)).max(50), z.number(), z.boolean()]), confidence: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() }), req.body);
    const question = q.questions.find((x) => x.id === b.questionId);
    if (!question) throw notFound("Question not found");
    let check = checkAnswer(question, b.response);
    let feedback: string | undefined = check.feedback_md;
    let unjudged = false;
    if (check.needsJudge) {
      try {
        const j = await ctx.edu.judge.judge(u, question, String(b.response));
        const { needsJudge: _judged, ...rest } = check;
        check = { ...rest, correct: j.correct, score: Math.round(j.score * check.max * 100) / 100 };
        feedback = j.feedback;
      } catch (err) {
        req.log.warn({ err: String(err) }, "short-answer judge failed");
        unjudged = true;
        feedback = "Vixi could not check this answer automatically; compare it with the explanation.";
      }
    }
    const t = now();
    const entry: StoredAnswer = { questionId: question.id, response: b.response, correct: check.correct, score: check.score, max: check.max, confidence: b.confidence, at: t.toISOString(), feedback, ...(unjudged ? { unjudged: true } : {}) };
    const answers = [...att.answers.filter((a) => a.questionId !== question.id), entry];
    await ctx.db.update(quizAttempts).set({ answers }).where(eq(quizAttempts.id, att.id));
    // An answer nobody could grade says nothing about what the student knows: no mastery update (it used to count as 0).
    if (!unjudged) await updateMastery(ctx.db, u, question.topic, check.max ? check.score / check.max : 0, t, { setId: q.setId, classId: q.classId });
    await touchStreak(ctx.db, u, t, tzOf(req));
    await logEvent(ctx.db, { userId: u, kind: "quiz_answer", at: t, classId: q.classId, setId: q.setId, topicKey: question.topic ?? null, payload: { quizId: q.id, attemptId: att.id, questionId: question.id, correct: check.correct, score: check.score, max: check.max, confidence: b.confidence ?? null } });
    if (!revealNow(q, canKey)) return { recorded: true, max: check.max };
    return { correct: check.correct, score: check.score, max: check.max, explanation_md: question.explanation_md, expected: check.expected, ...(feedback ? { feedback_md: feedback } : {}) };
  });

  app.post<{ Params: { id: string } }>("/v1/edu/attempts/:id/finish", auth, async (req) => {
    const u = uid(req);
    const { att, q, canKey } = await loadAttempt(id(req.params.id), u);
    if (att.userId !== u) throw forbidden("Not your attempt");
    if (att.finishedAt) throw conflict("Attempt already finished");
    const t = now();
    const byTopic: Record<string, { score: number; max: number }> = {};
    let score = 0, max = 0;
    const missed: { questionId: string; expected?: string; explanation_md?: string }[] = [];
    for (const question of q.questions) {
      const a = att.answers.find((x) => x.questionId === question.id);
      const pts = question.points ?? 1;
      max += pts;
      score += a?.score ?? 0;
      const k = question.topic ?? "general";
      byTopic[k] ??= { score: 0, max: 0 };
      byTopic[k].score += a?.score ?? 0;
      byTopic[k].max += pts;
      if (!a || !a.correct) missed.push({ questionId: question.id, expected: expectedText(question), explanation_md: question.explanation_md });
    }
    score = Math.round(score * 100) / 100;
    await ctx.db.update(quizAttempts).set({ finishedAt: t, score, maxScore: max, byTopic }).where(eq(quizAttempts.id, att.id));
    await logEvent(ctx.db, { userId: u, kind: "quiz_done", at: t, classId: q.classId, setId: q.setId, payload: { quizId: q.id, attemptId: att.id, score, max } });

    if (q.assignmentId && !canKey) {
      const submissionId = await submitQuizAttempt(q.assignmentId, u, att.id, t, att.answers);
      return { submitted: true, submissionId, max };
    }
    if (!revealAtFinish(q, canKey)) return { submitted: true, max };
    return { score, max, byTopic, missed };
  });

  /** A student's finished attempt on an assignment quiz becomes the submission, auto-graded and awaiting review. */
  async function submitQuizAttempt(assignmentId: string, studentId: string, attemptId: string, t: Date, answers: StoredAnswer[]): Promise<string> {
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, assignmentId));
    if (!a) throw notFound("Assignment not found");
    const late = !!a.dueAt && t.getTime() > a.dueAt.getTime() + ((a.policy?.lateGraceMinutes ?? 0) * 60_000);
    const [existing] = await ctx.db.select().from(submissions).where(and(eq(submissions.assignmentId, a.id), eq(submissions.studentId, studentId)));
    let subId = existing?.id;
    if (existing && ["released", "returned"].includes(existing.status)) throw conflict("Already graded and released");
    if (existing) await ctx.db.update(submissions).set({ status: "submitted", source: "tavix", submittedAt: t, late, quizAttemptId: attemptId }).where(eq(submissions.id, existing.id));
    else {
      const [stu] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, studentId));
      const [row] = await ctx.db.insert(submissions).values({ assignmentId: a.id, studentId, studentName: stu?.name ?? "", status: "submitted", source: "tavix", submittedAt: t, late, quizAttemptId: attemptId, createdAt: t }).returning();
      subId = row!.id;
    }
    const qs = await assignmentQuestions(ctx.db, a);
    for (const question of qs) {
      const ans = answers.find((x) => x.questionId === question.id);
      // A short answer the judge could not grade is left for the teacher (pending, no score), not stored as an AI 0 with full confidence.
      const v = ans?.unjudged
        ? { score: null, max: question.points, status: "pending" as const, aiModel: null, aiConfidence: null, feedbackMd: ans.feedback ?? "", updatedAt: t }
        : { score: Math.min(question.points, ans?.score ?? 0), max: question.points, status: "ai" as const, aiModel: "auto", aiConfidence: 1, feedbackMd: ans?.feedback ?? "", updatedAt: t };
      await ctx.db.insert(questionGrades).values({ submissionId: subId!, questionId: question.id, createdAt: t, ...v })
        .onConflictDoUpdate({ target: [questionGrades.submissionId, questionGrades.questionId], set: v });
    }
    await refreshSubmission(ctx.db, subId!, qs.length);
    await logEvent(ctx.db, { userId: studentId, kind: "submission", at: t, classId: a.classId, payload: { assignmentId: a.id, submissionId: subId, source: "tavix" } });
    return subId!;
  }

  app.get<{ Params: { id: string } }>("/v1/edu/attempts/:id", auth, async (req) => {
    const { att, q, canKey } = await loadAttempt(id(req.params.id), uid(req));
    const show = canKey || (att.finishedAt ? revealAtFinish(q, canKey) : revealNow(q, canKey));
    return {
      id: att.id, quizId: q.id, userId: att.userId, startedAt: att.startedAt.toISOString(), finishedAt: att.finishedAt?.toISOString() ?? null,
      max: att.maxScore, score: show ? att.score : null, byTopic: show ? att.byTopic : null,
      answers: att.answers.map((a) => (show ? a : { questionId: a.questionId, response: a.response, at: a.at, confidence: a.confidence })),
    };
  });

  // ── plans ──────────────────────────────────────────────────────────────────
  async function loadPlan(planId: string, userId: string) {
    const [p] = await ctx.db.select().from(studyPlans).where(and(eq(studyPlans.id, planId), eq(studyPlans.ownerId, userId)));
    if (!p) throw notFound("Plan not found");
    return p;
  }
  app.get<{ Params: { id: string } }>("/v1/edu/plans/:id", auth, async (req) => planDto(await loadPlan(id(req.params.id), uid(req))));
  app.patch<{ Params: { id: string } }>("/v1/edu/plans/:id", auth, async (req) => {
    const p = await loadPlan(id(req.params.id), uid(req));
    const b = parse(partialPatch(PlanInput), req.body);
    const [row] = await ctx.db.update(studyPlans).set({ ...b, examAt: b.examAt === undefined ? undefined : b.examAt ? new Date(b.examAt) : null }).where(eq(studyPlans.id, p.id)).returning();
    return planDto(row!);
  });
  /**
   * Calendar: there is no control → agent request pathway yet, so this returns an iCalendar file of the plan items
   * (`ics`) that clients import or hand to the agent; `requested:false` tells the client nothing was written remotely.
   */
  app.post<{ Params: { id: string } }>("/v1/edu/plans/:id/calendar", auth, async (req) => {
    const p = await loadPlan(id(req.params.id), uid(req));
    const b = parse(z.object({ provider: z.enum(["google", "outlook"]) }), req.body);
    const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const esc = (s: string) => s.replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
    const events = p.items.filter((i) => i.at).map((i) => {
      const start = new Date(i.at!);
      return ["BEGIN:VEVENT", `UID:${p.id}-${i.id}@tavix`, `DTSTAMP:${stamp(now())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + i.minutes * 60_000))}`, `SUMMARY:${esc(`${i.title} (Vixi AI)`)}`, "END:VEVENT"].join("\r\n");
    });
    if (p.examAt) events.push(["BEGIN:VEVENT", `UID:${p.id}-exam@tavix`, `DTSTAMP:${stamp(now())}`, `DTSTART:${stamp(p.examAt)}`, `DTEND:${stamp(new Date(p.examAt.getTime() + 3_600_000))}`, `SUMMARY:${esc(`Exam: ${p.title}`)}`, "END:VEVENT"].join("\r\n"));
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vixi AI//Study plan//EN", ...events, "END:VCALENDAR"].join("\r\n") + "\r\n";
    await ctx.db.update(studyPlans).set({ calendar: { provider: b.provider, exportedAt: now().toISOString(), events: events.length } }).where(eq(studyPlans.id, p.id));
    return { requested: false, provider: b.provider, events: events.length, ics };
  });

  // ── mastery / home ─────────────────────────────────────────────────────────
  app.get<{ Querystring: { setId?: string; classId?: string } }>("/v1/edu/mastery", auth, async (req) => {
    const u = uid(req);
    if (req.query.classId) {
      const classId = id(req.query.classId);
      const { role } = await requireClass(ctx.db, classId, u);
      if (isStaff(role)) {
        const rows = await ctx.db.execute<{ topic_key: string; avg: number; students: number; evidence: number }>(sql`
          select m.topic_key, avg(m.score)::float8 as avg, count(distinct m.user_id)::int as students, sum(m.evidence)::int as evidence
          from mastery m join class_members cm on cm.user_id = m.user_id and cm.class_id = ${classId} and cm.role = 'student' and cm.status = 'active'
          where m.class_id = ${classId}
          group by m.topic_key order by avg asc limit 200`);
        return { scope: "class", topics: rows.map((r) => ({ topicKey: r.topic_key, score: r.avg, students: r.students, evidence: r.evidence })) };
      }
      const rows = await ctx.db.select().from(mastery).where(and(eq(mastery.userId, u), eq(mastery.classId, classId))).orderBy(asc(mastery.score));
      return { scope: "me", topics: rows.map((r) => ({ topicKey: r.topicKey, score: r.score, evidence: r.evidence, updatedAt: r.updatedAt.toISOString() })) };
    }
    const setId = req.query.setId ? (await loadSet(id(req.query.setId), u)).id : null;
    const rows = await ctx.db.select().from(mastery).where(setId ? and(eq(mastery.userId, u), eq(mastery.setId, setId)) : eq(mastery.userId, u)).orderBy(asc(mastery.score)).limit(500);
    return { scope: "me", topics: rows.map((r) => ({ topicKey: r.topicKey, score: r.score, evidence: r.evidence, updatedAt: r.updatedAt.toISOString() })) };
  });

  app.get("/v1/edu/home", auth, async (req) => {
    const u = uid(req);
    const t = now();
    const cls = await memberClassIds(u);
    const deckScope = cls.length ? sql`(d.owner_id = ${u} or d.class_id in (${sql.join(cls.map((c) => sql`${c}::uuid`), sql`, `)}))` : sql`d.owner_id = ${u}`;
    const [{ due } = { due: 0 }] = await ctx.db.execute<{ due: number }>(sql`
      select count(*)::int as due from cards c join decks d on d.id = c.deck_id
      left join card_states s on s.card_id = c.id and s.user_id = ${u}
      where not c.suspended and ${deckScope} and (s.card_id is null or s.due <= ${t.toISOString()}::timestamptz)`);
    const sets = await ctx.db.select().from(studySets).where(and(eq(studySets.ownerId, u), isNull(studySets.archivedAt))).orderBy(desc(studySets.updatedAt)).limit(12);
    const counts = await setCounts(ctx, sets.map((s) => s.id), u);
    const memberships = cls.length ? await ctx.db.select({ c: classes, role: classMembers.role }).from(classMembers).innerJoin(classes, eq(classes.id, classMembers.classId))
      .where(and(eq(classMembers.userId, u), eq(classMembers.status, "active"), isNull(classes.archivedAt))) : [];
    const studentClasses = memberships.filter((m) => m.role === "student").map((m) => m.c.id);
    const dueAssignments = studentClasses.length ? await ctx.db.select({ a: assignments, s: submissions }).from(assignments)
      .leftJoin(submissions, and(eq(submissions.assignmentId, assignments.id), eq(submissions.studentId, u)))
      .where(and(inArray(assignments.classId, studentClasses), eq(assignments.status, "published"), or(isNull(submissions.id), inArray(submissions.status, ["missing", "returned"]))))
      .orderBy(sql`${assignments.dueAt} asc nulls last`).limit(20) : [];
    const plans = await ctx.db.select().from(studyPlans).where(and(eq(studyPlans.ownerId, u), or(gt(studyPlans.examAt, t), isNull(studyPlans.examAt)))).orderBy(sql`${studyPlans.examAt} asc nulls last`).limit(10);
    const week = t.getTime() + 7 * 86_400_000;
    const upcoming = [
      ...plans.filter((p) => p.examAt).map((p) => ({ kind: "exam" as const, planId: p.id, title: p.title, at: p.examAt!.toISOString() })),
      ...plans.flatMap((p) => p.items.filter((i) => !i.done && i.at && Date.parse(i.at) >= t.getTime() - 86_400_000 && Date.parse(i.at) <= week)
        .map((i) => ({ kind: "plan_item" as const, planId: p.id, itemId: i.id, title: i.title, at: i.at!, activity: i.activity, minutes: i.minutes }))),
    ].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 20);
    const weak = await ctx.db.select().from(mastery).where(and(eq(mastery.userId, u), lte(mastery.score, 0.7))).orderBy(asc(mastery.score)).limit(5);
    return {
      dueCards: due,
      streak: await readStreak(ctx.db, u, t),
      sets: sets.map((s) => setDto(s, counts.get(s.id))),
      classes: memberships.map((m) => ({ id: m.c.id, name: m.c.name, subject: m.c.subject, color: m.c.color, role: m.role })),
      assignmentsDue: dueAssignments.map(({ a, s }) => ({ id: a.id, classId: a.classId, title: a.title, kind: a.kind, dueAt: a.dueAt?.toISOString() ?? null, points: a.points, status: s?.status ?? "missing" })),
      upcoming,
      weakTopics: weak.map((m) => ({ topicKey: m.topicKey, score: m.score, evidence: m.evidence, setId: m.setId, classId: m.classId })),
    };
  });
}
