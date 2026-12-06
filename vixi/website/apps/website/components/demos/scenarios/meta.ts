/**
 * Scenario structure (the copy is in messages/en.json → demos.meta.<demo>.<key>): three distinct, realistic scenarios per demo category (a, b, c), each with its own
 * people, task and result. Pure data (no React), so the usage map and its unit test can import it.
 *
 * Copy rule (docs/brand/BRAND.md): feature-first and literal. `prompt` is what the user says; `title` says what Vixi
 * does; `caption` says, in one line, what Vixi did. Every person and company here is fictional.
 */
import type { Translator } from "@vixi/ui/lib/i18n/format";
import type { DemoId } from "../types";

/** Every category has a, b and c; a few have an extra live scenario (d) where c is not live yet. */
export type ScenarioKey = "a" | "b" | "c" | "d";
export type ScenarioId = `${DemoId}.${"a" | "b" | "c"}` | "travel.d";

export type ScenarioMeta = {
  id: ScenarioId;
  demo: DemoId;
  key: ScenarioKey;
  status: "live" | "soon";
};

/** A scenario's copy, in the visitor's language (messages: demos.meta.<demo>.<key>). */
export type ScenarioCopy = ScenarioMeta & {
  /** What Vixi does, as a headline. */
  title: string;
  /** What the user says to Vixi. */
  prompt: string;
  /** One literal line: what Vixi did (gallery captions, "More examples"). */
  caption: string;
};

const m = (id: ScenarioId, status: "live" | "soon" = "live"): ScenarioMeta => {
  const [demo, key] = id.split(".") as [DemoId, ScenarioKey];
  return { id, demo, key, status };
};

export const SCENARIO_META: ScenarioMeta[] = [
  /* ---------- email ---------- */
  m("email.a"),
  m("email.b"),
  m("email.c"),
  /* ---------- calendar ---------- */
  m("calendar.a"),
  m("calendar.b"),
  m("calendar.c"),
  /* ---------- travel ---------- */
  m("travel.a"),
  m("travel.b"),
  m("travel.c", "soon"),
  m("travel.d"),
  /* ---------- slack ---------- */
  m("slack.a"),
  m("slack.b"),
  m("slack.c"),
  /* ---------- payments ---------- */
  m("payments.a"),
  m("payments.b", "soon"),
  m("payments.c", "soon"),
  /* ---------- code ---------- */
  m("code.a"),
  m("code.b"),
  m("code.c"),
  /* ---------- github ---------- */
  m("github.a"),
  m("github.b"),
  m("github.c"),
  /* ---------- memory ---------- */
  m("memory.a", "soon"),
  m("memory.b"),
  m("memory.c"),
  /* ---------- devices ---------- */
  m("devices.a"),
  m("devices.b"),
  m("devices.c"),
  /* ---------- ideas ---------- */
  m("ideas.a"),
  m("ideas.b"),
  m("ideas.c"),
  /* ---------- shopping ---------- */
  m("shopping.a"),
  m("shopping.b"),
  m("shopping.c"),
];

export const SCENARIO_IDS: ScenarioId[] = SCENARIO_META.map((s) => s.id);

/** The scenario's structure plus its title, prompt and caption in `t`'s locale (`t`: a root translator). */
export function scenarioMeta(id: ScenarioId, t: Translator): ScenarioCopy {
  const s = SCENARIO_META.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown scenario ${id}`);
  const k = `demos.meta.${s.demo}.${s.key}`;
  return { ...s, title: t(`${k}.title`), prompt: t(`${k}.prompt`), caption: t(`${k}.caption`) };
}

export function scenarioId(demo: DemoId, key: ScenarioKey = "a"): ScenarioId {
  return `${demo}.${key}` as ScenarioId;
}
