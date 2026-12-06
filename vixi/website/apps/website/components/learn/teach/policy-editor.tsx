"use client";
// Class tutor policy controls (used by the assignment builder's per-assignment overrides).
import type { ClassPolicy, PolicyLocks } from "@hermes/protocol";
import { Toggle } from "@vixi/ui/components/ui";
import { Segmented } from "@vixi/ui/components/learn/teach/kit";
import { SchoolLock } from "@vixi/ui/components/learn/school/lock";

const SCHOOL_LOCK_TIP = "Set by your school";

/** Class tutor policy controls. Fields in `locks` are set by the school: disabled, with a lock and "Set by your school". */
export function PolicyEditor({ value, onChange, idPrefix = "pol", locks = {} }: { value: ClassPolicy | Partial<ClassPolicy>; onChange: (p: Partial<ClassPolicy>) => void; idPrefix?: string; locks?: PolicyLocks }) {
  return (
    <div className="space-y-4">
      <div>
        <span className="label inline-flex items-center gap-1.5">Vixi’s default tutor mode{locks.tutorMode && <LockedNote />}</span>
        <Segmented label="Tutor mode" value={value.tutorMode ?? "student_choice"} onChange={(v) => onChange({ tutorMode: v })} disabled={!!locks.tutorMode} title={locks.tutorMode ? SCHOOL_LOCK_TIP : undefined}
          options={[{ value: "student_choice", label: "Student’s choice" }, { value: "explain", label: "Explain" }, { value: "socratic", label: "Socratic" }, { value: "cram", label: "Exam cram" }]} />
        <p className="mt-1.5 text-xs text-faint">Socratic gives hints first and never the final answer. Students see a lock with your name when you set a mode.</p>
      </div>
      <Row id={`${idPrefix}-answers`} label="Allow final answers" locked={locks.allowFinalAnswers} hint="Off: Vixi only gives hints and steps on open assignments, never the answer itself.">
        <Toggle id={`${idPrefix}-answers`} label="Allow final answers" disabled={!!locks.allowFinalAnswers} checked={value.allowFinalAnswers ?? true} onChange={(v) => onChange({ allowFinalAnswers: v })} />
      </Row>
      <Row id={`${idPrefix}-transcripts`} label="Teachers can read tutor chats" locked={locks.transcriptsVisible} hint="Students are told when their Vixi chats for this class are visible to you.">
        <Toggle id={`${idPrefix}-transcripts`} label="Transcripts visible" disabled={!!locks.transcriptsVisible} checked={value.transcriptsVisible ?? false} onChange={(v) => onChange({ transcriptsVisible: v })} />
      </Row>
    </div>
  );
}
function LockedNote() {
  return <span className="inline-flex items-center gap-1 rounded-full bg-tool-tutor-soft px-2 py-0.5 text-[11px] font-medium normal-case tracking-normal text-tool-tutor" data-testid="policy-locked-note"><SchoolLock />{SCHOOL_LOCK_TIP}</span>;
}
function Row({ id, label, hint, locked, children }: { id: string; label: string; hint?: string; locked?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div><label htmlFor={id} className="inline-flex flex-wrap items-center gap-1.5 text-sm font-medium">{label}{locked && <LockedNote />}</label>{hint && <p className="mt-0.5 text-xs text-faint">{hint}</p>}</div>
      {children}
    </div>
  );
}

