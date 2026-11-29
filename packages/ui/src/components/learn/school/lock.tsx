"use client";
// "Set by your school": the lock on class policy chips and on the class settings controls a school locked.
import type { ClassPolicy, PolicyLocks } from "@hermes/protocol";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "../ui";
import { classPolicyChips } from "./logic";

/** A small lock with a hover/focus tooltip. */
export function SchoolLock({ className, tip: tipOverride }: { className?: string; tip?: string }) {
  const t = useT("app.learn.school.lock");
  const tip = tipOverride ?? t("tip");
  return (
    <span tabIndex={0} role="img" aria-label={tip} title={tip} data-testid="school-lock" className={cx("group/lock relative inline-flex shrink-0 items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-accent", className)}>
      <LearnGlyph name="lock" className="size-3.5" />
      <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-[var(--float)] px-2 py-1 text-xs font-normal text-text shadow-[var(--e-2)] group-hover/lock:block group-focus/lock:block">{tip}</span>
    </span>
  );
}

/** Policy chips for a class header: tutor mode (always) plus locked or non-default fields. */
export function ClassPolicyChips({ policy, locks, className }: { policy: ClassPolicy; locks?: PolicyLocks; className?: string }) {
  const t = useT("app.learn.school");
  return (
    <span className={cx("inline-flex flex-wrap items-center gap-1.5", className)} data-testid="class-policy-chips">
      {classPolicyChips(policy, locks, t).map((c) => (
        <span key={c.field} data-testid={`policy-chip-${c.field}`} data-locked={c.locked || undefined}
          className={cx("badge", c.locked && "text-text")}>
          {c.locked && <SchoolLock />}{c.label}
        </span>
      ))}
    </span>
  );
}
