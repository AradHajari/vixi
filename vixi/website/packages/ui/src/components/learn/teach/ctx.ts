// What the teacher's assignment views (build, submissions, grade, regrades) share.
import type { Assignment, EduClass, RubricItem, Submission } from "@hermes/protocol";
import type { Loaded } from "../ui";

export interface AssignmentCtx {
  /** null: a personal grading batch (no class, no student accounts: export or pass back instead of release). */
  a: Assignment; setA: (a: Assignment) => void; cls: EduClass | null;
  rubric: Loaded<RubricItem[]>; subs: Loaded<Submission[]>;
  go: (view: string, extra?: Record<string, string>) => void;
}

/** An assignment opens in the grading overlay over chat (/app?grade=<id>); `view` picks its section. */
export const assignmentHref = (id: string, view?: string) => `/app?grade=${encodeURIComponent(id)}${view ? `&view=${view}` : ""}`;
