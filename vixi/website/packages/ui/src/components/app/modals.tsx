"use client";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HermesApiError } from "@hermes/client";
import { SOCIAL_PROVIDER_NAMES, siteHostFromInput, siteSuggestions, socialProvidersFor, type SocialProvider } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { serviceName } from "../../lib/format";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, SecretInput, Spinner, cx } from "../ui";
import { useBackClose } from "../../lib/back-stack";
import Link, { useRouter } from "../../platform/router";
import { useAppAccount, useAppClient, useAppToast } from "./app-root";
import { Icon } from "./icons";
import { SocialLogo } from "./social-logo";
import { startSignIn } from "../../lib/site-signin";

function siteOf(origin: string | null | undefined, fallback: string): string {
  try { return origin ? new URL(origin).hostname : fallback; } catch { return fallback; }
}

/** B6 secure credential sheet: values go straight to the vault and are never shown again. */
export function CredentialModal() {
  const t = useT("app.modals.credential");
  const { client } = useAppClient();
  const { toast } = useAppToast();
  const { credentialQueue, resolveCredential, bumpConnections } = useAppAccount();
  const req = credentialQueue[0];
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "social" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Is the Chrome/Safari extension connected? Then Vixi can already use the user's own sign-in for a site.
  const router = useRouter();
  const [extension, setExtension] = useState<boolean | null>(null);
  useEffect(() => { setValues({}); setError(null); }, [req?.id]);
  const isSite = !!req && (req.kind === "site_login" || req.scope === "connection:site_logins");
  useEffect(() => {
    if (!req?.id || !isSite) { setExtension(null); return; }
    let live = true;
    client.connections().then((all) => { if (live) setExtension(all.some((c) => (c.id === "chrome" || c.id === "safari") && c.state === "connected")); }).catch(() => { if (live) setExtension(null); });
    return () => { live = false; };
  }, [client, req?.id, isSite]);
  if (!req) return null;
  const ready = req.fields.length > 0;
  // A website login the agent asked for: saved into Saved site logins for that site (Connections tab).
  const site = req.kind === "site_login" || (req.scope === "connection:site_logins" && req.origin) ? siteOf(req.origin, req.service) : null;
  // The Connections card asks without a page: the user names the site (suggestions from the known-site map), then picks how they sign in.
  const cardSite = !site && req.scope === "connection:site_logins" && req.fields.some((f) => f.name === "site");
  const typedSite = cardSite ? siteHostFromInput(values.site ?? "") : "";
  const complete = ready && req.fields.every((f) => (values[f.name] ?? "").length > 0);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!req || !complete) return;
    setBusy("save"); setError(null);
    try {
      await client.fulfilCredential(req.id, values);
      setValues({});
      resolveCredential(req.id);
      bumpConnections();
      toast(t("saved", { service: serviceName(req.service) }), "success");
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(null); }
  }
  // "Continue with Google / Apple": no password exists for this account. Nothing is saved; Vixi hands the browser tab over
  // so the user signs in on the real site themselves, and keeps that browser session.
  async function continueWith(provider: SocialProvider) {
    const where = site ?? typedSite;
    if (!req || !where || busy) return;
    setBusy("social"); setError(null);
    try {
      await client.socialCredential(req.id, provider, site ? undefined : where);
      setValues({});
      resolveCredential(req.id);
      bumpConnections();
      toast(t("social.started", { site: where }), "success");
      // The chat page opens the browser view now with a "Sign in on <site>, then tap Done" banner. From the card there is no page
      // yet: it also asks Vixi to open the site and hand it over (a ?q= link only pre-fills the composer, it never sends).
      startSignIn({ site: where, provider, ask: site ? undefined : t("social.askVixi", { site: where }) });
      if (!site) router.push("/app");
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(null); }
  }
  const providers = site ? socialProvidersFor(req.origin ?? site) : typedSite ? socialProvidersFor(typedSite) : [];
  const socialSite = site ?? typedSite;
  // Decline is the single close path: Escape, the X and a backdrop click all end the request on the server too,
  // so it never lingers as pending and the sheet cannot come back on another device or after a reload.
  async function decline() {
    if (!req || busy) return;
    const id = req.id;
    setValues({}); setError(null);
    resolveCredential(id);
    try {
      await client.declineCredential(id);
      bumpConnections();
    } catch (err) {
      // 409/404: already handled somewhere else, nothing to undo.
      if (err instanceof HermesApiError && (err.status === 409 || err.status === 404)) { bumpConnections(); return; }
      toast(errorMessage(err), "error");
    }
  }

  const note = "flex items-start gap-2.5 text-fs-13 leading-[18px] text-muted";
  const socialBlock = providers.length > 0 && (
    <div className="grid gap-3" data-testid="social-login">
      <div className="grid gap-2">
        {providers.map((p) => (
          <button key={p} type="button" className="btn btn-secondary btn-block" data-testid={`social-${p}`} aria-label={t("social.continueWith", { provider: SOCIAL_PROVIDER_NAMES[p] })} onClick={() => continueWith(p)} disabled={!!busy}>
            {busy === "social" ? <Spinner /> : <SocialLogo provider={p} />}{t("social.continueWith", { provider: SOCIAL_PROVIDER_NAMES[p] })}
          </button>
        ))}
      </div>
      <p className="field-help !mt-0">{t("social.note", { site: socialSite })}</p>
      {extension === true && <p className="field-help !mt-0" data-testid="social-extension">{t("social.extensionOn", { site: socialSite })}</p>}
      {extension === false && <p className="field-help !mt-0" data-testid="social-extension">{t("social.extensionOff", { site: socialSite })} <Link href="/app/connections" className="link">{t("social.extensionLink")}</Link></p>}
      <div className="flex items-center gap-3 text-fs-12 text-faint-text" role="separator"><span className="divider flex-1" />{t("social.orPassword")}<span className="divider flex-1" /></div>
    </div>
  );
  const fieldRow = (f: (typeof req.fields)[number], i: number) => (
    <div key={f.name}>
      <label htmlFor={`cred-${f.name}`} className="label">{f.label}</label>
      {f.secret ? (
        <SecretInput id={`cred-${f.name}`} name={f.name} value={values[f.name] ?? ""} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} autoFocus={i === 0} autoComplete={site ? "current-password" : "new-password"} />
      ) : (
        <>
          <input id={`cred-${f.name}`} name={f.name} className="input" value={values[f.name] ?? ""} onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.value }))} autoFocus={i === 0} autoComplete={site ? "username" : "off"} type={site ? "text" : undefined}
            {...(cardSite && f.name === "site" ? { list: "cred-site-suggest", inputMode: "url" as const, autoCapitalize: "none", spellCheck: false, placeholder: "instacart.com" } : {})} />
          {cardSite && f.name === "site" && <datalist id="cred-site-suggest">{siteSuggestions(values.site ?? "", 8).map((h) => <option key={h} value={h} />)}</datalist>}
        </>
      )}
    </div>
  );

  return (
    <Modal
      open onClose={decline}
      title={site ? t("siteLoginTitle", { site }) : t("title", { service: serviceName(req.service) })}
      description={req.reason || undefined}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={decline} disabled={!!busy}>{t("decline")}</button>
          <button type="submit" form="cred-form" className="btn btn-primary" disabled={!complete || !!busy}>{busy === "save" ? <Spinner /> : null}{t("saveSecurely")}</button>
        </>
      }
    >
      <form id="cred-form" onSubmit={save} className="grid gap-4" autoComplete={site ? "on" : "off"} data-testid="credential-form">
        {!ready && <div className="flex justify-center py-6"><Spinner /></div>}
        {req.fields.filter((f) => cardSite && f.name === "site").map((f, i) => fieldRow(f, i))}
        {socialBlock}
        {req.fields.filter((f) => !(cardSite && f.name === "site")).map((f, i) => fieldRow(f, i + (cardSite ? 1 : 0)))}
        <p className={note}>
          <span aria-hidden className="tile tile-sm -mt-[3px]"><Icon name="lock" className="size-3.5" /></span>
          {site ? t("siteLoginNote", { site }) : req.scope && !req.scope.startsWith("connection:") ? t("vaultNoteScope", { scope: req.scope }) : t("vaultNote")}
        </p>
        {credentialQueue.length > 1 && <p className="text-fs-12 text-faint-text">{t("moreWaiting", { count: credentialQueue.length - 1 })}</p>}
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Modal>
  );
}

/** B9: when both Claude Code and Codex are connected, ask once which is the default. */
export function EngineChoiceModal() {
  const t = useT("app.modals.engine");
  const { client } = useAppClient();
  const { toast } = useAppToast();
  const { engine, setSettings, refreshEngine } = useAppAccount();
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { try { setLater(sessionStorage.getItem("hermes:engine-later") === "1"); } catch { /* ignore */ } }, []);
  if (!engine?.needsChoice || later) return null;
  async function choose(e: "claude_code" | "codex") {
    setBusy(e); setError(null);
    try {
      setSettings(await client.updateSettings({ codingDefaultEngine: e }));
      await refreshEngine();
      toast(t("nowDefault", { engine: e === "codex" ? "Codex" : "Claude Code" }), "success");
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(null); }
  }
  return (
    <Modal
      open size="sm" onClose={() => { try { sessionStorage.setItem("hermes:engine-later", "1"); } catch { /* ignore */ } setLater(true); }}
      title={t("title")}
      description={t("description")}
    >
      <div className="grid gap-3" data-testid="engine-choice">
        <div className="group">
          {(["claude_code", "codex"] as const).map((e) => (
            <button key={e} type="button" className="group-row" onClick={() => choose(e)} disabled={!!busy}>
              <span aria-hidden className="tile">{busy === e ? <Spinner /> : <Icon name="terminal" className="size-[18px]" />}</span>
              <span className="min-w-0 flex-1">
                <span className="group-title block">{e === "codex" ? "Codex" : "Claude Code"}</span>
                <span className="group-detail block">{e === "codex" ? t("codexHint") : t("claudeHint")}</span>
              </span>
              <Icon name="chevron-right" className="size-4 shrink-0 text-faint-text rtl:rotate-180" />
            </button>
          ))}
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Modal>
  );
}

/** Shared dialog/sheet primitive: a centred dialog on desktop, a bottom sheet on phones (see Modal in ../ui). */
export { Modal as Dialog, Modal as Sheet };

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  /** data-testid override (default `ctx-<id>`). */
  testid?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A hairline before this item (starts a new group). */
  separator?: boolean;
  /** Shortcut shown at the end of the row ("⌘K"). */
  kbd?: string;
  onSelect: () => void;
}
export interface ContextMenuPoint { x: number; y: number }

/** A narrow touch screen: the menu is a bottom sheet instead of a list at the pointer. */
const sheetQuery = "(pointer: coarse) and (max-width: 639.98px)";
const isSheet = () => typeof matchMedia === "function" && matchMedia(sheetQuery).matches;
const LEAVE_MS = 220;

/**
 * The app's menu for a point on screen (right-click, "…" buttons, chips): system `.menu` rows that pop from the corner
 * they open at; a bottom sheet on phones. Arrow-key roving focus, Esc / outside / Tab to close, focus goes back to
 * where it was. Mounts closed and flips to data-state="open" on the next frame; unmounts after the leave transition.
 * Pair with useContextMenuTrigger() to open it by right-click, the Menu key or a long press.
 */
export function ContextMenu({ at, items, label, onClose }: { at: ContextMenuPoint | null; items: ContextMenuItem[]; label: string; onClose: () => void }) {
  const [shown, setShown] = useState<ContextMenuPoint | null>(at);
  const [state, setState] = useState<"open" | "closed">("closed");
  const [sheet, setSheet] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const last = useRef<ContextMenuItem[]>(items);
  if (at) last.current = items;

  useEffect(() => {
    if (at) {
      setSheet(isSheet()); setShown(at); setState("closed");
      // Two frames: the closed state has to be painted once before it can animate to open.
      let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => setState("open")); });
      return () => cancelAnimationFrame(raf);
    }
    if (!shown) return;
    setState("closed");
    const t = setTimeout(() => setShown(null), LEAVE_MS);
    return () => clearTimeout(t);
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the menu inside the viewport (flip left/up when it would overflow) and grow it from the corner at the pointer.
  useLayoutEffect(() => {
    if (!shown || sheet || !ref.current) { setPos(null); return; }
    const el = ref.current;
    const w = el.offsetWidth, h = el.offsetHeight, m = 8;
    const up = shown.y + h + m > window.innerHeight && shown.y - h >= m;
    const left = Math.max(m, Math.min(shown.x, window.innerWidth - w - m));
    const top = up ? shown.y - h : Math.max(m, Math.min(shown.y, window.innerHeight - h - m));
    setPos({ left, top, origin: `${left < shown.x ? "right" : "left"} ${up ? "bottom" : "top"}` });
  }, [shown, sheet]);

  const open = !!at;
  useBackClose(open, onClose);
  // The latest onClose without re-running the effect below: an owner that passes a new function on every render would
  // otherwise send focus back to the trigger in the middle of an open menu.
  const close = useRef(onClose);
  close.current = onClose;
  const byKeys = useRef(false);
  useEffect(() => {
    if (!open) return;
    const shut = () => close.current();
    const onDown = (e: Event) => { if (!ref.current?.contains(e.target as Node)) shut(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); } };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", shut);
    window.addEventListener("blur", shut);
    const prev = document.activeElement as HTMLElement | null;
    // Opened from the keyboard (the trigger shows its focus ring) or with the pointer / a long press.
    try { byKeys.current = !!prev?.matches(":focus-visible"); } catch { byKeys.current = false; }
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("blur", shut);
      prev?.isConnected && prev.focus?.({ preventScroll: true });
    };
  }, [open]);

  // The keyboard goes into the menu once it is on screen and placed (it is mounted a render after it is asked for, so a
  // frame after opening was too early and focus stayed on the trigger: the arrow keys did nothing). Once per opening.
  // Opened from the keyboard, the first row is ready (Enter picks it). Opened with the pointer or as a touch sheet, the
  // menu itself takes focus: no ring on a row nobody chose, and the arrow keys still walk the rows.
  const entered = useRef(false);
  const placed = !!shown && (sheet || !!pos);
  useEffect(() => {
    if (!open) { entered.current = false; return; }
    if (!placed || entered.current || !ref.current) return;
    entered.current = true;
    const first = !sheet && byKeys.current ? ref.current.querySelector<HTMLElement>("[role=menuitem]:not([disabled])") : null;
    (first ?? ref.current).focus({ preventScroll: true });
  }, [open, placed, sheet]);

  if (!shown || typeof document === "undefined") return null;
  const list = open ? items : last.current;
  const onKeyDown = (e: React.KeyboardEvent) => {
    const els = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([disabled])") ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); els[(n + els.length) % els.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? -1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key === "Tab") { e.preventDefault(); onClose(); }
  };
  // The menu is portalled, but React still bubbles its events to the owner's ancestors: without this a right-click,
  // long-press or click inside it reaches the trigger's own handlers (reopening the menu, or activating the row under it).
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const quiet = { onPointerDown: stop, onPointerMove: stop, onPointerUp: stop, onPointerCancel: stop, onClick: stop, onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); } };
  return createPortal(
    <>
      {sheet && <div aria-hidden className="menu-scrim" data-state={state} {...quiet} />}
      <div
        ref={ref} role="menu" aria-label={label} data-state={state} data-testid="ctx-menu" tabIndex={-1} onKeyDown={onKeyDown} {...quiet}
        className={sheet ? "menu menu-sheet outline-none" : "menu menu-ctx pop outline-none"}
        style={sheet ? undefined : { left: pos?.left ?? shown.x, top: pos?.top ?? shown.y, transformOrigin: pos?.origin, visibility: pos ? "visible" : "hidden" }}
      >
        {sheet && <span aria-hidden className="modal-grip" />}
        {list.map((it, i) => (
          <Fragment key={it.id}>
            {it.separator && i > 0 && <div role="separator" className="menu-sep" />}
            <button
              type="button" role="menuitem" disabled={it.disabled} tabIndex={-1}
              className={cx("menu-item", it.danger && "menu-item-danger")} data-testid={it.testid ?? `ctx-${it.id}`}
              onClick={() => { onClose(); it.onSelect(); }}
            >
              {it.icon && <span aria-hidden className="menu-icon">{it.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.kbd && <span aria-hidden className="menu-kbd">{it.kbd}</span>}
            </button>
          </Fragment>
        ))}
      </div>
    </>,
    document.body,
  );
}

/** Props for an element that opens a ContextMenu: right-click, the Menu key / Shift+F10, or a 450ms touch long-press. */
export function useContextMenuTrigger(open: (at: ContextMenuPoint) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<ContextMenuPoint | null>(null);
  const suppress = useRef(false);
  const cancel = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  useEffect(() => cancel, [cancel]);
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (e.nativeEvent instanceof MouseEvent && e.clientX === 0 && e.clientY === 0) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); // keyboard-invoked
        open({ x: r.left + 16, y: r.bottom });
      } else open({ x: e.clientX, y: e.clientY });
    },
    onPointerDown: (e: RPointerEvent) => {
      if (e.pointerType !== "touch") return;
      start.current = { x: e.clientX, y: e.clientY };
      cancel();
      timer.current = setTimeout(() => { suppress.current = true; open({ x: e.clientX, y: e.clientY }); navigator.vibrate?.(8); }, 450);
    },
    onPointerMove: (e: RPointerEvent) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // Swallow the click that ends a long press so the row is not also activated.
    onClickCapture: (e: React.MouseEvent) => { if (suppress.current) { suppress.current = false; e.preventDefault(); e.stopPropagation(); } },
  };
}
