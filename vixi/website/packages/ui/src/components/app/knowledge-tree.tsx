"use client";
// The building blocks of "What Vixi knows" (memory and skills): the tab switch, the search field, a collapsible
// section and the loading shapes. All looks come from the design system; layout lives in knows-page.css.
import { useId, type KeyboardEvent, type ReactNode } from "react";
import { Skeleton, cx } from "../ui";
import { Icon } from "./icons";
import "./knows-page.css";

/** The Memory / Skills switch: a radiogroup on `.seg` (←/→ move, the thumb slides). */
export function TabSwitch<T extends string>({ value, options, onChange, label }: {
  value: T; options: Array<{ value: T; label: string; icon?: string }>; onChange: (v: T) => void; label: string;
}) {
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(i + step + options.length) % options.length]!;
    onChange(next.value);
    e.currentTarget.querySelector<HTMLElement>(`[data-value="${next.value}"]`)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="seg kn-seg" style={{ ["--n" as string]: options.length, ["--i" as string]: i }} onKeyDown={onKey}>
      <span aria-hidden className="seg-thumb" />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} data-value={o.value} className="seg-opt" onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} />}{o.label}
        </button>
      ))}
    </div>
  );
}

/** `.search` with a clear button that fades in once there is text (Esc clears too). */
export function SearchField({ id, value, onChange, label, placeholder, clearLabel, testId }: {
  id: string; value: string; onChange: (v: string) => void; label: string; placeholder: string; clearLabel: string; testId?: string;
}) {
  return (
    <div className="search kn-search">
      <Icon name="search" />
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id} type="search" value={value} placeholder={placeholder} autoComplete="off" data-testid={testId}
        onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); onChange(""); } }}
      />
      <button type="button" className="icon-btn icon-btn-sm kn-search-clear" data-on={!!value} aria-label={clearLabel} tabIndex={value ? 0 : -1} onClick={() => onChange("")}>
        <Icon name="x" />
      </button>
    </div>
  );
}

/** One collapsible section: a `.group` whose first row opens and closes the rows under it. */
export function Section({ title, badge, actions, open, onToggle, children, path, testId }: {
  title: ReactNode; badge?: ReactNode; actions?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode; path?: string; testId?: string;
}) {
  const id = useId();
  return (
    <section className="group kn-group" data-path={path} data-testid={testId}>
      <div className="group-row kn-head">
        <button type="button" className="kn-head-btn" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <span dir="auto" className="group-title kn-head-title">{title}</span>
          {badge}
          <Icon name="chevron-down" className="kn-chev" />
        </button>
        {actions}
      </div>
      <div id={id} className="vx-collapse" data-open={open} inert={!open}>
        <div><div className="kn-body">{children}</div></div>
      </div>
    </section>
  );
}

/** Loading shape of the memory list: two sections with a few two-line rows. */
export function MemorySkeleton({ label }: { label: string }) {
  return (
    <div className="kn-list" aria-busy="true" aria-label={label}>
      {[3, 2].map((rows, g) => (
        <div key={g} className="group" aria-hidden>
          <div className="group-row"><Skeleton className="h-4 w-24" /></div>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="group-row kn-skel-row"><Skeleton className={cx("h-4", i % 2 ? "w-1/2" : "w-2/3")} /><Skeleton className="h-3 w-32" /></div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Loading shape of the skills grid. */
export function SkillsSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label}>
      <div className="section-title" aria-hidden><Skeleton className="h-3 w-20" /></div>
      <div className="kn-skills" aria-hidden>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="card kn-skill"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-24" /></div>
        ))}
      </div>
    </div>
  );
}
