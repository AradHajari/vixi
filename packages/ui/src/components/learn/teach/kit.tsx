"use client";
// Teach-specific pieces for classes, assignments and grading (teacher + student), all on the design system: the
// segmented control (`.seg`), status badges (`.badge`), due dates, form fields, card panels, confirm dialog, stat tiles. Page frame, breadcrumbs, tabs, glyphs and data hooks live in ../ui.
import type { ReactNode } from "react";
import type { Assignment, SubmissionStatus } from "@hermes/protocol";
import type { Translator } from "../../../lib/i18n/format";
import { Modal, Spinner, cx } from "../../ui";
import { useT } from "../../i18n/provider";

/** Segmented control (radiogroup): the system `.seg` with its sliding thumb. It scrolls sideways inside its own box when the options do not fit (phones). */
export function Segmented<T extends string>({ value, onChange, options, label, disabled, title, block, className }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string; testid?: string }>; label: string; size?: "sm" | "md"; disabled?: boolean; title?: string; /** Fill the width with equal options. */ block?: boolean; className?: string }) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div className={cx(block ? "w-full" : "max-w-full overflow-x-auto [scrollbar-width:none]", className)}>
      <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} title={title} className={cx("seg", !block && "seg-hug !max-w-none", disabled && "opacity-60")} style={{ ["--n" as string]: options.length, ["--i" as string]: Math.max(0, i) }}>
        <span aria-hidden className="seg-thumb" style={{ opacity: i < 0 ? 0 : 1 }} />
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} onClick={() => onChange(o.value)} data-testid={o.testid} className="seg-opt">
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export type PillTone = "neutral" | "faint" | "grade" | "tutor" | "success" | "accent" | "warn" | "danger";
/** `grade` = a draft by Vixi: neutral with an accent dot. Green is only for approved / done. */
const TONES: Record<PillTone, string> = {
  neutral: "", faint: "text-faint-text", grade: "", tutor: "badge-accent", success: "badge-success", accent: "badge-accent", warn: "badge-warn", danger: "badge-danger",
};
/** Small status badge (the system `.badge`). */
export function Pill({ tone = "neutral", children, className, title }: { tone?: PillTone; children: ReactNode; className?: string; title?: string }) {
  return <span title={title} data-tone={tone} className={cx("badge", TONES[tone], className)}>{tone === "grade" && <i aria-hidden className="dot text-accent" />}{children}</span>;
}

/** Badge tone per submission status; the label is app.learn.teach.kit.status.<status>. */
export const SUBMISSION_TONE: Record<SubmissionStatus, PillTone> = {
  missing: "faint", submitted: "neutral", grading: "grade", graded: "grade", reviewed: "success", released: "accent", returned: "accent",
};
export function SubmissionPill({ status, late }: { status: SubmissionStatus; late?: boolean }) {
  const t = useT("app.learn.teach.kit");
  return <span className="inline-flex items-center gap-1"><Pill tone={SUBMISSION_TONE[status]}>{t(`status.${status}`)}</Pill>{late && <Pill tone="warn">{t("late")}</Pill>}</span>;
}
export function AssignmentStatusPill({ a }: { a: Pick<Assignment, "status"> }) {
  const t = useT("app.learn.teach.kit");
  return a.status === "draft" ? <Pill tone="faint">{t("draft")}</Pill> : a.status === "closed" ? <Pill tone="neutral">{t("closed")}</Pill> : <Pill tone="accent">{t("published")}</Pill>;
}

/** "Due Mon, Oct 5, 9:00 AM" / "Was due …" / "No due date", in the app language (`t` scoped to app.learn.teach.kit). */
export function formatDue(iso: string | null | undefined, t: Translator, now = Date.now()): string {
  if (!iso) return t("noDueDate");
  const ms = Date.parse(iso);
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const day = d.toLocaleDateString(t.locale, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  const time = d.toLocaleTimeString(t.locale, { hour: "numeric", minute: "2-digit" });
  return t(ms < now ? "wasDue" : "due", { day, time });
}
/** <input type="datetime-local"> value ↔ ISO. */
export const toLocalInput = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="label">{label}</label>
      {children}
      {hint && <p className="field-help">{hint}</p>}
    </div>
  );
}

/** A `.card` with a title row: title, one muted line, actions on the right. (`tint` is accepted for callers and ignored.) */
export function Panel({ title, description, actions, children, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; tint?: "grade" | "tutor" }) {
  return (
    <section className={cx("card p-4", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-[200px]">
          <h2 className="text-fs-15 font-semibold tracking-[-0.01em]">{title}</h2>
          {description && <p className="mt-0.5 text-fs-13 text-muted [text-wrap:pretty]">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Confirm({ open, title, body, confirmLabel, danger, busy, onConfirm, onClose }: { open: boolean; title: string; body?: ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  const tc = useT("app.common");
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>{tc("cancel")}</button>
      <button type="button" className={cx("btn", danger ? "btn-danger" : "btn-primary")} disabled={busy} onClick={onConfirm}>{busy && <Spinner className="size-3.5" />}{confirmLabel}</button>
    </>}>
      {body && <div className="text-sm text-muted">{body}</div>}
    </Modal>
  );
}

/** A plain number in a `.card`: label, value, one faint line. */
export function StatTile({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="card p-4">
      <div className="text-fs-13 text-muted">{label}</div>
      <div className="mt-1 font-display text-fs-24 font-[650] leading-[30px] tabular-nums tracking-[-0.022em]">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-faint-text">{hint}</div>}
    </div>
  );
}

export function downloadText(name: string, text: string, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Class colour dot (falls back to the accent). */
export function ClassDot({ color, className }: { color: string | null | undefined; className?: string }) {
  return <span aria-hidden className={cx("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: color || "var(--accent)" }} />;
}
