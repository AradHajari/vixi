/**
 * The education films (`/education`, `/for/students`, `/for/teachers`). Pure data, so server pages can show the prompt and caption.
 * They play nowhere else on the site. Every person, course and school here is fictional.
 * The copy is in messages/en.json → demos.edu.meta.<study|integrity|batch>.
 */
import type { Translator } from "@vixi/ui/lib/i18n/format";
import type { MascotPose } from "../types";

export type EduScenarioId = "edu.study" | "edu.integrity" | "edu.batch";

export type EduScenarioMeta = {
  id: EduScenarioId;
  /** The mascot in the chat header for this task. */
  pose: MascotPose;
};

/** A film's copy in the visitor's language. */
export type EduScenarioCopy = EduScenarioMeta & {
  /** What Vixi does, as a headline. */
  title: string;
  /** What the student or teacher says to Vixi. */
  prompt: string;
  /** One literal line: what Vixi did. */
  caption: string;
};

export const EDU_SCENARIOS: readonly EduScenarioMeta[] = [
  { id: "edu.study", pose: "read" },
  { id: "edu.integrity", pose: "idea" },
  { id: "edu.batch", pose: "approve" },
];

/** The film's structure plus its title, prompt and caption in `t`'s locale (`t`: a root translator). */
export function eduMeta(id: EduScenarioId, t: Translator): EduScenarioCopy {
  const m = EDU_SCENARIOS.find((s) => s.id === id);
  if (!m) throw new Error(`Unknown education scenario ${id}`);
  const k = `demos.edu.meta.${id.slice(4)}`;
  return { ...m, title: t(`${k}.title`), prompt: t(`${k}.prompt`), caption: t(`${k}.caption`) };
}
