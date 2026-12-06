"use client";
// Small shared pieces for the school console, on the design system.
import type { ReactNode } from "react";
import type { Translator } from "../../../lib/i18n/format";
import { cx } from "../../ui";

/** A titled block of the console: the quiet section heading (+ one muted line, + one action on the right), then its group or card. */
export function Block({ title, description, action, children, className, testid }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; testid?: string }) {
  return (
    <section className={cx("min-w-0", className)} data-testid={testid}>
      <div className="page-section-head">
        <div className="min-w-0">
          <h2 className="section-title">{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** A block whose action is a quiet button in its title row. */
export function LinkPanel({ title, description, href, children, className }: { title: ReactNode; description?: ReactNode; href?: { label: string; onClick: () => void }; children: ReactNode; className?: string }) {
  return (
    <Block className={className} title={title} description={description} action={href ? <button type="button" className="btn btn-ghost btn-sm" onClick={href.onClick}>{href.label}</button> : undefined}>
      {children}
    </Block>
  );
}

/** A settings row (`.group-row`): title + one line on the left, the control on the right (it wraps under on phones). */
export function Row({ title, hint, htmlFor, children, wrap = true }: { title: ReactNode; hint?: ReactNode; htmlFor?: string; children?: ReactNode; /** false keeps a small control (a switch) on the title's line. */ wrap?: boolean }) {
  return (
    <div className={cx("group-row justify-between gap-y-2", wrap && "flex-wrap")}>
      <div className={cx("min-w-0 flex-1", wrap && "basis-[220px]")}>
        {htmlFor ? <label htmlFor={htmlFor} className="group-title block">{title}</label> : <p className="group-title">{title}</p>}
        {hint && <p className="group-detail [text-wrap:pretty]">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** Initials avatar. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
  return <span aria-hidden className={cx("grid size-8 shrink-0 place-items-center rounded-full bg-[var(--hover)] text-xs font-semibold text-muted", className)}>{initials || "?"}</span>;
}

/** Relative "last active" text. */
export function lastActive(iso: string | null, t: Translator, now = Date.now()): string {
  if (!iso) return t("active.never");
  const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? t("active.today") : d === 1 ? t("active.yesterday") : d < 30 ? t("active.daysAgo", { count: d }) : t("active.inactive");
}

/** Search field (the system `.search`). */
export function SearchBox({ value, onChange, placeholder, testid }: { value: string; onChange: (v: string) => void; placeholder: string; testid?: string }) {
  return (
    <label className="search w-full sm:max-w-xs">
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} data-testid={testid} />
    </label>
  );
}
