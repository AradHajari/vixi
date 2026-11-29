// The answer timer (unit tested in answer-timer.test.ts). Every card that waits on the person (an approval, a helper's
// question) is answered for them after N seconds (default 20): approvals are allowed once, questions take the
// recommended option. The deadline lives on the instance (python hermes_cloud/answer_timer.py), so Vixi goes on while
// nobody is looking; the apps show the countdown and send "hold" pings while the person is reading the card, which keep
// the clock still for `holdMs`. Floors (money, org policy, passwords, irreversible deletes...) never run out: they wait.

/** Why a card waits for the person whatever the timer says (python `modes.timer_floor`). `instructions`: a write to a file
 *  that steers future agent behaviour (AGENTS.md, CLAUDE.md, SOUL.md, .cursorrules): only the person answers it, never the
 *  timer or Auto. */
export type KnownTimerFloor = "money" | "org" | "guardian" | "password" | "delete" | "instructions";
/**
 * A known floor, or any other reason the instance sends (a refused helper card says "auto", "unattended", "unknown",
 * "refused"…): it still waits for the person; `floorReason` names the sentence to show.
 */
export type TimerFloor = KnownTimerFloor | (string & {});
const KNOWN_FLOORS: ReadonlySet<string> = new Set<KnownTimerFloor>(["money", "org", "guardian", "password", "delete", "instructions"]);
/** The message key under `floor.` for a card's floor: its own sentence, or the generic "needs your OK" one. */
export function floorReason(floor: string): KnownTimerFloor | "other" {
  return KNOWN_FLOORS.has(floor) ? (floor as KnownTimerFloor) : "other";
}
export interface AnswerTimerCard {
  /** The approval's request id, or the question's message id (as a string). */
  id: string;
  kind: "approval" | "question" | "helper_approval";
  remainingMs: number; seconds: number; paused: boolean;
  floor: TimerFloor | null;
  /** Questions: the option the timer will pick (null = an open question: "go on with your best assumption"). */
  choice?: string | null;
  /** A cost choice (Smart team / Full team, QA-023): runs its own 20 s even when the person switched the timer off. */
  forced?: boolean;
  /** A helper's approval (SWARM §14.1): its seen clock runs now (some screen shows the card); `paused` is true whenever
   *  it is not. Absent on older instances: `!paused` then says the same. */
  counting?: boolean;
  /** A helper's approval while counting: epoch ms (instance clock) when the timer would allow it. */
  endsAt?: number;
}
export interface AnswerTimerState {
  enabled: boolean; seconds: number; defaultEnabled: boolean; defaultSeconds: number;
  sessionEnabled: boolean | null; sessionSeconds: number | null;
  holdMs: number; cards: AnswerTimerCard[];
}

/** A card's countdown between two server reads: what the server said, minus the time that ran since. The clock is still
 *  while the server said it was held (until `receivedAt + holdMs`) or while this device held it (`heldUntil`). */
export function shownRemaining(card: Pick<AnswerTimerCard, "remainingMs" | "paused">, receivedAt: number, holdMs: number, now: number, heldUntil = 0): number {
  const still = Math.max(card.paused ? receivedAt + holdMs : 0, heldUntil);
  const ran = Math.max(0, now - Math.max(receivedAt, Math.min(still, now)));
  return Math.max(0, card.remainingMs - ran);
}

/** The person counts as reading for this long after they last moved, scrolled, tapped or typed. */
export const READ_IDLE_MS = 4000;
export interface ReadingSignals {
  /** The page / app is in front (document visible and focused enough to be seen). */
  visible: boolean;
  /** The card is on screen (at least partly in view). */
  onScreen: boolean;
  /** Focus is inside the card (a field of a question card, a button). */
  focusInside: boolean;
  /** Last pointer move / scroll / tap / key (anywhere in the page, the composer included), ms. */
  lastActivity: number;
  now: number;
}

/**
 * Is the person reading this card right now? Only while it is on screen in a visible page, and they are active (moved,
 * scrolled, tapped or typed in the last few seconds), or focus is in the card. A hidden tab or closed app never reads:
 * then the clock runs and Vixi goes on.
 */
export function isReading(s: ReadingSignals): boolean {
  if (!s.visible || !s.onScreen) return false;
  return s.focusInside || s.now - s.lastActivity < READ_IDLE_MS;
}

/**
 * A helper approval's countdown (ms) between two server reads, or null while its clock does not count (no screen shows
 * the card: it waits for the person). `counting` decides (older instances: `!paused`); the time left is `remainingMs`
 * minus what ran since the read (no clock skew), else `endsAt` against the server's time at the read.
 */
export function helperRemaining(card: Pick<AnswerTimerCard, "remainingMs" | "paused" | "counting" | "endsAt">, receivedAt: number, now: number, serverNow?: number): number | null {
  const counting = card.counting ?? !card.paused;
  if (!counting) return null;
  const ran = Math.max(0, now - receivedAt);
  if (Number.isFinite(card.remainingMs)) return Math.max(0, card.remainingMs - ran);
  if (typeof card.endsAt === "number" && typeof serverNow === "number") return Math.max(0, card.endsAt - serverNow - ran);
  return null;
}

/** Whole seconds to show ("20", "19", ... "1"); 0 once it ran out (the answer is on its way). */
export function countdownSeconds(ms: number): number {
  return ms <= 0 ? 0 : Math.ceil(ms / 1000);
}
