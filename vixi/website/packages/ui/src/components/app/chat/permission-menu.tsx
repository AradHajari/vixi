"use client";
// Approval-mode pill + menu for the composer, and the small popover-menu primitive the composer's attach menu reuses.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { SESSION_APPROVAL_MODE, type ApprovalState } from "@hermes/client";
import type { ReviewMode, SessionApprovalMode } from "@hermes/protocol";
import { ModeSync, type ModeSyncView } from "../../../lib/approval-mode-sync";
import { chatModePick, effectiveMode } from "../../../lib/composer";
import { useT } from "../../i18n/provider";
import { errorMessage } from "../../../lib/hermes";
import { Spinner, cx } from "../../ui";
import { Icon } from "../icons";
import { useApp } from "../app-root";
import Link from "../../../platform/router";
import "./composer.css";
import { useBackClose } from "../../../lib/back-stack";

// ---------------------------------------------------------------- popover menu primitive

/** Open/close with a 160 ms exit (the element stays mounted until it has faded). */
export function usePresence(open: boolean, ms = 160): { mounted: boolean; shown: boolean } {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(r);
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return { mounted, shown };
}

const ITEM_SEL = '[role^="menuitem"]:not([aria-disabled="true"])';

export interface MenuPopoverProps {
  open: boolean;
  onClose: (opts?: { refocus?: boolean }) => void;
  /** The wrapper holding trigger + menu: clicks inside it don't close. */
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
  className?: string;
  /** Which side of the trigger the menu grows from. */
  align?: "start" | "end";
  id?: string;
  /** The composer's menus: never taller than the room between the chat header and the composer (they scroll inside). */
  fit?: boolean;
}

/** role=menu popover above its trigger: fade + scale from the bottom corner, arrow keys, Home/End, Esc, Tab closes. */
export function MenuPopover({ open, onClose, anchor, label, children, className, align = "start", id, fit }: MenuPopoverProps) {
  const { mounted, shown } = usePresence(open);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (anchor.current && !anchor.current.contains(e.target as Node)) onClose(); };
    // Esc closes the menu wherever focus is (an item that unmounts drops focus to <body>, QA-038).
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose({ refocus: true }); } };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", esc); };
  }, [open, anchor, onClose]);

  // It opens upward, so it is never taller than the room above it (a new chat on a phone has the composer mid-screen):
  // it scrolls inside instead of sliding its first lines under the header.
  useLayoutEffect(() => {
    const el = box.current;
    if (!fit || !open || !mounted || !el) return;
    const size = () => {
      const top = Math.max(0, document.querySelector(".ct-head")?.getBoundingClientRect().bottom ?? 0);
      el.style.maxHeight = `${Math.max(160, Math.round(el.getBoundingClientRect().bottom - top - 8))}px`;
    };
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [fit, open, mounted]);

  // Focus the checked item (or the first) when opening.
  useBackClose(open, () => onClose());
  useEffect(() => {
    if (!open || !mounted) return;
    const el = box.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>(ITEM_SEL));
    // A menu of plain items focuses the checked one; the Ask/Smart/Auto control has radios, not items: focus its checked radio so Esc and arrows work.
    const first = items.find((i) => i.getAttribute("aria-checked") === "true") ?? items[0] ?? el.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    first?.focus({ preventScroll: true });
    // A menu that scrolls shows its choice: scrolled inside the menu only, the page stays put.
    if (first && el.scrollHeight > el.clientHeight && items.indexOf(first) > 0) el.scrollTop = Math.max(0, first.offsetTop - el.clientHeight / 2);
  }, [open, mounted]);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(box.current?.querySelectorAll<HTMLElement>(ITEM_SEL) ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? items.length - 1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose({ refocus: true }); }
    else if (e.key === "Tab") onClose();
  };

  if (!mounted) return null;
  return (
    <div
      ref={box} id={id} role="menu" aria-label={label} onKeyDown={onKey} data-state={shown && open ? "open" : "closed"}
      className={cx(
        "menu pop absolute bottom-full mb-2", fit && "overflow-y-auto overscroll-contain",
        align === "start" ? "start-0 origin-bottom-left" : "end-0 origin-bottom-right",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MenuItem({ children, onSelect, checked, icon, hint, radio, tone, testid }: {
  children: ReactNode; onSelect: () => void; checked?: boolean; icon?: ReactNode; hint?: ReactNode; radio?: boolean; tone?: "warn"; testid?: string;
}) {
  return (
    <button
      type="button" role={radio ? "menuitemradio" : "menuitem"} aria-checked={radio ? !!checked : undefined} tabIndex={-1}
      onClick={onSelect} data-testid={testid}
      className={cx("menu-item", !!hint && "!items-start")}
    >
      {icon !== undefined && <span className={cx("menu-icon", !!hint && "mt-px", tone === "warn" && "!text-warn")}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {hint && <span className="menu-hint">{hint}</span>}
      </span>
      {radio && (
        <svg viewBox="0 0 24 24" className={cx("menu-check transition-opacity duration-150", !!hint && "mt-0.5", checked ? "opacity-100" : "opacity-0")} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      )}
    </button>
  );
}

export function MenuSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="py-0.5">
      <p id={id} className="menu-label">{title}</p>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- approval mode

export function ShieldGlyph({ className = "size-4", mode }: { className?: string; mode?: ReviewMode }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
      {mode === "manual" && <path d="M12 8.5v4M12 15.5v.01" />}
      {mode === "smart" && <path d="M9 12l2 2 4-4" />}
      {mode === "auto" && <path d="M13 7.5L9.5 12.5h5L11 17" />}
    </svg>
  );
}

export interface PermissionState {
  /** The mode in effect for what's sent next. */
  effective: ReviewMode;
  /** The chat's override (or the local pick before the chat exists). null = follow the default. */
  sessionMode: SessionApprovalMode;
  /** The global default (Settings). */
  defaultMode: ReviewMode;
}

/**
 * Loads and changes this chat's approval mode for the composer (the default lives in Settings → Approvals). Before the
 * chat exists the pick is kept locally (`pending`) and handed to onSend; after that it goes to the server.
 */
export function usePermission(sessionId: string | null) {
  const { client, settings, toast } = useApp();
  const t = useT("app.chat.permission");
  const [view, setView] = useState<ModeSyncView<ApprovalState>>({ state: null, busy: false });
  const server = view.state;
  // QA-003: picks show at once and stale server answers (the initial load, an older pick's PUT) never flip them back.
  const [sync] = useState(() => new ModeSync<ApprovalState>(setView));
  const [pending, setPending] = useState<SessionApprovalMode>(null);
  /** A pick made before the chat existed, to confirm once it does. */
  const carried = useRef<SessionApprovalMode | undefined>(undefined);
  const latest = useRef({ settings, toast, t });
  latest.current = { settings, toast, t };

  const put = useCallback((id: string, mode: SessionApprovalMode) => {
    const base = sync.current ?? { mode: latest.current.settings.reviewMode, floors: [] };
    const optimistic: ApprovalState = { ...base, sessionMode: mode, effective: mode ?? base.mode };
    return sync.pick(optimistic, () => client.setSessionApprovalMode(id, mode)).then((err) => {
      if (err) latest.current.toast(latest.current.t("changeFailed", { error: errorMessage(err) }), "error");
    });
  }, [client, sync]);

  // The last state seen per chat: switching back shows it at once instead of the default until the load answers.
  const cache = useRef(new Map<string, ApprovalState>());
  if (sessionId && view.state) cache.current.set(sessionId, view.state);

  useEffect(() => {
    sync.reset(sessionId ? cache.current.get(sessionId) ?? null : null);
    if (!sessionId) return;
    const want = carried.current;
    carried.current = undefined;
    // The chat was created with a local pick: it shows now and the server gets it (idempotent if the caller already set it).
    if (want !== undefined && want !== null) { void put(sessionId, want); return; }
    void sync.load(() => client.approvalState(sessionId));
  }, [client, sessionId, sync, put]);

  // QA-039: a mode changed on another device: its event refreshes it; a tab shown again re-reads (frames missed while hidden).
  const { onEvent } = useApp();
  useEffect(() => {
    if (!sessionId) return;
    const refresh = () => { if (document.visibilityState !== "hidden") void sync.load(() => client.approvalState(sessionId)); };
    document.addEventListener("visibilitychange", refresh);
    // The instance announces every mode change (session.approval_mode); a run's activity frames change nothing here.
    const offMode = onEvent(SESSION_APPROVAL_MODE, (b) => { if ((b as { sessionId?: string } | null)?.sessionId === sessionId) refresh(); });
    return () => { document.removeEventListener("visibilitychange", refresh); offMode(); };
  }, [client, sessionId, sync, onEvent]);

  const defaultMode: ReviewMode = server?.mode ?? settings.reviewMode;
  const sessionMode: SessionApprovalMode = sessionId ? server?.sessionMode ?? null : pending;
  const state: PermissionState = { effective: effectiveMode(defaultMode, sessionMode), sessionMode, defaultMode };

  const setChatMode = useCallback(async (mode: SessionApprovalMode) => {
    if (!sessionId) { setPending(mode); return; }
    await put(sessionId, mode);
  }, [put, sessionId]);
  const busy = view.busy;

  /** Call when a message is sent: returns the local pick (if any) and resets it. */
  const takePending = useCallback((): SessionApprovalMode | undefined => {
    if (sessionId || pending === null) return undefined;
    const p = pending;
    carried.current = p;
    setPending(null);
    return p;
  }, [pending, sessionId]);

  return { state, busy, setChatMode, takePending };
}

const MODES = ["manual", "smart", "auto"] as const;

/** The small down-caret every option chip ends with. */
export function Caret() {
  return <svg viewBox="0 0 10 10" className="chip-caret" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 3.75 5 6.75l3-3" /></svg>;
}

/**
 * The approval-mode pill and its menu for THIS chat: one segmented control (Ask · Smart · Auto) with a sliding thumb,
 * one short line for the shown mode underneath (its whole explanation opens from the "i"), and on top a quiet line with
 * the one link that applies: "Change default" (Settings → Approvals), or "Use default" when the chat has its own mode. A pick sticks to the chat even when it equals
 * today's default. The pill shows the mode in effect, with a dot when the chat has its own.
 */
export function PermissionMenu({ state, busy, onChatMode, align = "end", extra }: {
  state: PermissionState; busy?: boolean;
  /** More settings for this chat under the mode (the answer timer). */
  extra?: ReactNode;
  onChatMode: (m: SessionApprovalMode) => void;
  align?: "start" | "end";
}) {
  const t = useT("app.chat.permission");
  const common = useT("app.common");
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback((o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) trigger.current?.focus(); }, []);
  const eff = state.effective;
  const idx = MODES.indexOf(eff);
  const own = state.sessionMode !== null;
  const defaultLabel = t(`pill.${state.defaultMode}`);
  const pick = (m: SessionApprovalMode) => { const v = chatModePick(m, state.sessionMode); if (v !== undefined) onChatMode(v); };
  const choose = (m: ReviewMode) => pick(m);
  const onSeg = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const next = MODES[(idx + d + 3) % 3]!;
    choose(next);
    (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    // Phones: no positioned wrapper, so the menu spans the composer card (its positioned ancestor).
    <div ref={wrap} className="sm:relative">
      <button
        ref={trigger} type="button" data-testid="approval-mode" data-mode={eff}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={t(own ? "pillChat" : "changed", { mode: t(`modeLabel.${eff}`) })} data-chat={own ? "1" : undefined}
        title={t("triggerTitle")}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}
        className="chip"
      >
        <span className="cmp-mode-icon">
          {busy ? <Spinner className="size-3.5" label={t("saving")} /> : <ShieldGlyph mode={eff} className="size-4" />}
          {own && <span className="cmp-mode-dot" aria-hidden />}
        </span>
        <span className="max-w-[8.5rem] truncate max-[400px]:sr-only">{t(`pill.${eff}`)}</span>
        <Caret />
      </button>
      <MenuPopover fit open={open} onClose={close} anchor={wrap} label={t("approvals")} id={menuId} align={align} className="w-[21rem] max-w-[calc(100vw-1.5rem)] max-sm:inset-x-0 max-sm:w-auto max-sm:max-w-none">
        <div className="p-1">
          {/* One quiet line on top: the menu's name (and "This chat" when the chat has its own mode), and the one link that
              belongs to it. The full sentences ("Only this chat. Your default is Smart.") are the links' tooltips. */}
          <div className="flex min-h-7 items-center justify-between gap-3 px-1.5 pb-1.5 text-fs-12 text-faint-text" data-testid="mode-source">
            <span className="min-w-0 truncate font-medium">{t("approvals")}{own && <> · {t("thisChat")}</>}</span>
            {own ? (
              <button type="button" data-testid="mode-use-default" title={t("chatOnly", { mode: defaultLabel })} onClick={(e) => {
                  // The button unmounts: move focus to the radio of the mode that applies next, so keys keep working.
                  e.currentTarget.closest('[role="menu"]')?.querySelector<HTMLElement>(`[data-mode="${state.defaultMode}"]`)?.focus();
                  pick(null);
                }}
                className="link shrink-0 font-medium max-sm:min-h-9">{t("useDefault")}</button>
            ) : (
              <Link href="/app/settings#review" data-testid="mode-change-default" className="link shrink-0 font-medium max-sm:grid max-sm:min-h-9 max-sm:items-center">{t("menu.changeDefault")}</Link>
            )}
          </div>
          <div role="radiogroup" aria-label={t("modeGroup")} className="seg" style={{ ["--n" as string]: 3, ["--i" as string]: idx }} onKeyDown={onSeg}>
            <span className="seg-thumb" aria-hidden />
            {MODES.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={eff === m} data-mode={m} data-testid={`mode-${m}`}
                tabIndex={eff === m ? 0 : -1} onClick={() => choose(m)}
                className="seg-opt">
                <ShieldGlyph mode={m} className="size-[14px]" />{t(`pill.${m}`)}
              </button>
            ))}
          </div>
          {/* One short line per mode. Auto's links to what it may do by itself (Settings → Auto mode). The whole
              explanation waits behind the "i": nothing is gone, it just does not sit in the way. */}
          <div className="cmp-seg-desc flex items-start gap-1 pl-1.5 pt-2" aria-live="polite">
            <p key={eff} className="vx-fade min-w-0 flex-1 py-1 text-fs-13 leading-[1.45] text-muted" data-testid={eff === "auto" ? "mode-floors" : undefined}>
              {eff === "auto" ? t.rich("menu.auto", { a: (c) => <Link href="/app/settings#auto-mode" className="link">{c}</Link> }) : t(`menu.${eff}`)}
            </p>
            <button type="button" className="icon-btn icon-btn-sm shrink-0 text-faint-text" aria-expanded={more} aria-controls={`${menuId}-more`}
              aria-label={common("more")} title={t(`desc.${eff}`)} data-testid="mode-more" onClick={() => setMore((v) => !v)}>
              <Icon name="info" className="" />
            </button>
          </div>
          <div id={`${menuId}-more`} className="vx-collapse" data-open={more} inert={!more}>
            <div><p className="px-1.5 pb-1 text-fs-12 leading-[1.45] text-faint-text" data-testid="mode-desc">{t(`desc.${eff}`)}</p></div>
          </div>
          {extra}
        </div>
      </MenuPopover>
    </div>
  );
}
