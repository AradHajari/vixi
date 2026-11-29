"use client";
// Shared building blocks for the study overlays, chat cards and the school console: thin wrappers over the design
// system (styles/system.css, components/ui.css). The one learn-specific look is the per-tool tint (tokens.ts), and it
// only ever colours the small icon tile; cards, tabs, bars and buttons stay neutral / ink / accent like everywhere else.
import "./learn.css";
import { ChatLink as Link } from "../overlay/link";
import type { ReactNode } from "react";
import { ErrorBox, Skeleton, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "./glyphs";
import { TOOLS, type ToolKey, type ToolStyle } from "./tokens";

const toolOf = (t: ToolKey | ToolStyle) => (typeof t === "string" ? TOOLS[t] : t);

/** The system icon tile (`.tile`: sm 24, md 32, lg 44) carrying the tool's glyph on its soft tint. */
export function ToolTile({ tool, size = "md", className, glyph }: { tool: ToolKey | ToolStyle; size?: "sm" | "md" | "lg"; className?: string; glyph?: string }) {
  const t = toolOf(tool);
  return (
    <span aria-hidden data-tool={t.key} className={cx("tile", size === "sm" && "tile-sm", size === "lg" && "tile-lg", t.tile, t.fg, className)}>
      <LearnGlyph name={glyph ?? t.glyph} />
    </span>
  );
}

/** Scrollable body on the system page frame (`.page`, `wide` = `.page-wide`), with the tighter top an overlay needs. */
export function LearnPage({ children, width = "default", className, testid }: { children: ReactNode; width?: "narrow" | "default" | "wide"; className?: string; testid?: string }) {
  return (
    <div className="h-full overflow-y-auto overscroll-contain" data-testid={testid}>
      <div className={cx("page lr-page", width === "wide" && "page-wide", className)}>
        {children}
      </div>
    </div>
  );
}

/** Screen title row: optional back link, eyebrow, title, one muted line and actions (the app's page header). */
export function LearnHeader({ title, subtitle, eyebrow, back, actions, className }: {
  title: ReactNode; subtitle?: ReactNode; eyebrow?: ReactNode; back?: { href: string; label: string };
  actions?: ReactNode; tool?: ToolKey | ToolStyle; className?: string;
}) {
  return (
    <header className={cx("page-head", className)}>
      <div className="page-head-text">
        {back && <div className="page-head-back no-print"><Link href={back.href} className="btn btn-ghost btn-sm page-back"><LearnGlyph name="back" className="size-3.5 rtl:-scale-x-100" />{back.label}</Link></div>}
        {eyebrow && <p className="mb-1 text-xs font-medium text-faint-text">{eyebrow}</p>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-lead">{subtitle}</p>}
      </div>
      {actions && <div className="page-head-actions no-print">{actions}</div>}
    </header>
  );
}

export interface Crumb { href?: string; label: string }

/** Breadcrumb trail; the last item without `href` is the current page. */
export function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  const t = useT("app.learn.ui");
  return (
    <nav aria-label={t("breadcrumb")} className={cx("no-print mb-3 flex min-w-0 flex-wrap items-center gap-1 text-fs-13 text-muted", className)}>
      {items.map((it, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {i > 0 && <LearnGlyph name="next" className="size-3.5 shrink-0 text-faint-text rtl:-scale-x-100" />}
          {it.href ? <Link href={it.href} className="truncate transition-colors hover:text-text">{it.label}</Link> : <span aria-current="page" className="truncate text-text">{it.label}</span>}
        </span>
      ))}
    </nav>
  );
}

/** `glyph` (or the tool's glyph) is the tab's icon; `tool` no longer colours anything. */
export interface TabDef { key: string; label: string; tool?: ToolKey; glyph?: string; count?: number; href?: string }

/** A row of filter chips used as tabs (`.chip-filter`: outlined at rest, ink when picked). Links when `href` is set. */
export function Tabs({ tabs, value, onChange, label, className }: { tabs: TabDef[]; value: string; onChange?: (key: string) => void; label: string; className?: string }) {
  return (
    <div role="tablist" aria-label={label} className={cx("lr-tabs no-print", className)}>
      {tabs.map((t) => {
        const active = t.key === value;
        const glyph = t.glyph ?? (t.tool ? TOOLS[t.tool].glyph : null);
        const inner = (
          <>
            {glyph && <LearnGlyph name={glyph} />}
            {t.label}
            {t.count !== undefined && t.count > 0 && <span className="tabular-nums opacity-60">{t.count}</span>}
          </>
        );
        return t.href ? (
          <Link key={t.key} href={t.href} role="tab" aria-selected={active} data-tab={t.key} className="chip chip-filter" scroll={false}>{inner}</Link>
        ) : (
          <button key={t.key} type="button" role="tab" aria-selected={active} data-tab={t.key} className="chip chip-filter" onClick={() => onChange?.(t.key)}>{inner}</button>
        );
      })}
    </div>
  );
}

/** A `.card` with a tool tile, title and meta; the whole card is the link (it only deepens its shadow on hover). */
export function ToolCard({ tool, title, meta, href, onClick, right, children, testid, className }: {
  tool: ToolKey | ToolStyle; title: ReactNode; meta?: ReactNode; href?: string; onClick?: () => void; right?: ReactNode;
  children?: ReactNode; testid?: string; className?: string;
}) {
  const body = (
    <>
      <div className="flex items-center gap-3">
        <ToolTile tool={tool} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{title}</p>
          {meta && <p className="truncate text-fs-13 text-muted">{meta}</p>}
        </div>
        {right ?? ((href || onClick) && <LearnGlyph name="next" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />)}
      </div>
      {children}
    </>
  );
  const cls = cx("card block p-4 text-start", (href || onClick) && "lr-card-link", className);
  if (href) return <Link href={href} className={cls} data-testid={testid}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cx(cls, "w-full")} data-testid={testid}>{body}</button>;
  return <div className={cls} data-testid={testid}>{body}</div>;
}

/** Section with the system's quiet heading row. */
export function Section({ title, action, children, className, id }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={cx("page-section lr-section", className)} aria-labelledby={id}>
      <div className="page-section-head">
        <h2 id={id} className="section-title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Thin progress bar (0..1) in the accent; the fill glides (transform only). `tool` is accepted for callers and ignored. */
export function ProgressBar({ value, label, className }: { value: number; tool?: ToolKey; label?: string; className?: string }) {
  const t = useT("app.learn.ui");
  const v = Math.max(0, Math.min(1, value));
  return (
    <div role="progressbar" aria-label={label ?? t("progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} className={cx("lr-bar", className)}>
      <i style={{ transform: `scaleX(${v})` }} />
    </div>
  );
}

/** Results ring (0..1) with a centred label, in the accent (`warn` for a low score). */
export function Ring({ value, size = 132, stroke = 8, label, sublabel, tone = "accent" }: { value: number; size?: number; stroke?: number; label: ReactNode; sublabel?: ReactNode; tone?: "correct" | "accent" | "warn" }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  const color = tone === "warn" ? "var(--warn)" : tone === "correct" ? "var(--success)" : "var(--accent)";
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--hover)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - v)} className="lr-ring-arc" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-display text-fs-28 font-[650] leading-none tabular-nums tracking-tight">{label}</span>
        {sublabel && <span className="mt-1 text-xs text-muted">{sublabel}</span>}
      </div>
    </div>
  );
}

/** Empty state (the system `.empty`): a tool tile, a title, one muted line and one action. */
export function EmptyState({ tool = "tutor", glyph, title, children, action, testid, compact }: { tool?: ToolKey; glyph?: string; title: string; children?: ReactNode; action?: ReactNode; testid?: string; compact?: boolean }) {
  return (
    <div data-testid={testid} className={cx("empty vx-fade", compact && "!py-8")}>
      <ToolTile tool={tool} size="lg" glyph={glyph} />
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

export type ChipTone = "mastered" | "needs" | "new" | "neutral" | "warn" | "danger" | "info";
const CHIP_TONE: Record<ChipTone, string> = { mastered: "badge-success", needs: "badge-warn", warn: "badge-warn", danger: "badge-danger", info: "badge-accent", new: "", neutral: "" };
/** Small status badge (topic mastery, submission status). */
export function StatusChip({ tone, children, className }: { tone: ChipTone; children: ReactNode; className?: string }) {
  return <span className={cx("badge shrink-0", CHIP_TONE[tone], className)}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** The system button classes for a link or button: primary ink, secondary soft, ghost. */
export function pill(kind: "primary" | "secondary" | "ghost" = "primary", size: "sm" | "md" | "lg" = "md") {
  return cx("btn", kind === "primary" ? "btn-primary" : kind === "secondary" ? "btn-secondary" : "btn-ghost", size === "sm" && "btn-sm", size === "lg" && "btn-lg");
}

export function LoadingRows({ rows = 3, className }: { rows?: number; className?: string }) {
  const t = useT("app.learn.ui");
  return (
    <div className={cx("grid gap-3", className)} aria-busy="true" aria-label={t("loading")}>
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-16 rounded-2xl" />)}
    </div>
  );
}

/** Loading placeholder, or the error with a retry once a load failed (pairs with useLoad: pass `status` too, so a
 * 403/404 shows the friendly no-access page instead of a raw error). */
export function LoadState({ error, status, onRetry, rows = 3, className }: { error: string | null; status?: number | null; onRetry?: () => void; rows?: number; className?: string }) {
  if (error && (status === 403 || status === 404)) return <NoAccess status={status} />;
  if (error) return <ErrorBox onRetry={onRetry}>{error}</ErrorBox>;
  return <LoadingRows rows={rows} className={className} />;
}

/**
 * The friendly "you can't open this" page (docs/education/ACCESS.md, "Web app"): 403 = it exists but isn't for you
 * (a teacher-only page, another student's work), 404 = gone or in a class you're not in. Never shows raw errors.
 */
export function NoAccess({ status = 403, title, children, action }: { status?: 403 | 404; title?: string; children?: ReactNode; action?: ReactNode }) {
  const t = useT("app.learn.ui.noAccess");
  return (
    <div className="empty vx-fade mx-auto max-w-md pt-[8vh]" data-testid="no-access" data-status={status} role="alert">
      <span aria-hidden className="tile tile-lg"><LearnGlyph name={status === 404 ? "flag" : "lock"} /></span>
      <h1 className="empty-title">{title ?? (status === 404 ? t("notFoundTitle") : t("forbiddenTitle"))}</h1>
      <p className="empty-text">{children ?? (status === 404 ? t("notFoundBody") : t("forbiddenBody"))}</p>
      <div className="empty-action flex flex-wrap justify-center gap-2">{action ?? <Link href="/app" className={pill("primary")}>{t("backToChat")}</Link>}</div>
    </div>
  );
}
