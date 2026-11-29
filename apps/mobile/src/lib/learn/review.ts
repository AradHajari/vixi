// Flashcard review session (contract §2.1 review routes). Pure logic: the rating buttons' intervals come from the
// shared FSRS preview (same seed as the server, so the label matches what the server schedules), and cards that
// come back within the session (learning steps) are re-queued.
import { cardStateOr, formatInterval, isDue, preview, stateFor } from "@hermes/client/edu";
import type { Card, CardState, DeckDetail, Rating, ReviewDue, ReviewResult } from "@hermes/protocol";

export interface ReviewItem { card: Card; state: CardState; deckId: string }
export const RATINGS: ReadonlyArray<{ rating: Rating; label: string }> = [
  { rating: 1, label: "Again" }, { rating: 2, label: "Hard" }, { rating: 3, label: "Good" }, { rating: 4, label: "Easy" },
];
/** A card due again within this window is shown again in the same session. */
export const REQUEUE_MS = 20 * 60_000;

/** The due queue as review items. Never-reviewed cards come back with state null: they start as new cards. */
export function toItems(due: ReviewDue["cards"], now: Date): ReviewItem[] {
  return due.map((x) => ({ card: x.card, deckId: x.deckId, state: cardStateOr(x.state, now) }));
}
/** "Practice all": every active card of the deck; cards without a state (or a deck without `states`) are new. */
export function deckItems(d: DeckDetail, now: Date): ReviewItem[] {
  return d.cards.filter((c) => !c.suspended).map((card) => ({ card, deckId: d.id, state: cardStateOr(stateFor(d, card.id), now) }));
}
/** Cards of a deck due now (a card without a state is new, so due). */
export function deckDueCount(d: Pick<DeckDetail, "cards" | "states">, now: Date): number {
  return d.cards.filter((c) => !c.suspended && isDue(stateFor(d, c.id), now)).length;
}

/** "1m", "10m", "3d" for each rating of this card right now. */
export function intervalLabels(item: Pick<ReviewItem, "card" | "state">, now: Date): Record<Rating, string> {
  const p = preview(item.state, now, { seed: item.card.id });
  return { 1: formatInterval(p[1].intervalMs), 2: formatInterval(p[2].intervalMs), 3: formatInterval(p[3].intervalMs), 4: formatInterval(p[4].intervalMs) };
}

export interface Session {
  queue: ReviewItem[];
  /** Ratings given, in order. */
  done: Array<{ cardId: string; rating: Rating }>;
  /** Cards in the session at the start (the progress denominator). */
  total: number;
}
export const startSession = (items: ReviewItem[]): Session => ({ queue: items, done: [], total: items.length });

/**
 * The head card was rated: drop it, and put it back a few cards later when it is due again soon
 * (Again on a new card → 1 minute). `result` is the server's answer; without one (offline) the card is dropped.
 */
export function afterRating(s: Session, rating: Rating, result: ReviewResult | null, now: Date): Session {
  const [head, ...rest] = s.queue;
  if (!head) return s;
  const done = [...s.done, { cardId: head.card.id, rating }];
  if (result && Date.parse(result.state.due) - now.getTime() < REQUEUE_MS) {
    const at = Math.min(rest.length, 3);
    return { ...s, done, queue: [...rest.slice(0, at), { ...head, state: result.state }, ...rest.slice(at)] };
  }
  return { ...s, done, queue: rest };
}

/** 0..1 progress: distinct cards finished (not re-queued) over the starting count. */
export function progress(s: Session): number {
  if (!s.total) return 1;
  const left = new Set(s.queue.map((x) => x.card.id)).size;
  return Math.max(0, Math.min(1, (s.total - left) / s.total));
}

export function summary(s: Session): { reviewed: number; again: number; good: number } {
  return {
    reviewed: new Set(s.done.map((d) => d.cardId)).size,
    again: s.done.filter((d) => d.rating === 1).length,
    good: s.done.filter((d) => d.rating >= 3).length,
  };
}

/** Cloze cards: "{{c1::answer}}" → front with blanks, back with the answer bolded. */
export function clozeFaces(md: string): { front: string; back: string } {
  const re = /\{\{c\d+::(.*?)(?:::(.*?))?\}\}/g;
  return {
    front: md.replace(re, (_m, _a: string, hint?: string) => (hint ? `[${hint}]` : "[…]")),
    back: md.replace(re, (_m, a: string) => `**${a}**`),
  };
}
