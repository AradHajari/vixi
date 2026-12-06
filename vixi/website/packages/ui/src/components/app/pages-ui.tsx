"use client";
// Pages lane kit: thin React wrappers over the system classes (.page, .section-title, .group, .seg ...) so every page
// in this lane is framed and rowed the same way. Layout CSS: pages.css. No looks are defined here.
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import Link from "../../platform/router";
import { useT } from "../i18n/provider";
import { cx } from "../ui";
import { Icon } from "./icons";
import "./pages.css";

/** The "i" after a title: an explanation stays one tap (or click, or Enter) away instead of sitting on the page. `of` is
 *  the title's id, so the button reads "More, Devices"; hovering shows a plain-text explanation as the tooltip. */
export function InfoButton({ of, panel, open, onToggle, hint }: { of: string; panel: string; open: boolean; onToggle: () => void; hint?: string }) {
  const common = useT("app.common");
  return (
    <button type="button" id={`${of}-i`} className="icon-btn icon-btn-sm pg-info" aria-expanded={open} aria-controls={panel} aria-label={common("more")} aria-labelledby={`${of}-i ${of}`} title={hint ?? common("more")} onClick={onToggle}>
      <Icon name="info" className="" />
    </button>
  );
}
export const hintOf = (info: ReactNode) => (typeof info === "string" ? info : undefined);

/** The scrolling page body in the system frame: 760 px column, centred (`wide` = 1080 for card grids). */
export function PageFrame({ children, wide = false, className }: { children: ReactNode; wide?: boolean; className?: string }) {
  return (
    <div className="app-scroll pg-scroll">
      <div className={cx("page", wide && "page-wide", className)}>{children}</div>
    </div>
  );
}

/** The one title block: optional back link, title, one-line lead, optional actions on the right. `info` is a lead that
 *  waits behind the "i" next to the title (a page whose rows already say what it is). */
export function PageHead({ title, lead, info, actions, back, titleTestid }: { title: ReactNode; lead?: ReactNode; info?: ReactNode; actions?: ReactNode; back?: ReactNode; titleTestid?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <header className="pg-head">
      <div className="pg-head-text">
        {back}
        <div className="pg-title-row">
          <h1 id={id} className="page-title" data-testid={titleTestid}>{title}</h1>
          {info && <InfoButton of={id} panel={`${id}-info`} open={open} onToggle={() => setOpen(!open)} hint={hintOf(info)} />}
        </div>
        {lead && <div className="page-lead">{lead}</div>}
        {info && <div id={`${id}-info`} className="vx-collapse" data-open={open} inert={!open}><div><div className="page-lead">{info}</div></div></div>}
      </div>
      {actions && <div className="pg-head-actions">{actions}</div>}
    </header>
  );
}

/** A back link above a page title. */
export function BackLink({ href, onClick, children, testid }: { href?: string; onClick?: () => void; children: ReactNode; testid?: string }) {
  const inner = <><Icon name="chevron-left" className="" />{children}</>;
  return href
    ? <Link href={href} className="pg-back" data-testid={testid}>{inner}</Link>
    : <button type="button" className="pg-back" onClick={onClick} data-testid={testid}>{inner}</button>;
}

/** A titled section: `.section-title`, optional muted line under it, optional action on the right. `info` is an
 *  explanation that waits behind the "i" next to the title. */
export function Section({ id, title, description, info, action, children, className, testid }: {
  id: string; title: ReactNode; description?: ReactNode; info?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; testid?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={cx("pg-section", className)} data-testid={testid}>
      <div className="pg-section-head">
        <div className="min-w-0">
          <div className="pg-title-row">
            <h2 id={`${id}-h`} className="section-title">{title}</h2>
            {info && <InfoButton of={`${id}-h`} panel={`${id}-info`} open={open} onToggle={() => setOpen(!open)} hint={hintOf(info)} />}
          </div>
          {description && <p className="pg-section-lead">{description}</p>}
          {info && <div id={`${id}-info`} className="vx-collapse" data-open={open} inert={!open}><div><div className="pg-section-lead pg-info-text">{info}</div></div></div>}
        </div>
        {action && <div className="flex-none">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** A grouped list card (`.group`). */
export function Rows({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>) {
  return <div className={cx("group", className)} {...rest}>{children}</div>;
}

/**
 * One row of a group: optional icon tile (or any `leading` node), title, muted 13 px detail, control at the end.
 * `href` makes the whole row a link with a chevron, `onClick` a button. `wrap` lets a wide control drop under the text on phones.
 * `info` is a longer explanation that waits behind an "i" next to the title (not on a row that is itself a link or button).
 */
export function Row({ id, icon, leading, title, detail, info, children, href, onClick, htmlFor, wrap, chevron, className, testid, external }: {
  id?: string; icon?: string; leading?: ReactNode; title: ReactNode; detail?: ReactNode; info?: ReactNode; children?: ReactNode; href?: string; onClick?: () => void;
  htmlFor?: string; wrap?: boolean; chevron?: boolean; className?: string; testid?: string; external?: boolean;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const lead = leading ?? (icon ? <span aria-hidden className="tile"><Icon name={icon} className="" /></span> : null);
  const name = htmlFor ? <label id={uid} htmlFor={htmlFor} className="group-title">{title}</label> : <span id={uid} className="group-title">{title}</span>;
  const body = (
    <>
      {lead}
      <span className="pg-row-text">
        {info ? <span className="pg-title-row">{name}<InfoButton of={uid} panel={`${uid}-info`} open={open} onToggle={() => setOpen(!open)} hint={hintOf(info)} /></span> : name}
        {detail && <span className="group-detail">{detail}</span>}
        {info && <span id={`${uid}-info`} className="vx-collapse" data-open={open} inert={!open}><span className="group-detail">{info}</span></span>}
      </span>
      {children != null && children !== false && <span className="pg-row-end">{children}</span>}
      {(chevron ?? !!(href || onClick)) && <Icon name={external ? "external" : "chevron-right"} className="pg-row-chev" />}
    </>
  );
  const cls = cx("group-row", wrap && "pg-row-wrap", className);
  if (href) return external
    ? <a id={id} href={href} target="_blank" rel="noreferrer" className={cls} data-testid={testid}>{body}</a>
    : <Link id={id} href={href} className={cls} data-testid={testid}>{body}</Link>;
  if (onClick) return <button id={id} type="button" onClick={onClick} className={cls} data-testid={testid}>{body}</button>;
  return <div id={id} className={cx(cls, id && "scroll-mt-6")} data-testid={testid}>{body}</div>;
}

/** Segmented control (`.seg`, radiogroup) with the sliding thumb. `hug` sizes it to its labels instead of the full width. */
export function Seg<T extends string>({ value, options, onChange, label, hug = false, className, testid }: {
  value: T | ""; options: Array<{ value: T; label: ReactNode; disabled?: boolean; hint?: string; icon?: string; testid?: string }>; onChange: (v: T) => void; label: string;
  hug?: boolean; className?: string; testid?: string;
}) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} data-testid={testid} className={cx("seg", hug && "pg-seg-hug", className)} style={{ ["--n" as string]: options.length, ["--i" as string]: Math.max(0, i) } as CSSProperties}>
      <span aria-hidden className="seg-thumb" style={i < 0 ? { opacity: 0 } : undefined} />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} title={o.hint} data-testid={o.testid} onClick={() => { if (value !== o.value) onChange(o.value); }} className="seg-opt">
          {o.icon && <Icon name={o.icon} className="" />}{o.label}
        </button>
      ))}
    </div>
  );
}

/** Thin progress bar. `value` 0..1. */
export function Meter({ value, label, tone, className }: { value: number; label: string; tone?: "warn" | "danger"; className?: string }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} data-tone={tone} className={cx("meter", className)} style={{ ["--v" as string]: v } as CSSProperties}>
      <span />
    </div>
  );
}

/** The drawn success check of a finished flow. */
export function DrawnCheck({ small = false, className }: { small?: boolean; className?: string }) {
  return (
    <span aria-hidden className={cx("check-draw", small && "check-draw-sm", className)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 12.5l4.2 4.2 8.8-9.2" /></svg>
    </span>
  );
}

/** Dot + text status. */
export function Status({ tone = "idle", children, className, testid }: { tone?: "on" | "off" | "warn" | "idle"; children: ReactNode; className?: string; testid?: string }) {
  return <span className={cx("status", className)} data-tone={tone} data-testid={testid}><span aria-hidden className="dot" />{children}</span>;
}

/** One compact empty card: icon tile, one line, optional muted line, one action. Sits where the list would be. */
export function EmptyCard({ icon, title, children, action, testid }: { icon: string; title: ReactNode; children?: ReactNode; action?: ReactNode; testid?: string }) {
  return (
    <div className="group" data-testid={testid} role="status">
      <div className="group-row pg-row-wrap">
        <span aria-hidden className="tile"><Icon name={icon} className="" /></span>
        <span className="pg-row-text">
          <span className="group-title">{title}</span>
          {children && <span className="group-detail">{children}</span>}
        </span>
        {action && <span className="pg-row-end">{action}</span>}
      </div>
    </div>
  );
}

/** Loading rows shaped like group rows (52 px each), so the list that replaces them does not move the page. */
export function RowsSkeleton({ rows = 3, label }: { rows?: number; label?: string }) {
  return (
    <div className="group" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="group-row" aria-hidden>
          <span className="ui-skeleton size-8 flex-none rounded-[8px]" />
          <span className="pg-row-text grid gap-1.5"><span className="ui-skeleton block h-3.5 w-40 max-w-full rounded-[6px]" /><span className="ui-skeleton block h-3 w-56 max-w-full rounded-[6px]" /></span>
        </div>
      ))}
    </div>
  );
}
