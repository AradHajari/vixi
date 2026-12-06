import type { Translator } from "@vixi/ui/lib/i18n/format";
import { resolveScene, type MaybeLocalized } from "../i18n";
import { SCENES } from "../scenes";
import type { DemoId } from "../types";
import { calendarB, calendarC } from "./calendar";
import { codeA, codeB, codeC } from "./code";
import { devicesA, devicesB, devicesC } from "./devices";
import { emailB, emailC } from "./email";
import { githubB, githubC } from "./github";
import { ideasB, ideasC } from "./ideas";
import { memoryB, memoryC } from "./memory";
import { paymentsC } from "./payments";
import { paymentsB3 } from "./payments-b3";
import { scenarioId, scenarioMeta, type ScenarioCopy, type ScenarioId, type ScenarioKey, type ScenarioMeta } from "./meta";
import { shoppingB, shoppingC } from "./shopping";
import { slackB, slackC } from "./slack";
import { travelB, travelC, travelD } from "./travel";
import type { Reel, ScenarioScene } from "./types";

/** The original films are the a scenarios. Every thread starts with your request (no earlier history). */

export const SCENARIOS: Record<ScenarioId, MaybeLocalized<ScenarioScene>> = {
  "email.a": SCENES.email,
  "email.b": emailB,
  "email.c": emailC,
  "calendar.a": SCENES.calendar,
  "calendar.b": calendarB,
  "calendar.c": calendarC,
  "travel.a": SCENES.travel,
  "travel.b": travelB,
  "travel.c": travelC,
  "travel.d": travelD,
  "slack.a": SCENES.slack,
  "slack.b": slackB,
  "slack.c": slackC,
  "payments.a": SCENES.payments,
  "payments.b": paymentsB3,
  "payments.c": paymentsC,
  "code.a": codeA,
  "code.b": codeB,
  "code.c": codeC,
  "github.a": SCENES.github,
  "github.b": githubB,
  "github.c": githubC,
  "memory.a": SCENES.memory,
  "memory.b": memoryB,
  "memory.c": memoryC,
  "devices.a": devicesA,
  "devices.b": devicesB,
  "devices.c": devicesC,
  "ideas.a": SCENES.ideas,
  "ideas.b": ideasB,
  "ideas.c": ideasC,
  "shopping.a": SCENES.shopping,
  "shopping.b": shoppingB,
  "shopping.c": shoppingC,
};

/** The scenario in `t`'s locale (`t`: a root translator, from useT() or getT()). Client code: useScenario(). */
export function getScenario(demo: DemoId, key: ScenarioKey, t: Translator): ScenarioScene {
  return resolveScene(SCENARIOS[scenarioId(demo, key)], t);
}

/** The hero reel's scenes, in order (see usage.ts). */
export function reelOf(id: ScenarioId, t: Translator): Reel {
  const r = resolveScene(SCENARIOS[id], t).reel;
  if (!r) throw new Error(`Scenario ${id} has no reel`);
  return r;
}

export { scenarioId, scenarioMeta, type Reel, type ScenarioCopy, type ScenarioId, type ScenarioKey, type ScenarioMeta, type ScenarioScene };
export { SCENARIO_IDS, SCENARIO_META } from "./meta";
