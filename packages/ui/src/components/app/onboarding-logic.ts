// Pure helpers for the first-run welcome (onboarding.tsx; docs/qa/2026-10-29/fixes/onboarding-starters.md Step 6).
import { INTERESTS, INTEREST_APPS, ONE_TAP_CONNECT, isConnected, type Interest, type PickConnection } from "@hermes/protocol";

export interface OnboardingGate {
  /** settings.onboarding.seenAt */
  seenAt: string | null;
  /** The chat list (null while loading). */
  sessions: readonly unknown[] | null;
  /** An open chat (?s=). */
  active: string | null;
  /** /app?q=… and the other deep links (Mac quick ask included): the prompt wins, the welcome waits. */
  deepLink: boolean;
  /** Work app routes never show the personal welcome. */
  work: boolean;
}

/**
 * `seenAt` as the gate reads it: the server's, else a marker this device wrote when the welcome was finished. The save to
 * the server is async and can still be in flight (or lost) when the page reloads: a settings read that predates it says
 * `null`, the chat list is empty (a new chat's row is not indexed yet) and the welcome came back over the composer (QA-171).
 */
export function effectiveSeenAt(serverSeenAt: string | null, seenHere: boolean): string | null {
  return serverSeenAt ?? (seenHere ? "local" : null);
}

/** The welcome shows once per account: unseen, no chats at all, on a plain new chat. */
export function needsOnboarding(g: OnboardingGate): boolean {
  return g.seenAt === null && g.sessions !== null && g.sessions.length === 0 && !g.active && !g.deepLink && !g.work;
}

/**
 * The chat list is still loading for an unseen account that may get the welcome: render neither the welcome nor the
 * starters yet, so a new user never sees the starters flash before the welcome replaces them.
 */
export function onboardingUndecided(g: OnboardingGate): boolean {
  return g.seenAt === null && g.sessions === null && !g.active && !g.deepLink && !g.work;
}

/** An account that already has chats never sees the welcome: mark it seen once, silently. */
export function markSeenSilently(g: Pick<OnboardingGate, "seenAt" | "sessions">): boolean {
  return g.seenAt === null && g.sessions !== null && g.sessions.length > 0;
}

/**
 * A settings reply that was read before the welcome was finished (the time-zone save sent at start-up, a slow wake)
 * must not bring the welcome back: once this client has seen `seenAt`, no later reply takes it away. Without this a
 * stale reply landed after Skip, the welcome came back over the hidden composer and Skip did nothing (QA sf-1).
 */
export function keepOnboardingSeen<S extends { onboarding?: { seenAt: string | null } }>(prev: S | null, next: S): S {
  if (!prev?.onboarding?.seenAt || !next.onboarding || next.onboarding.seenAt) return next;
  return { ...next, onboarding: prev.onboarding };
}

/** Picked interests in the catalog's order, without repeats or unknown ids. */
export function cleanInterests(list: readonly string[]): Interest[] {
  const set = new Set(list);
  return INTERESTS.filter((i) => set.has(i));
}

/**
 * The "Connect your apps" rows for these interests: one-tap OAuth apps only, configured on this environment and not yet
 * connected; per interest the first app that qualifies (Google before Microsoft). An interest whose app is already
 * connected adds nothing. Empty = no connect step.
 */
export function connectRowsFor<C extends PickConnection>(interests: readonly Interest[], connections: readonly C[] | null): C[] {
  if (!connections) return [];
  const byId = new Map(connections.map((c) => [c.id, c]));
  const out: C[] = [];
  for (const i of cleanInterests(interests)) {
    const apps = INTEREST_APPS[i] ?? [];
    if (apps.some((id) => isConnected(byId.get(id)))) continue;
    const c = apps.map((id) => byId.get(id)).find((x): x is C => !!x && ONE_TAP_CONNECT.has(x.id) && x.configured === true && x.kind === "oauth");
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** The learner role as the welcome edits it: null = none. */
export type WelcomeRole = "student" | "teacher" | null;

/**
 * What the welcome has to write to the learner profile when it finishes (Continue, Done, Later, Skip, or sending from
 * the composer): the role is never saved while the person taps around, only here.
 *  - School still picked and a role chosen that differs from the saved one: that role.
 *  - School unticked while a role is saved: null (they said it is not for school; the starters follow the interests).
 *  - Role deselected in the control while School stays picked: null.
 *  - Otherwise `undefined`: leave the profile alone.
 */
export function roleChange(o: { interests: readonly string[]; role: WelcomeRole; saved: WelcomeRole }): WelcomeRole | undefined {
  const school = o.interests.includes("school");
  const want = school ? o.role : null;
  return want === o.saved ? undefined : want;
}
