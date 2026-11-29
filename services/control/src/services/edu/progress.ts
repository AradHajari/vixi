// Mastery (EMA per topic_key), streaks (calendar days in the user's time zone) and the edu_events log.
import { eq, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { eduEvents, mastery, streaks } from "../../db/schema";
import { EDU_EVENT_KINDS } from "../../db/edu-schema";

export const MASTERY_ALPHA = 0.3;
/** Evidence value of a card rating (Again, Hard, Good, Easy). */
export const RATING_EVIDENCE: Record<1 | 2 | 3 | 4, number> = { 1: 0, 2: 0.5, 3: 0.8, 4: 1 };

export function topicKey(s: string | null | undefined): string | null {
  if (!s) return null;
  const k = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 120);
  return k || null;
}

/** EMA update: first evidence sets the score, later evidence moves it by MASTERY_ALPHA. `x` is 0..1. */
export async function updateMastery(db: Db, userId: string, topic: string | null | undefined, x: number, at: Date, o: { setId?: string | null; classId?: string | null } = {}) {
  const key = topicKey(topic);
  if (!key) return;
  const v = Math.min(1, Math.max(0, x));
  await db.insert(mastery).values({ userId, topicKey: key, setId: o.setId ?? null, classId: o.classId ?? null, score: v, evidence: 1, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({
      target: [mastery.userId, mastery.topicKey],
      set: {
        score: sql`${mastery.score} * ${1 - MASTERY_ALPHA} + ${v * MASTERY_ALPHA}`,
        evidence: sql`${mastery.evidence} + 1`, updatedAt: at,
        setId: sql`coalesce(${mastery.setId}, excluded.set_id)`, classId: sql`coalesce(${mastery.classId}, excluded.class_id)`,
      },
    });
}

export function validTz(tz: string | null | undefined): string | null {
  if (!tz || tz.length > 64) return null;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; } catch { return null; }
}
/** YYYY-MM-DD of `at` in `tz`. */
export const localDay = (at: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

/** Records study activity at `at`; consecutive local days extend the streak, a gap restarts it at 1. */
export async function touchStreak(db: Db, userId: string, at: Date, tzHint?: string | null) {
  const [row] = await db.select().from(streaks).where(eq(streaks.userId, userId));
  const tz = validTz(tzHint) ?? row?.tz ?? "UTC";
  const today = localDay(at, tz);
  if (!row) {
    await db.insert(streaks).values({ userId, current: 1, best: 1, lastDay: today, tz, createdAt: at }).onConflictDoNothing();
    return;
  }
  if (row.lastDay === today) { if (tz !== row.tz) await db.update(streaks).set({ tz }).where(eq(streaks.userId, userId)); return; }
  const gap = row.lastDay ? dayNum(today) - dayNum(row.lastDay) : Infinity;
  const current = gap === 1 ? row.current + 1 : 1;
  await db.update(streaks).set({ current, best: Math.max(row.best, current), lastDay: today, tz }).where(eq(streaks.userId, userId));
}

/** The streak as shown now: it is broken (0) once a whole local day passed without activity. */
export async function readStreak(db: Db, userId: string, now: Date) {
  const [row] = await db.select().from(streaks).where(eq(streaks.userId, userId));
  if (!row?.lastDay) return { current: 0, best: row?.best ?? 0, lastDay: null, tz: row?.tz ?? "UTC" };
  const gap = dayNum(localDay(now, row.tz)) - dayNum(row.lastDay);
  return { current: gap <= 1 ? row.current : 0, best: row.best, lastDay: row.lastDay, tz: row.tz };
}

export type EduEventKind = (typeof EDU_EVENT_KINDS)[number];
export async function logEvent(db: Db, e: { userId: string; kind: EduEventKind; at: Date; classId?: string | null; setId?: string | null; topicKey?: string | null; payload?: unknown }) {
  await db.insert(eduEvents).values({ userId: e.userId, kind: e.kind, at: e.at, classId: e.classId ?? null, setId: e.setId ?? null, topicKey: topicKey(e.topicKey), payload: e.payload ?? {}, createdAt: e.at });
}
