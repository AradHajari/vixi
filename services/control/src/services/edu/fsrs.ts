// FSRS-5 for control: the shared scheduler from `@hermes/client/edu` (contract §2.1), so the server (authoritative)
// and the clients (button previews) compute the same intervals. Control keeps the null-state convenience: a card
// without a `card_states` row is a new card. Pass `{seed: cardId}` so the interval fuzz matches the client preview.
import { type FsrsOptions, fsrsNext as next, fsrsPreview as preview, newCardState } from "@hermes/client/edu";
import type { CardState, Rating } from "@hermes/protocol";

export { forgettingCurve, retrievability, type FsrsOptions } from "@hermes/client/edu";

/** The state after rating a card at `now` (null = new card). */
export function fsrsNext(state: CardState | null, rating: Rating, now: Date, opts: FsrsOptions = {}): CardState {
  return next(state ?? newCardState(now), rating, now, opts).state;
}

/** Due date for each rating, for the four buttons. */
export function fsrsPreview(state: CardState | null, now: Date, opts: FsrsOptions = {}): Record<Rating, string> {
  const p = preview(state ?? newCardState(now), now, opts);
  return { 1: p[1].due, 2: p[2].due, 3: p[3].due, 4: p[4].due };
}
