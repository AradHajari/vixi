import type { MaybeLocalized } from "../i18n";
import { eduBatch } from "./edu-batch";
import { eduIntegrity } from "./edu-integrity";
import type { EduScenarioId } from "./edu-meta";
import { eduStudy } from "./edu-study";
import type { ScenarioScene } from "./types";

/**
 * The education films, by id (see edu-meta.ts). Client-only: the scenes hold render functions. Entries are localized
 * factories: resolve with resolveScene(EDU_SCENES[id], t).
 */
export const EDU_SCENES: Record<EduScenarioId, MaybeLocalized<ScenarioScene>> = {
  "edu.study": eduStudy,
  "edu.integrity": eduIntegrity,
  "edu.batch": eduBatch,
};
