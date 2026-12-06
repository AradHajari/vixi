/**
 * Which scenario plays where. Rule: a scenario never appears twice on the same page, and the home page shows each
 * scenario at most once across all of its sections (see usage.test.ts).
 *
 * Home: the hero reel plays the b scenarios (condensed), the showcase
 * and the full-width section demos the a scenarios. Use-case pages lead with a and offer b and c as more examples.
 */
import type { ScenarioId } from "./scenarios/meta";
import type { EduScenarioId } from "./scenarios/edu-meta";

export const HOME_USAGE = {
  /**
   * LEGACY hero reel (round 1-5: two steps + one small card per scenario, `reel` sub-objects), played by LegacyHeroReel
   * only. The page now plays hero reel v2 (components/demos/reel-films.tsx: six combined mini-films with their own
   * copy in demos.reel2), which does not use scenarios. Order: Code → Memory → Payments → Slack → Calendar → Travel → Devices → Inbox.
   */
  hero: ["code.b", "memory.b", "payments.b", "slack.b", "calendar.b", "travel.b", "devices.b", "email.b"],
  /** "Everyday tasks" gallery (components/landing/while-you.tsx): one code-built result card per scenario, in order. */
  everyday: ["code.c", "slack.c", "calendar.c", "travel.d", "devices.c", "ideas.c", "email.c"],
  /** "Together" section (one Vixi across devices). */
  together: ["devices.a"],
  /** Tabbed showcase (#demos). */
  showcase: ["memory.a", "github.a", "payments.a", "slack.a", "ideas.a", "calendar.a", "travel.a", "email.a", "shopping.a"],
  /** "For builders" section. */
  developers: ["code.a"],
} as const satisfies Record<string, readonly ScenarioId[]>;

/**
 * The live phone-thread gallery (components/landing/while-you-live.tsx). Not on the home page right now: the
 * "Everyday tasks" gallery shows result cards instead (HOME_USAGE.everyday), so these are not part of homeScenarios().
 * Live features only (travel.d stands in for the coming-soon hotel search).
 */
export const LIVE_GALLERY_SCENARIOS = ["email.c", "calendar.c", "travel.d", "slack.c", "devices.c", "code.c"] as const satisfies readonly ScenarioId[];

/**
 * "Everyday tasks" cards that are not demo scenarios (copy: landing.everyday.items.<key>). `payments` pays for
 * Leila's flight (flights are what Vixi can pay for today), so it never repeats payments.a, the showcase's
 * "pay for Friday's flight" (usage.test.ts checks its request matches no scenario prompt).
 */
export const EVERYDAY_OWN = ["payments"] as const;

export type HomeSlot = keyof typeof HOME_USAGE;

/** Every scenario the home page plays, in page order. */
export function homeScenarios(): ScenarioId[] {
  return [...HOME_USAGE.hero, ...HOME_USAGE.everyday, ...HOME_USAGE.together, ...HOME_USAGE.showcase, ...HOME_USAGE.developers];
}

/** Use-case pages (`/use-cases/[slug]`): the main demo, then the other variants as "More examples". */
export const USE_CASE_USAGE: Record<string, { main: ScenarioId; more: ScenarioId[] }> = {
  coding: { main: "code.a", more: ["code.b", "code.c"] },
  email: { main: "email.a", more: ["email.b", "email.c"] },
  calendar: { main: "calendar.a", more: ["calendar.b", "calendar.c"] },
  slack: { main: "slack.a", more: ["slack.b", "slack.c"] },
  travel: { main: "travel.a", more: ["travel.b", "travel.c"] },
  payments: { main: "payments.a", more: ["payments.b", "payments.c"] },
  github: { main: "github.a", more: ["github.b", "github.c"] },
  memory: { main: "memory.a", more: ["memory.b", "memory.c"] },
  devices: { main: "devices.a", more: ["devices.b", "devices.c"] },
  shopping: { main: "shopping.a", more: ["shopping.b", "shopping.c"] },
};

/** A tab in a gallery: a demo scenario or an education film. */
export type GalleryScenario = ScenarioId | EduScenarioId;

/**
 * Galleries (the tabbed "Watch Vixi work" player, DemoShowcase with labels="scenario"): EVERY scenario related to a
 * use case or an audience, across the whole site, strongest first. Only the home page has the "never twice" rule
 * (usage.test.ts); a scenario may appear in several galleries, and once within one gallery.
 * Business stories (email.b/c, shopping.b/c) also appear on the founders page.
 */
export const GALLERY_USAGE = {
  /* ---- use cases (`/use-cases/<slug>`) ---- */
  coding: ["code.a", "code.b", "code.c", "github.a", "github.b", "github.c"],
  github: ["github.a", "github.b", "github.c", "code.a", "code.b", "code.c"],
  memory: ["memory.a", "memory.b", "memory.c", "ideas.a", "ideas.b", "ideas.c", "calendar.a", "calendar.b", "calendar.c"],
  payments: ["payments.a", "payments.b", "payments.c", "travel.a", "travel.b", "shopping.a", "shopping.b", "shopping.c", "memory.b"],
  devices: ["devices.a", "devices.b", "devices.c"],
  slack: ["slack.a", "slack.b", "slack.c", "code.a", "calendar.b", "calendar.c"],
  email: ["email.a", "email.b", "email.c", "calendar.b", "shopping.c"],
  calendar: ["calendar.a", "calendar.b", "calendar.c", "slack.a", "slack.b", "ideas.c", "memory.a"],
  travel: ["travel.a", "travel.b", "travel.c", "travel.d", "payments.a", "devices.a"],
  shopping: ["shopping.a", "shopping.b", "shopping.c", "email.b", "memory.b"],
  /* ---- audiences (`/for/<slug>`) ---- */
  developers: ["code.a", "code.b", "code.c", "github.a", "github.b", "github.c"],
  professionals: ["calendar.a", "calendar.b", "calendar.c", "slack.b", "slack.c", "email.a", "travel.b", "devices.b", "memory.c"],
  founders: ["email.b", "shopping.b", "email.c", "shopping.c", "payments.b", "payments.a", "payments.c", "code.a", "code.b", "code.c", "github.b"],
  families: ["ideas.b", "memory.a", "ideas.a", "memory.b", "ideas.c", "memory.c", "travel.a", "travel.c", "payments.a", "payments.c", "calendar.b", "shopping.a"],
} as const satisfies Record<string, readonly GalleryScenario[]>;

export type GalleryKey = keyof typeof GALLERY_USAGE;

/** The gallery for a use case or audience slug (empty when it has none). */
export function galleryFor(slug: string): readonly GalleryScenario[] {
  return (GALLERY_USAGE as Record<string, readonly GalleryScenario[]>)[slug] ?? [];
}

/** Returns the scenarios that appear more than once in `list` (empty when the list is unique). */
export function duplicates(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const s of list) (seen.has(s) ? dup : seen).add(s);
  return [...dup];
}

if (process.env.NODE_ENV !== "production") {
  const d = duplicates(homeScenarios());
  if (d.length) throw new Error(`Home page repeats demo scenarios: ${d.join(", ")} (components/demos/usage.ts)`);
}
