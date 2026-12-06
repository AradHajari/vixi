"use client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { getScenario, scenarioId, scenarioMeta, type ScenarioKey } from "./scenarios";
import type { DemoId } from "./types";

/** The scenario film and its copy in the current language. */
export function useScenario(demo: DemoId, key: ScenarioKey = "a") {
  const t = useT();
  return { scene: getScenario(demo, key, t), meta: scenarioMeta(scenarioId(demo, key), t), t };
}
