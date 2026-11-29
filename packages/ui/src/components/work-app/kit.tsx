"use client";
// Shared building blocks for /app/work: thin wrappers over the design system (styles/system.css, ui.css, the app's
// page kit) plus data and formatting helpers. Only what the system has no primitive for lives in work.css.
import Link from "../../platform/router";
import { useCallback, useEffect, useId, useRef, useState, type DependencyList, type ReactNode } from "react";
import type { ApprovalDto } from "@hermes/client";

type RiskScore = ApprovalDto["risk"];
import { errorMessage } from "../../lib/hermes";
import type { Locale } from "../../lib/i18n/config";
import type { Translator } from "../../lib/i18n/format";
import { useT } from "../i18n/provider";
import { ErrorBox, Skeleton, SkeletonRow, Spinner, cx } from "../ui";
import { Glyph } from "./glyphs";

// ---------- data ----------
export interface Loaded<T> { data: T | null; error: string | null; loading: boolean; reload: () => Promise<void>; setData: (fn: T | ((d: T | null) => T)) => void }
/** Loads on mount and when deps change. Keeps the previous data while reloading (no flash, no layout shift). */
export function useLoad<T>(fn: () => Promise<T>, deps: DependencyList): Loaded<T> {
  const [data, set] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try { const d = await run(); if (n === seq.current) { set(d); setError(null); } } catch (e) { if (n === seq.current) setError(errorMessage(e)); } finally { if (n === seq.current) setLoading(false); }
  }, [run]);
  useEffect(() => { void reload(); }, [reload]);
  const setData = useCallback((v: T | ((d: T | null) => T)) => set((d) => (typeof v === "function" ? (v as (d: T | null) => T)(d) : v)), []);
  return { data, error, loading, reload, setData };
}

/** Runs an async action with a busy flag; errors go to `onError` (default: returned as text). */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>, onError?: (msg: string, e: unknown) => void): Promise<T | undefined> => {
    setBusy(key);
    try { return await fn(); } catch (e) { onError?.(errorMessage(e), e); return undefined; } finally { setBusy(null); }
  }, []);
  return { busy, run };
}

// ---------- format ----------
// The helpers below are plain functions (called from many files, and from tests), so they read the translator that
// the work shell binds on every render (useBindKit in work-root). Unbound (unit tests) they fall back to English.
let bound: { t: Translator; locale: Locale } | null = null;
/** Binds the kit's translator and locale for the plain formatting helpers. Called by WorkRoot on each render. */
export function useBindKit() {
  const t = useT("app.work.kit");
  bound = { t, locale: t.locale };
}
/** The bound kit translator (null before the shell has rendered, e.g. in unit tests). */
export const kitT = (): Translator | null => bound?.t ?? null;
const loc = () => bound?.locale ?? "en-US";
function msg(key: string, en: string, vars?: Record<string, string | number>): string {
  return bound ? bound.t(key, vars) : en;
}
/** Lazy label map: each read resolves the bound translator, so it follows the app language. */
export function labelMap<T extends Record<string, unknown>, R>(src: T, read: (k: string, v: T[keyof T]) => R): Record<string, R> {
  const out: Record<string, R> = {};
  for (const k of Object.keys(src)) Object.defineProperty(out, k, { enumerable: true, get: () => read(k, src[k] as T[keyof T]) });
  return out;
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return msg("time.never", "never");
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 0) return until(iso, now);
  if (s < 45) return msg("time.justNow", "just now");
  if (s < 3600) { const n = Math.round(s / 60); return msg("time.minAgo", `${n} min ago`, { n }); }
  if (s < 86_400) { const n = Math.round(s / 3600); return msg("time.hoursAgo", `${n} h ago`, { n }); }
  if (s < 86_400 * 30) { const d = Math.round(s / 86_400); return d === 1 ? msg("time.yesterday", "yesterday") : msg("time.daysAgo", `${d} days ago`, { n: d }); }
  return new Date(iso).toLocaleDateString(loc(), { month: "short", day: "numeric", year: s > 86_400 * 300 ? "numeric" : undefined });
}
export function until(iso: string, now = Date.now()): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return msg("time.now", "now");
  if (s < 3600) { const n = Math.max(1, Math.round(s / 60)); return msg("time.inMin", `in ${n} min`, { n }); }
  if (s < 86_400) { const n = Math.round(s / 3600); return msg("time.inHours", `in ${n} h`, { n }); }
  const d = Math.round(s / 86_400);
  return d === 1 ? msg("time.tomorrow", "tomorrow") : msg("time.inDays", `in ${d} days`, { n: d });
}
export const dateShort = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(loc(), { month: "short", day: "numeric" }) : "—");
export const dateTime = (iso: string) => new Date(iso).toLocaleString(loc(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export function money(cents: number, opts: { exact?: boolean; currency?: string } = {}) {
  const v = cents / 100;
  const digits = opts.exact || v % 1 !== 0 ? 2 : 0;
  return v.toLocaleString(loc(), { style: "currency", currency: opts.currency ?? "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${Math.round(x * 100)}%`);
/** English-only counter, kept for callers outside the translated screens. New code uses an ICU plural message instead. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString(loc())} ${n === 1 ? one : many}`;
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("") || "?";
const ROLE_EN: Record<string, string> = {
  owner: "Owner", admin: "Admin", security_admin: "Security admin", billing_admin: "Billing admin", member: "Member", guest: "Guest", viewer: "Viewer",
  school_admin: "School admin", teacher: "Teacher", student: "Student", guardian: "Guardian",
};
export const ROLE_LABEL: Record<string, string> = labelMap(ROLE_EN, (k, en) => msg(`role.${k}`, en));
const PROVIDER_SRC: Record<string, { label: string; glyph: string; named?: boolean }> = {
  drive: { label: "Google Drive", glyph: "folder", named: true }, sharepoint: { label: "SharePoint", glyph: "folder", named: true }, slack: { label: "Slack", glyph: "hash", named: true },
  notion: { label: "Notion", glyph: "doc", named: true }, confluence: { label: "Confluence", glyph: "doc", named: true }, jira: { label: "Jira", glyph: "list", named: true }, linear: { label: "Linear", glyph: "list", named: true },
  github: { label: "GitHub", glyph: "terminal", named: true }, gmail: { label: "Gmail", glyph: "mail", named: true }, upload: { label: "Uploads", glyph: "upload" }, web: { label: "Web pages", glyph: "globe" },
  zendesk: { label: "Zendesk", glyph: "chat", named: true }, hubspot: { label: "HubSpot", glyph: "chart", named: true }, salesforce: { label: "Salesforce", glyph: "chart", named: true },
  meeting: { label: "Meeting notes", glyph: "calendar" },
  google: { label: "Google", glyph: "folder", named: true }, microsoft: { label: "Microsoft", glyph: "folder", named: true },
};
/** Product names (Google Drive, Slack...) stay as they are; generic ones (Uploads, Web pages, Meeting notes) are translated. */
export const PROVIDER: Record<string, { label: string; glyph: string }> = (() => {
  const out: Record<string, { label: string; glyph: string }> = {};
  for (const [k, v] of Object.entries(PROVIDER_SRC)) {
    out[k] = Object.defineProperties({} as { label: string; glyph: string }, {
      label: { enumerable: true, get: () => (v.named ? v.label : msg(`provider.${k}`, v.label)) },
      glyph: { enumerable: true, value: v.glyph },
    });
  }
  return out;
})();
const CLASS_EN: Record<string, string> = { public: "Public", internal: "Internal", confidential: "Confidential", restricted: "Restricted" };
export const CLASS_LABEL: Record<string, string> = labelMap(CLASS_EN, (k, en) => msg(`classification.${k}`, en));

// ---------- layout ----------
/** The scrolling page body on the system frame: `.page-wide` (1080) by default, `narrow` = `.page` (760). */
export function Page({ children, narrow = false, className }: { children: ReactNode; narrow?: boolean; className?: string }) {
  return (
    <div className="wk-scroll">
      <div className={cx("page vx-route", !narrow && "page-wide", className)}>{children}</div>
    </div>
  );
}
export function Head({ title, lede, actions, back }: { title: ReactNode; lede?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        {back && <div className="page-head-back"><Link href={back.href} className="btn btn-ghost btn-sm page-back"><Glyph name="back" className="size-3.5 rtl:rotate-180" />{back.label}</Link></div>}
        <h1 className="page-title">{title}</h1>
        {lede && <p className="page-lead">{lede}</p>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </header>
  );
}
export function Section({ id, title, sub, action, children, className }: { id?: string; title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  const auto = useId();
  const hid = `${id ?? auto}-h`;
  return (
    <section id={id} aria-labelledby={hid} className={cx("page-section wk-section", className)}>
      <div className="page-section-head">
        <div className="min-w-0">
          <h2 id={hid} className="section-title">{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

// ---------- states ----------
export function LoadingRows({ n = 3, className }: { n?: number; className?: string }) {
  const t = useT("app.work.kit");
  return (
    <div className={cx("group", className)} aria-busy="true" aria-label={t("loading")}>
      {Array.from({ length: n }, (_, i) => <SkeletonRow key={i} className="group-row" />)}
    </div>
  );
}
export function LoadingCards({ n = 3, h = 168 }: { n?: number; h?: number }) {
  const t = useT("app.work.kit");
  return <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label={t("loading")}>{Array.from({ length: n }, (_, i) => <Skeleton key={i} className="rounded-[var(--r-lg)]" />).map((el, i) => <div key={i} style={{ height: h }} className="grid">{el}</div>)}</div>;
}
export function ErrorState({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <ErrorBox onRetry={onRetry}>{error}</ErrorBox>;
}
export function EmptyState({ icon = "sparkle", title, children, action }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty vx-fade">
      <span aria-hidden className="tile tile-lg"><Glyph name={icon} /></span>
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
/** Loading → error → content, keeping the layout stable. */
export function Loader<T>({ state, skeleton, children }: { state: Loaded<T>; skeleton?: ReactNode; children: (d: T) => ReactNode }) {
  if (state.data !== null) return <>{children(state.data)}</>;
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  return <>{skeleton ?? <LoadingRows />}</>;
}

// ---------- bits ----------
const BADGE_TONE = { ok: "badge-success", warn: "badge-warn", bad: "badge-danger", accent: "badge-accent", ink: "wk-badge-ink" } as const;
/** A status badge (`.badge`). */
export function Pill({ tone, children, icon, className, ...rest }: { tone?: keyof typeof BADGE_TONE; icon?: string; children: ReactNode; className?: string } & React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx("badge", tone && BADGE_TONE[tone], className)} {...rest}>{icon && <Glyph name={icon} className="size-3" />}{children}</span>;
}
export function Avatar({ name, agent = false, tone, size }: { name: string; agent?: boolean; tone?: string; size?: "sm" | "lg" }) {
  return <span aria-hidden className={cx("wk-avatar", agent && "wk-avatar-agent", size === "sm" && "wk-avatar-sm", size === "lg" && "wk-avatar-lg")} data-tone={tone ?? "violet"}>{initials(name)}</span>;
}
/** `approve` is the view's one primary action (ink); green only ever marks things that are done. */
const BTN_KIND = { primary: "btn-primary", secondary: "btn-secondary", ghost: "btn-ghost", danger: "btn-danger", approve: "btn-primary" } as const;
export function Btn({ kind = "secondary", size, icon, busy, children, className, ...rest }: {
  kind?: keyof typeof BTN_KIND; size?: "sm"; icon?: string; busy?: boolean; children?: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const t = useT("app.work.kit");
  return (
    <button type="button" className={cx("btn", BTN_KIND[kind], size === "sm" && "btn-sm", className)} disabled={busy || rest.disabled} {...rest}>
      {busy ? <Spinner className="size-3.5" label={t("working")} /> : icon ? <Glyph name={icon} className="size-4" /> : null}
      {children}
    </button>
  );
}
export function BtnLink({ href, kind = "secondary", size, icon, children, className, ...rest }: { href: string; kind?: "primary" | "secondary" | "ghost"; size?: "sm"; icon?: string; children: ReactNode; className?: string } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return <Link href={href} className={cx("btn", BTN_KIND[kind], size === "sm" && "btn-sm", className)} {...rest}>{icon && <Glyph name={icon} className="size-4" />}{children}</Link>;
}

const RISK_DIMS: Array<{ key: "reversibility" | "money" | "reach" | "sensitivity"; icon: string }> = [
  { key: "reversibility", icon: "undo" },
  { key: "money", icon: "money" },
  { key: "reach", icon: "reach" },
  { key: "sensitivity", icon: "lock" },
];
/** Four badges: how undoable, how much money, how far it reaches, how sensitive. */
export function RiskChips({ risk, compact = false }: { risk: RiskScore; compact?: boolean }) {
  const t = useT("app.work.kit.risk");
  if (compact && !RISK_DIMS.some((d) => Math.round(risk[d.key]) >= 2)) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t("title")}>
      {RISK_DIMS.map((d) => {
        const v = Math.max(0, Math.min(3, Math.round(risk[d.key])));
        // Compact (list rows): only what is elevated, so a row of calm items stays calm.
        if (compact && v < 2) return null;
        const label = t(`${d.key}.label`);
        const word = t(`${d.key}.words.${v}`);
        return (
          <li key={d.key} className={cx("badge wk-risk", v === 2 && "badge-warn", v === 3 && "badge-danger")} data-level={v} title={t("chipTitle", { label, word })} data-testid={`risk-${d.key}`}>
            <span className="wk-risk-bars" aria-hidden><i /><i /><i /></span>
            <span><span className={compact ? "sr-only" : "opacity-70"}>{t("chipLabel", { label })} </span>{word}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** The system segmented control (sliding thumb); scrolls sideways when the options do not fit a phone. */
export function Seg<T extends string>({ value, options, onChange, label, className }: { value: T; options: Array<{ value: T; label: ReactNode; count?: number }>; onChange: (v: T) => void; label: string; className?: string }) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div className={cx("wk-seg-scroll", className)}>
      <div role="radiogroup" aria-label={label} className="seg seg-hug" style={{ ["--n" as string]: options.length, ["--i" as string]: Math.max(0, i) }}>
        <span aria-hidden className="seg-thumb" style={{ opacity: i < 0 ? 0 : 1 }} />
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className="seg-opt" onClick={() => onChange(o.value)}>
            {o.label}{o.count !== undefined && <span className="tabular-nums text-faint-text">{o.count}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Field({ label, htmlFor, help, error, children, className }: { label: ReactNode; htmlFor: string; help?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <div className={cx("wk-field", className)}>
      <label htmlFor={htmlFor} className="label">{label}</label>
      {children}
      {error ? <p className="field-help text-danger-text" id={`${htmlFor}-err`} role="alert">{error}</p> : help ? <p className="field-help" id={`${htmlFor}-help`}>{help}</p> : null}
    </div>
  );
}

/** Side sheet on the native <dialog> (focus trap, Esc, top layer): slides in from the edge, a bottom sheet on phones. */
export function Drawer({ open, onClose, title, sub, children, footer, testid }: { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; testid?: string }) {
  const t = useT("app.common");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="wk-drawer" aria-labelledby={`${id}-t`} data-testid={testid}
      onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex items-start justify-between gap-4 px-5 pb-3 pt-4">
            <div className="min-w-0">
              <h2 id={`${id}-t`} className="modal-title">{title}</h2>
              {sub && <p className="modal-desc">{sub}</p>}
            </div>
            <button type="button" onClick={onClose} className="icon-btn -me-1.5" aria-label={t("close")} title={t("close")}><Glyph name="x" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-2">{children}</div>
          {footer && <div className="wk-drawer-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export function Stat({ value, label, hint }: { value: ReactNode; label: ReactNode; hint?: ReactNode }) {
  return (
    <div className="wk-stat">
      <span className="wk-stat-v">{value}</span>
      <span className="wk-stat-l">{label}</span>
      {hint && <span className="text-xs text-faint-text">{hint}</span>}
    </div>
  );
}
export function Meter({ value, max, tone, label }: { value: number; max: number; tone?: "warn" | "ok"; label: string }) {
  const p = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return <div className="wk-meter" data-tone={tone ?? (p > 85 ? "warn" : undefined)} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}><i style={{ transform: `scaleX(${p / 100})` }} /></div>;
}

export function CopyField({ value, label, testid }: { value: string; label: string; testid?: string }) {
  const t = useT("app.common");
  const k = useT("app.work.kit");
  const [done, setDone] = useState(false);
  return (
    <div className="wk-secret" data-testid={testid}>
      <span className="min-w-0 flex-1 select-all">{value}</span>
      <button type="button" className="btn btn-ghost btn-sm shrink-0" aria-label={k("copyLabel", { label })} title={k("copyLabel", { label })}
        onClick={async () => { try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1400); } catch { /* clipboard blocked */ } }}>
        <Glyph name={done ? "check" : "copy"} className="size-4" />{done ? t("copied") : t("copy")}
      </button>
    </div>
  );
}

/** Icon button that copies `value` (an invite link) and confirms with a check; `onCopied` e.g. toasts. */
export function CopyBtn({ value, label, disabled, title, onCopied }: { value: string | null; label: string; disabled?: boolean; title?: string; onCopied?: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="icon-btn" aria-label={label} title={title ?? label} disabled={disabled || !value} data-testid="copy-link"
      onClick={async () => {
        if (!value) return;
        try { await navigator.clipboard.writeText(value); setDone(true); onCopied?.(); setTimeout(() => setDone(false), 1400); } catch { /* clipboard blocked */ }
      }}>
      <Glyph name={done ? "check" : "link"} />
    </button>
  );
}

/** After inviting: one row per person with whether the email went out, and the link to copy (send it yourself when not). */
export function InviteResultList({ rows }: { rows: Array<{ email: string; url: string; emailed: boolean }> }) {
  const t = useT("app.work.kit.inviteResult");
  if (!rows.length) return null;
  const notEmailed = rows.filter((r) => !r.emailed).length;
  return (
    <div className="space-y-3" role="status" data-testid="invite-links">
      {notEmailed > 0 && <p className="banner"><span className="banner-text">{t("note", { count: notEmailed })}</span></p>}
      <ul className="group">
        {rows.map((r) => (
          <li key={r.email} className="group-row" data-testid="invite-result">
            <span className="tile"><Glyph name={r.emailed ? "check" : "mail"} /></span>
            <div className="min-w-0 flex-1">
              <p className="group-title truncate">{r.email}</p>
              <p className="group-detail">{r.emailed ? t("emailSent") : t("sendYourself")}</p>
            </div>
            <CopyBtn value={r.url} label={t("copyLabel", { email: r.email })} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Keeps the current tab of a horizontally scrolling tab row in view (sets scrollLeft only; the page never jumps). */
export function useActiveTabInView(dep: unknown) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = Math.max(0, el.offsetLeft - nav.offsetLeft - (nav.clientWidth - el.offsetWidth) / 2);
  }, [dep]);
  return ref;
}
