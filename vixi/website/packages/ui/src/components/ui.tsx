"use client";
import { startDynamicType } from "../lib/dynamic-type";
import { TavixMark } from "./brand/logo";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "./i18n/provider";
import { useBackClose } from "../lib/back-stack";
import "./ui.css";

export function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}

/** The Vixi logo mark, shown wherever the app used to show the purple orb (kept under the old name so every caller changes at once). */
export function Orb({ size = 28, pulse = false, className }: { size?: number; pulse?: boolean; className?: string }) {
  return <TavixMark size={size} className={cx("inline-block shrink-0", pulse && "animate-orb", className)} />;
}

/** Default accessibility copy of the shared widgets (app.ui); English fallback where the namespace is not loaded (marketing site). */
function useUiCopy() {
  const t = useT("app.ui");
  return (key: string, fallback: string) => (t.has(key) ? t(key) : fallback);
}

export function Spinner({ className, label }: { className?: string; label?: string }) {
  const u = useUiCopy();
  return <span role="status" aria-label={label ?? u("loading", "Loading")} className={cx("spinner", className)} />;
}

/**
 * Accessible modal on the native <dialog> (focus trap, Esc, top layer). Desktop: a centred sheet that fades in with a
 * small scale. Phones: a bottom sheet that slides up, buttons stacked with the primary on top. Content stays mounted
 * for the exit. Looks: ui.css `.modal*`.
 */
const FIELD_IN = [":where(.modal-body, .modal-bare) input:not([type=hidden], [type=checkbox], [type=radio], [type=file], [type=range], [type=color], :disabled, [readonly])", ":where(.modal-body, .modal-bare) textarea:not(:disabled, [readonly])"];
/** The first field of a dialog that a person types in (text-like inputs and text areas; not switches, pickers or read-only values). */
const FIRST_FIELD = FIELD_IN.join(", ");

export function Modal({
  open, onClose, title, description, children, footer, size = "md", dismissable = true, labelledBy, bare, ariaLabel,
}: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl"; dismissable?: boolean; labelledBy?: string;
  /** No header, body padding or footer: the children fill the sheet (search-first pickers). `ariaLabel` names it. */
  bare?: boolean; ariaLabel?: string;
}) {
  const u = useUiCopy();
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const id = useId();
  const [mounted, setMounted] = useState(open);
  // The last content shown, so the exit doesn't show an empty (or half-cleared) sheet.
  const last = useRef<{ title: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode }>({ title });
  if (open) last.current = { title, description, children, footer };
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      setMounted(true);
      // Where the keyboard starts. The browser picks the dialog's first control, the close button. Better: the control the
      // body names ([data-autofocus]); else, with a keyboard at hand, the first field to type in (on touch a field would
      // raise the on-screen keyboard over the sheet before the person has read it, so there it stays as it was).
      if (!d.open) {
        d.showModal();
        requestAnimationFrame(() => {
          const named = d.querySelector<HTMLElement>("[data-autofocus]");
          const typing = typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
          (named ?? (typing ? d.querySelector<HTMLElement>(FIRST_FIELD) : null))?.focus();
        });
      }
      return;
    }
    if (d.open) d.close();
    const t = setTimeout(() => setMounted(false), 240);
    return () => clearTimeout(t);
  }, [open]);
  useBackClose(open && dismissable, onClose);
  // Hairlines above the body and the footer only while content is scrolled under them.
  const edges = useCallback(() => {
    const b = body.current;
    if (!b) { foot.current?.removeAttribute("data-edge"); return; }
    b.dataset.scrolled = String(b.scrollTop > 0);
    if (foot.current) foot.current.dataset.edge = String(b.scrollHeight - b.clientHeight - b.scrollTop > 1);
  }, []);
  useEffect(() => {
    if (!open) return;
    edges();
    const b = body.current;
    if (!b || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(edges);
    ro.observe(b);
    if (b.firstElementChild) ro.observe(b.firstElementChild);
    return () => ro.disconnect();
  }, [open, mounted, bare, edges]);
  const c = open ? { title, description, children, footer } : last.current;
  const hasBody = c.children != null && c.children !== false && c.children !== "";
  return (
    <dialog
      ref={ref}
      {...(bare ? { "aria-label": ariaLabel } : { "aria-labelledby": labelledBy ?? `${id}-t` })}
      onCancel={(e) => { e.preventDefault(); if (dismissable) onClose(); }}
      onClick={(e) => { if (dismissable && e.target === ref.current) onClose(); }}
      onKeyDown={(e) => {
        // Type and press Enter. Half of the dialogs are not forms, so Enter in their field did nothing. Only where it is
        // unambiguous: the dialog has one field to type in and one main button (never a delete button), and the field
        // did not use Enter itself.
        if (e.key !== "Enter" || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
        const el = e.target, d = ref.current;
        if (!d || !(el instanceof HTMLInputElement) || el.form || !/^(text|email|url|tel|number|password)$/.test(el.type) || el.hasAttribute("role") || el.hasAttribute("aria-autocomplete")) return;
        if (d.querySelectorAll(FIRST_FIELD).length !== 1) return;
        const main = foot.current?.querySelectorAll<HTMLButtonElement>('button.btn-primary:not(:disabled, [aria-disabled="true"])');
        if (main?.length === 1) { e.preventDefault(); main[0]!.click(); }
      }}
      className={cx("modal", size !== "md" && `modal-${size}`)}
    >
      {(open || mounted) && bare && (
        <div className="modal-box modal-bare">
          <span aria-hidden className="modal-grip" />
          {c.children}
        </div>
      )}
      {(open || mounted) && !bare && (
        <div className="modal-box">
          <span aria-hidden className="modal-grip" />
          <div className="modal-head">
            <div className="min-w-0">
              <h2 id={`${id}-t`} className="modal-title">{c.title}</h2>
              {c.description && <p className="modal-desc">{c.description}</p>}
            </div>
            {dismissable && (
              <button type="button" onClick={onClose} className="icon-btn modal-close" aria-label={u("close", "Close")} title={u("close", "Close")}>
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M5.5 5.5l9 9M14.5 5.5l-9 9" /></svg>
              </button>
            )}
          </div>
          {hasBody && <div ref={body} className="modal-body" onScroll={edges}>{c.children}</div>}
          {c.footer && <div ref={foot} className="modal-foot">{c.footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export function ErrorBox({ children, onRetry, retryLabel }: { children: ReactNode; onRetry?: () => void; retryLabel?: string }) {
  const u = useUiCopy();
  return (
    <div role="alert" className="error-box vx-fade">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden><circle cx="10" cy="10" r="7.5" /><path d="M10 6.2v4.6M10 13.6v.1" /></svg>
      <span className="min-w-0 flex-1">{children}</span>
      {onRetry && <button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>{retryLabel ?? u("retry", "Retry")}</button>}
    </div>
  );
}

/** Empty state: an icon tile, a title, one muted line, one action. */
export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty vx-fade">
      {icon && <span aria-hidden className="tile tile-lg">{icon}</span>}
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** A loading block. Size and shape it with utilities (`h-4 w-40`), or use SkeletonText / SkeletonRow for content shapes. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("skel", className)} />;
}

/** Loading text: `lines` bars of 14 px, the last one shorter. */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return <div aria-hidden className={cx("skel-text", className)}>{Array.from({ length: Math.max(1, lines) }, (_, i) => <span key={i} className="skel" />)}</div>;
}

/** The loading twin of a `.group-row`: a 32 px tile and two bars, 52 px high. */
export function SkeletonRow({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cx("skel-row", className)}>
      <span className="skel" />
      <span className="skel-row-lines"><span className="skel" /><span className="skel" /></span>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; id?: string }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className="toggle">
      <span className="toggle-knob" />
    </button>
  );
}

export function SecretInput({ id, value, onChange, placeholder, autoFocus, autoComplete = "off", name }: {
  id: string; value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; autoComplete?: string; name?: string;
}) {
  const u = useUiCopy();
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        id={id} name={name} type={show ? "text" : "password"} className="input pe-12 font-mono" value={value} autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete={autoComplete} spellCheck={false} autoCapitalize="off"
      />
      <button type="button" onClick={() => setShow((s) => !s)} title={show ? u("hide", "Hide") : u("show", "Show")}
        className="icon-btn absolute inset-y-0 end-1.5 my-auto" aria-label={show ? u("hideValue", "Hide value") : u("showValue", "Show value")}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" />
          {show && <path d="M4 20 20 4" />}
        </svg>
      </button>
    </div>
  );
}

export type Theme = "dark" | "light" | "system";
const THEME_KEY = "hermes:theme";
/** "system" follows the OS; the result is what <html data-theme> carries. */
export function resolveTheme(t: Theme): "light" | "dark" {
  return t === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : t;
}
/**
 * Sets <html data-theme> and the colour-scheme / theme-color metas (page background: #fff light, #000 dark).
 * `fade`: a switch on a page already on screen (a toggle, the OS appearance, another tab) cross-fades the whole page in one
 * composited step (a root view transition, globals.css), so every surface, text and mascot changes together, no flash.
 * Instant under reduced motion, in a hidden page, and where view transitions are missing.
 */
export function setResolvedTheme(r: "light" | "dark", { fade = false }: { fade?: boolean } = {}) {
  const el = document.documentElement;
  const apply = () => {
    if (el.dataset.theme !== r) el.dataset.theme = r;
    const meta = (name: string, content: string) => {
      let m = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
      if (!m) { m = document.createElement("meta"); m.name = name; document.head.appendChild(m); }
      if (m.content !== content) m.content = content;
    };
    meta("color-scheme", r);
    meta("theme-color", r === "dark" ? "#000000" : "#ffffff");
  };
  const doc = document as Document & { startViewTransition?: (update: () => void) => unknown };
  if (fade && el.dataset.theme !== r && typeof doc.startViewTransition === "function" && document.visibilityState === "visible"
    && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    try { doc.startViewTransition(apply); return; } catch { /* another transition is mid-flight: switch now */ }
  }
  apply();
}
export function applyTheme(t: Theme) {
  try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  setResolvedTheme(resolveTheme(t), { fade: true });
}
/** The saved preference; "system" when nothing (or something unknown) is saved. */
export function currentTheme(): Theme {
  try { const t = localStorage.getItem(THEME_KEY); if (t === "light" || t === "dark") return t; } catch { /* ignore */ }
  return "system";
}
let themeSyncUsers = 0;
let stopThemeSync: (() => void) | null = null;
/**
 * Keeps <html data-theme> on the saved preference after first paint (lib/theme-script.ts sets it before paint): puts
 * it back if a client re-render restored the server default, follows the OS while the preference is "system", and
 * picks up a change made in another tab. Every root mounts it (VixiShell for the installed apps, RootDocument for the
 * website, AppRoot), so the screens before sign-in follow a live light/dark switch too, not only /app. One set of
 * listeners however many roots hold it; returns the release.
 */
export function startThemeSync(): () => void {
  if (themeSyncUsers++ === 0) {
    const sync = (fade: boolean) => setResolvedTheme(resolveTheme(currentTheme()), { fade });
    sync(false);
    const mo = new MutationObserver(() => sync(false));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => sync(true);
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY) sync(true); };
    mq.addEventListener("change", onScheme);
    addEventListener("storage", onStorage);
    const stopType = startDynamicType();
    stopThemeSync = () => { mo.disconnect(); mq.removeEventListener("change", onScheme); removeEventListener("storage", onStorage); stopType(); };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--themeSyncUsers === 0) { stopThemeSync?.(); stopThemeSync = null; }
  };
}
export function useThemeSync() {
  useEffect(() => startThemeSync(), []);
}
/** useThemeSync for a server-rendered root (the website's RootDocument): renders nothing. */
export function ThemeSync() {
  useThemeSync();
  return null;
}
/** The theme <html data-theme> shows right now, live (the OS, a toggle, another tab). "light" on the server. */
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribeTheme, readTheme, () => "light");
}
function readTheme(): "light" | "dark" { return document.documentElement.dataset.theme === "dark" ? "dark" : "light"; }
function subscribeTheme(onChange: () => void) {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => mo.disconnect();
}

export function ThemeToggle({ className }: { className?: string }) {
  // Live: the icon follows the OS appearance and other tabs too, not just this button's own clicks.
  const theme = useResolvedTheme();
  const t = useT("common.theme");
  useEffect(() => {
    // Error shells (the 404) are rendered client-side, so the inline theme script in <head> never runs there.
    setResolvedTheme(resolveTheme(currentTheme()));
  }, []);
  const next = theme === "light" ? "dark" : "light";
  return (
    <button
      type="button"
      // The utilities repeat what .icon-btn-lg/.theme-toggle give in the app (same values): the frozen marketing
      // stylesheet (apps/website/app/marketing-site.css) has neither class, only the Tailwind utilities it scans from
      // here, and without them the button laid out at 0x0 in the public header.
      className={cx("icon-btn icon-btn-lg theme-toggle inline-grid size-9 shrink-0 place-items-center *:size-[18px] *:[grid-area:1/1] *:data-[on=false]:opacity-0", className)}
      aria-label={next === "dark" ? t("toDark") : t("toLight")}
      title={next === "dark" ? t("toDark") : t("toLight")}
      onClick={() => applyTheme(next)}
    >
      <svg viewBox="0 0 24 24" data-on={theme === "light"} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20.5 13.4A8.5 8.5 0 1 1 10.6 3.5a6.6 6.6 0 0 0 9.9 9.9z" /></svg>
      <svg viewBox="0 0 24 24" data-on={theme === "dark"} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="4" /><path d="M12 2.5v1.8M12 19.7v1.8M5.3 5.3l1.3 1.3M17.4 17.4l1.3 1.3M2.5 12h1.8M19.7 12h1.8M5.3 18.7l1.3-1.3M17.4 6.6l1.3-1.3" /></svg>
    </button>
  );
}

export function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true, () => false);
  return Promise.resolve(false);
}
