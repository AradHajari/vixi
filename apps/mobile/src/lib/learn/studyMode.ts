// Study-mode chip in the chat composer (contract §4): Explain / Socratic / Cram, sent as `metadata.edu`.
// A class policy that fixes the mode locks the chip. Pure, unit tested.
import type { ClassPolicy, EduChatMeta, TutorMode } from "@hermes/protocol";

export const MODES: ReadonlyArray<{ value: TutorMode; label: string; hint: string }> = [
  { value: "explain", label: "Explain", hint: "Clear explanations and worked answers." },
  { value: "socratic", label: "Socratic", hint: "Hints and questions first. Vixi won't hand you the final answer." },
  { value: "cram", label: "Cram", hint: "Fast recall drills before an exam." },
];

export interface ChipState { mode: TutorMode | null; locked: boolean; reason: string | null }

/**
 * `chosen`: what the student picked (null = off, plain chat). `policy`: the class policy in force for this chat,
 * if any. A teacher policy other than `student_choice` wins and locks the chip.
 */
export function chipState(chosen: TutorMode | null, policy?: Pick<ClassPolicy, "tutorMode"> | null, teacher = "your teacher"): ChipState {
  if (policy && policy.tutorMode !== "student_choice") {
    const label = MODES.find((m) => m.value === policy.tutorMode)?.label ?? policy.tutorMode;
    return { mode: policy.tutorMode, locked: true, reason: `${label} mode is set by ${teacher} for this class.` };
  }
  return { mode: chosen, locked: false, reason: null };
}

/** The `metadata` for HermesClient.chat, or undefined when there is nothing to send. */
export function chatMetadata(state: ChipState, ctx: Omit<EduChatMeta, "mode"> = {}): { edu: EduChatMeta } | undefined {
  const edu: EduChatMeta = {};
  if (state.mode) edu.mode = state.mode;
  if (ctx.setId) edu.setId = ctx.setId;
  if (ctx.classId) edu.classId = ctx.classId;
  if (ctx.assignmentId) edu.assignmentId = ctx.assignmentId;
  return Object.keys(edu).length ? { edu } : undefined;
}

export const modeLabel = (m: TutorMode | null) => (m ? MODES.find((x) => x.value === m)!.label : "Study mode");
