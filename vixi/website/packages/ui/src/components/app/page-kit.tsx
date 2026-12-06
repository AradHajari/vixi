"use client";
// Shared layout pieces for the app's pages (Connections, Payments, Devices, Settings), on the system page frame:
// .page / .page-title / .page-lead / .section-title / .card / .group-row / .tile / .seg (styles/system.css). The few
// layout-only classes they need (.page-head*, .page-section*) are in app.css "Page kit".
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { cx, SkeletonRow } from "../ui";
import Link from "../../platform/router";
import { Icon } from "./icons";
import { InfoButton, hintOf } from "./pages-ui";

/** Scrolling page body with the standard centred column (`wide` for grids). */
export function Page({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="app-scroll">
      <div className={cx("page", wide && "page-wide")}>{children}</div>
    </div>
  );
}

/** A quiet "back" link for PageHeader's `back` slot (or above any page): ghost, small, with a chevron. */
export function BackLink({ children, className, ...rest }: { children: ReactNode; className?: string } & Omit<React.ComponentProps<typeof Link>, "className" | "children">) {
  return <Link className={cx("btn btn-ghost btn-sm page-back", className)} {...rest}><Icon name="chevron-left" className="size-3.5 rtl:rotate-180" />{children}</Link>;
}

/** The one page header: title (28, 24 on phones), one muted line, optional back link above, actions on the right (they wrap under on phones).
 *  `info` is an explanation that waits behind the "i" next to the title (a page whose content already says what it is). */
export function PageHeader({ title, description, info, actions, back }: { title: string; description?: ReactNode; info?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <header className="page-head">
      <div className="page-head-text">
        {back && <div className="page-head-back">{back}</div>}
        {info
          ? <div className="pg-title-row"><h1 id={id} className="page-title">{title}</h1><InfoButton of={id} panel={`${id}-info`} open={open} onToggle={() => setOpen(!open)} hint={hintOf(info)} /></div>
          : <h1 className="page-title">{title}</h1>}
        {description && <div className="page-lead">{description}</div>}
        {info && <div id={`${id}-info`} className="vx-collapse" data-open={open} inert={!open}><div><div className="page-lead">{info}</div></div></div>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </header>
  );
}

/** Empty state: an icon tile, a 15/600 title, one muted line, optional action (the same look as `Empty` in ../ui). */
export function EmptyState({ icon, title, children, action, className, role = "status", page = false, testid, headingLevel = 3 }: {
  icon: string; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string; role?: "status" | "alert"; page?: boolean; testid?: string;
  /** h2 where the page has only an h1 above it (no h2 skipped), h3 where it sits under a section heading. */
  headingLevel?: 2 | 3;
}) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className={cx("empty vx-fade", page && "min-h-dvh", className)} role={role} data-testid={testid}>
      <span aria-hidden className="tile tile-lg"><Icon name={icon} className="size-[22px]" /></span>
      <H className="empty-title">{title}</H>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** Loading rows shaped like `.group-row`s (52 px each), so the list that replaces them does not move the page. */
export function SkeletonRows({ rows = 3, label }: { rows?: number; label?: string }) {
  return (
    <div className="group" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => <SkeletonRow key={i} className="group-row" />)}
    </div>
  );
}

/** A titled section of a page (quiet 13 px heading, one sentence, optional action on the right). */
export function Group({ id, title, description, action, children, className }: {
  id: string; title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={cx("page-section scroll-mt-8", className)}>
      <div className="page-section-head">
        <div className="min-w-0">
          <h2 id={`${id}-h`} className="section-title">{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** Hairline card (`.card`, radius 16); `pad` = 16 px inside. */
export function Card({ children, className, pad = false, ...rest }: { children: ReactNode; className?: string; pad?: boolean } & React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>) {
  return <div className={cx("card", pad && "p-4", className)} {...rest}>{children}</div>;
}

/** A glyph on the system icon tile: 44 px, `small` = 32 px. */
export function Tile({ icon, className, small = false, style }: { icon: string; className?: string; small?: boolean; style?: CSSProperties }) {
  return <span aria-hidden className={cx("tile icon-tile", !small && "tile-lg", className)} style={style}><Icon name={icon} strokeWidth={1.7} className={small ? "size-[18px]" : "size-[22px]"} /></span>;
}

/** Segmented control (radiogroup) with a sliding thumb: the system `.seg`. */
export function Segmented<T extends string>({ value, options, onChange, label, size = "md", className, hug = true }: {
  value: T; options: Array<{ value: T; label: string; disabled?: boolean; hint?: string; icon?: string }>; onChange: (v: T) => void; label: string;
  size?: "md" | "lg"; className?: string; hug?: boolean;
}) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} className={cx("seg", hug && "seg-hug", size === "lg" && "seg-lg", className)} style={{ ["--n" as string]: options.length, ["--i" as string]: Math.max(0, i) }}>
      <span aria-hidden className="seg-thumb" style={{ opacity: i < 0 ? 0 : 1 }} />
      {options.map((o) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} aria-disabled={o.disabled || undefined} title={o.hint}
          onClick={() => onChange(o.value)} className={cx("seg-opt", o.disabled && "is-locked")}
        >
          {o.icon && <Icon name={o.icon} className="size-[15px]" />}{o.label}
        </button>
      ))}
    </div>
  );
}

/** A labelled row inside a card or group (`.group-row`): title + one line, control on the right. */
export function SettingRow({ id, title, description, htmlFor, trailing, children }: { id?: string; title: ReactNode; description?: ReactNode; htmlFor?: string; trailing?: boolean; children?: ReactNode }) {
  // `trailing`: the control stays at the end of the row on phones (a button that wraps under its caption reads as detached); only the narrowest screens wrap.
  return (
    <div id={id} className={cx("group-row app-settings-row justify-between gap-y-2", trailing ? "flex-nowrap max-[359px]:flex-wrap [&>:not(:first-child)]:shrink-0" : "flex-wrap", id && "scroll-mt-6")}>
      <div className={cx("min-w-0 flex-1", trailing ? "basis-[120px]" : "basis-[150px]")}>
        {htmlFor ? <label htmlFor={htmlFor} className="group-title block">{title}</label> : <p className="group-title">{title}</p>}
        {description && <p className="group-detail">{description}</p>}
      </div>
      {children}
    </div>
  );
}
