// Study objects: input schemas, DTOs and create/update shared by the user API (/v1/edu) and the agent API
// (/internal/edu).
import {
  type Card, CardInput, type CardState, type Deck, LEVELS, type Notes, PlanItem, type Quiz, QuizQuestion, SourceRef,
  type StudyPlan, type StudySet, type StudySource, stripAnswers,
} from "@hermes/protocol";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context";
import { cards, cardStates, decks, notes, quizzes, studyPlans, studySets, studySources } from "../../db/schema";
import { invalid } from "../../lib/errors";

export type SetRow = typeof studySets.$inferSelect;
export type DeckRow = typeof decks.$inferSelect;
export type CardRow = typeof cards.$inferSelect;
export type QuizRow = typeof quizzes.$inferSelect;
export type NotesRow = typeof notes.$inferSelect;
export type PlanRow = typeof studyPlans.$inferSelect;
export type StateRow = typeof cardStates.$inferSelect;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const str = (max: number) => z.string().trim().max(max);

// ── inputs ─────────────────────────────────────────────────────────────────────
export const SetInput = z.object({
  title: str(200).min(1), subject: str(120).optional(), level: z.enum(LEVELS).nullable().optional(), description: str(4000).optional(),
  color: str(32).nullable().optional(), emoji: str(16).nullable().optional(), classId: z.string().uuid().nullable().optional(),
});
export const NotesInput = z.object({
  setId: z.string().uuid(), title: str(200).min(1), depth: z.enum(["summary", "standard", "comprehensive"]).default("standard"),
  level: z.enum(LEVELS).nullable().optional(), bodyMd: z.string().max(400_000), citations: z.array(SourceRef).max(500).default([]),
});
export const DeckCardInput = CardInput.extend({ id: z.string().uuid().optional(), imageBlob: z.string().max(200).nullable().optional(), suspended: z.boolean().optional() });
export const DeckInput = z.object({
  title: str(200).min(1), description: str(4000).optional(), setId: z.string().uuid().nullable().optional(), classId: z.string().uuid().nullable().optional(),
  cards: z.array(DeckCardInput).max(5000).default([]),
});
export const QuizInput = z.object({
  title: str(200).min(1), setId: z.string().uuid().nullable().optional(), classId: z.string().uuid().nullable().optional(),
  mode: z.enum(["practice", "test"]).default("practice"), timeLimitSec: z.number().int().min(30).max(6 * 3600).nullable().optional(),
  examFormat: str(80).nullable().optional(), shuffle: z.boolean().default(false), questions: z.array(QuizQuestion).min(1).max(300),
});
export const PlanInput = z.object({
  title: str(200).min(1), setId: z.string().uuid().nullable().optional(), examAt: z.string().datetime({ offset: true }).nullable().optional(),
  items: z.array(PlanItem).max(1000).default([]),
});

export function validateQuestions(qs: z.infer<typeof QuizQuestion>[]) {
  const ids = new Set<string>();
  for (const q of qs) {
    if (ids.has(q.id)) throw invalid(`Duplicate question id ${q.id}`);
    ids.add(q.id);
    if ((q.kind === "mcq" || q.kind === "multi" || q.kind === "order") && !q.choices?.length) throw invalid(`Question ${q.id} needs choices`);
  }
}

// ── DTOs ───────────────────────────────────────────────────────────────────────
export const setDto = (r: SetRow, counts?: StudySet["counts"]): StudySet => ({
  id: r.id, title: r.title, subject: r.subject, level: r.level ?? null, description: r.description, color: r.color, emoji: r.emoji,
  classId: r.classId, updatedAt: r.updatedAt.toISOString(), ...(counts ? { counts } : {}),
});
export const sourceDto = (r: typeof studySources.$inferSelect): StudySource => ({ id: r.id, kind: r.kind, title: r.title, ref: r.ref, pages: r.pages, status: r.status, error: r.error });
export const notesDto = (r: NotesRow): Notes => ({ id: r.id, setId: r.setId, title: r.title, depth: r.depth, level: r.level ?? null, bodyMd: r.bodyMd, citations: r.citations, updatedAt: r.updatedAt.toISOString() });
export const deckDto = (r: DeckRow): Deck => ({ id: r.id, ownerId: r.ownerId, setId: r.setId, classId: r.classId, title: r.title, description: r.description, cardCount: r.cardCount, updatedAt: r.updatedAt.toISOString() });
export const cardDto = (ctx: Ctx, r: CardRow): Card => ({
  id: r.id, deckId: r.deckId, ord: r.ord, kind: r.kind, front_md: r.frontMd, back_md: r.backMd, choices: r.choices ?? undefined,
  tags: r.tags, source: r.source ?? undefined, suspended: r.suspended, imageUrl: r.imageBlob ? ctx.blobs.signedUrl(r.imageBlob) : null,
});
export const stateDto = (r: StateRow): CardState => ({
  due: r.due.toISOString(), stability: r.stability, difficulty: r.difficulty, elapsedDays: r.elapsedDays, scheduledDays: r.scheduledDays,
  reps: r.reps, lapses: r.lapses, state: r.state, lastReview: iso(r.lastReview), ...(r.step !== null ? { step: r.step } : {}),
});
export const quizDto = (r: QuizRow, withKey: boolean): Quiz => ({
  id: r.id, ownerId: r.ownerId, setId: r.setId, classId: r.classId, assignmentId: r.assignmentId, title: r.title, mode: r.mode,
  timeLimitSec: r.timeLimitSec, examFormat: r.examFormat, shuffle: r.shuffle,
  questions: withKey ? r.questions : r.questions.map(stripAnswers), updatedAt: r.updatedAt.toISOString(), hasKey: withKey,
});
export const planDto = (r: PlanRow): StudyPlan => ({ id: r.id, setId: r.setId, title: r.title, examAt: iso(r.examAt), items: r.items });

export async function setCounts(ctx: Ctx, setIds: string[], userId: string): Promise<Map<string, NonNullable<StudySet["counts"]>>> {
  const out = new Map<string, NonNullable<StudySet["counts"]>>();
  if (!setIds.length) return out;
  const ids = sql.join(setIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = await ctx.db.execute<{ id: string; sources: number; notes: number; decks: number; quizzes: number; due: number }>(sql`
    select s.id,
      (select count(*)::int from study_sources x where x.set_id = s.id) as sources,
      (select count(*)::int from notes x where x.set_id = s.id) as notes,
      (select count(*)::int from decks x where x.set_id = s.id) as decks,
      (select count(*)::int from quizzes x where x.set_id = s.id) as quizzes,
      (select count(*)::int from cards c join decks d on d.id = c.deck_id
         left join card_states st on st.card_id = c.id and st.user_id = ${userId}
         where d.set_id = s.id and not c.suspended and (st.card_id is null or st.due <= ${new Date(ctx.clock.now()).toISOString()}::timestamptz)) as due
    from study_sets s where s.id in (${ids})`);
  for (const r of rows) out.set(r.id, { sources: r.sources, notes: r.notes, decks: r.decks, quizzes: r.quizzes, dueCards: r.due });
  return out;
}

// ── create / update ────────────────────────────────────────────────────────────
type DeckCard = z.infer<typeof DeckCardInput>;
const cardValues = (deckId: string, c: DeckCard, ord: number, now: Date) => ({
  deckId, ord, kind: c.kind, frontMd: c.front_md, backMd: c.back_md, choices: c.choices ?? null, imageBlob: c.imageBlob ?? null,
  tags: c.tags ?? [], source: c.source ?? null, suspended: c.suspended ?? false, createdAt: now,
});

/** Replaces a deck's cards: ids that exist are updated in place (keeping review state), others inserted; the rest deleted. */
export async function replaceCards(ctx: Ctx, deckId: string, list: DeckCard[]) {
  const now = new Date(ctx.clock.now());
  await ctx.db.transaction(async (tx) => {
    const existing = new Set((await tx.select({ id: cards.id }).from(cards).where(eq(cards.deckId, deckId))).map((r) => r.id));
    const keep = new Set<string>();
    for (const [i, c] of list.entries()) {
      if (c.id && existing.has(c.id)) {
        keep.add(c.id);
        const { createdAt: _c, deckId: _d, ...v } = cardValues(deckId, c, i, now);
        await tx.update(cards).set(v).where(eq(cards.id, c.id));
      } else {
        await tx.insert(cards).values(cardValues(deckId, c, i, now));
      }
    }
    const drop = [...existing].filter((id) => !keep.has(id));
    if (drop.length) await tx.delete(cards).where(inArray(cards.id, drop));
    await tx.update(decks).set({ cardCount: list.length, updatedAt: now }).where(eq(decks.id, deckId));
  });
}

export async function appendCards(ctx: Ctx, deckId: string, list: DeckCard[]) {
  const now = new Date(ctx.clock.now());
  const [{ n } = { n: 0 }] = await ctx.db.select({ n: sql<number>`coalesce(max(${cards.ord}) + 1, 0)::int` }).from(cards).where(eq(cards.deckId, deckId));
  if (list.length) await ctx.db.insert(cards).values(list.map((c, i) => cardValues(deckId, c, n + i, now)));
  await ctx.db.update(decks).set({ cardCount: sql`(select count(*)::int from cards where deck_id = ${deckId})`, updatedAt: now }).where(eq(decks.id, deckId));
}

export async function createDeck(ctx: Ctx, ownerId: string, b: z.infer<typeof DeckInput>): Promise<DeckRow> {
  const now = new Date(ctx.clock.now());
  const [d] = await ctx.db.insert(decks).values({ ownerId, title: b.title, description: b.description ?? "", setId: b.setId ?? null, classId: b.classId ?? null, createdAt: now, updatedAt: now }).returning();
  await appendCards(ctx, d!.id, b.cards);
  const [fresh] = await ctx.db.select().from(decks).where(eq(decks.id, d!.id));
  return fresh!;
}

export async function deckCards(ctx: Ctx, deckId: string) {
  return ctx.db.select().from(cards).where(eq(cards.deckId, deckId)).orderBy(asc(cards.ord));
}
