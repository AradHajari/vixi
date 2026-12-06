"use client";
// The dock: a resizable right column on desktop (≥1024 px), a draggable bottom sheet below that.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../i18n/provider";
import { ActivityPanel } from "./activity";
import { BrowserPanel } from "./browser";
import { LiveBrowserCtx, showsLiveDock, useDock, useWorkspace } from "./context";
import { FilesPanel } from "./files";
import { Glyph, cx } from "./glyphs";
import { KIND_TITLE, WIDTH_DEFAULT, WIDTH_MAX, WIDTH_MIN, clampWidth, isBrowserRunning } from "./model";
import { NotesPanel } from "./notes";
import { ToolPanel } from "./tool";
import type { PanelKind, PanelSpec } from "./types";
import { WebPanel } from "./web";
import { useBackClose } from "../../../lib/back-stack";

const KIND_ICON: Record<PanelKind, string> = { browser: "web", activity: "activity", files: "folder", notes: "notes", web: "globe", tool: "wrench" };
const ADD: PanelKind[] = ["browser", "activity", "files", "notes", "web"];

/** Per-kind texts: the panel's default title, its menu label and its menu hint. */
function useKindText() {
  const t = useT("app.workspace.kinds");
  const title: Record<PanelKind, string> = {
    browser: t("browser.title"), activity: t("activity.title"), files: t("files.title"), notes: t("notes.title"), web: t("web.title"), tool: t("tool.title"),
  };
  const label: Record<PanelKind, string> = { ...title, web: t("web.label") };
  const hint: Record<PanelKind, string> = {
    browser: t("browser.hint"), activity: t("activity.hint"), files: t("files.hint"), notes: t("notes.hint"), web: t("web.hint"), tool: "",
  };
  /** Panels keep their English default title in storage; show it in the current language. */
  const shown = (p: PanelSpec) => (p.kind !== "tool" && p.title === KIND_TITLE[p.kind] ? title[p.kind] : p.title);
  return { label, hint, shown };
}

function useMedia(q: string): boolean {
  const [m, setM] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** Keeps something mounted for `ms` after it closes so it can animate out. */
function usePresence(open: boolean, ms: number): { mounted: boolean; shown: boolean } {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      let r2 = 0;
      const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setShown(true)); });
      return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return { mounted, shown };
}

/** The dock itself (desktop: resizable right column; mobile: bottom sheet). */
export function Workspace() {
  const desktop = useMedia("(min-width: 1024px)");
  return desktop ? <DesktopDock /> : <SheetDock />;
}

/* ---------------- desktop ---------------- */

/** +1 in left-to-right layouts, -1 in right-to-left ones (the dock grows towards the chat). */
const dirSign = () => (document.documentElement.dir === "rtl" ? -1 : 1);
/** The chat (and the sidebar beside it) always keeps this much of the window. */
const CHAT_KEEPS = 680;
const roomFor = () => Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, (typeof window === "undefined" ? 1440 : window.innerWidth) - CHAT_KEEPS));

function DesktopDock() {
  const t = useT("app.workspace.dock");
  const w = useWorkspace();
  const { width, setWidth } = useDock();
  const [drag, setDrag] = useState(false);
  const [room, setRoom] = useState(roomFor);
  useEffect(() => {
    const on = () => setRoom(roomFor());
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const shown = clampWidth(width, room); // a narrow window shows it narrower without forgetting the chosen width
  const start = useRef<{ x: number; w: number } | null>(null);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, w: shown };
    setDrag(true);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setWidth(clampWidth(start.current.w + (start.current.x - e.clientX) * dirSign(), room));
  };
  const onUp = () => { start.current = null; setDrag(false); };
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const grow = dirSign() > 0 ? "ArrowLeft" : "ArrowRight"; // the dock sits at the end side: its edge faces the chat
    if (e.key === grow) { e.preventDefault(); setWidth(clampWidth(shown + step, room)); }
    else if (e.key === (grow === "ArrowLeft" ? "ArrowRight" : "ArrowLeft")) { e.preventDefault(); setWidth(clampWidth(shown - step, room)); }
    else if (e.key === "Home") { e.preventDefault(); setWidth(WIDTH_MIN); }
    else if (e.key === "End") { e.preventDefault(); setWidth(clampWidth(WIDTH_MAX, room)); }
  };
  useEffect(() => {
    if (!drag) return;
    document.documentElement.classList.add("ws-resizing");
    return () => document.documentElement.classList.remove("ws-resizing");
  }, [drag]);

  return (
    <aside aria-label={t("workspace")} aria-hidden={!w.open || undefined} inert={!w.open}
      className="ws-dock relative hidden shrink-0 self-stretch overflow-hidden lg:block" data-open={w.open || undefined} data-drag={drag || undefined}
      style={{ ["--ws-w" as string]: `${shown}px` }}>
      <div className="ws-dock-inner absolute inset-y-0 end-0 flex flex-col">
        <div role="separator" aria-orientation="vertical" aria-label={t("resize")} tabIndex={w.open ? 0 : -1}
          aria-valuemin={WIDTH_MIN} aria-valuemax={room} aria-valuenow={shown}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
          onDoubleClick={() => setWidth(WIDTH_DEFAULT)}
          className="ws-resize absolute inset-y-0 -start-1 z-10 w-2.5 cursor-col-resize" data-active={drag || undefined} />
        <DockBody onClose={() => w.setOpen(false)} />
      </div>
    </aside>
  );
}

/* ---------------- mobile sheet ---------------- */

function SheetDock() {
  const t = useT("app.workspace.dock");
  const w = useWorkspace();
  const { mounted, shown } = usePresence(w.open, 240);
  const sheet = useRef<HTMLDivElement>(null);
  const [dy, setDy] = useState(0);
  const drag = useRef<{ y: number; t: number; last: number; lt: number } | null>(null);

  useBackClose(w.open, () => w.setOpen(false));
  useEffect(() => {
    if (!w.open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); w.setOpen(false); } };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const r = requestAnimationFrame(() => sheet.current?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(r);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.({ preventScroll: true });
    };
  }, [w.open, w.setOpen]);
  useLayoutEffect(() => { if (w.open) setDy(0); }, [w.open]);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button,a,input,textarea,select")) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, t: performance.now(), last: e.clientY, lt: performance.now() };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const raw = e.clientY - d.y;
    d.last = e.clientY; d.lt = performance.now();
    setDy(raw >= 0 ? raw : -Math.sqrt(-raw) * 2); // a little rubber band upwards
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const dist = e.clientY - d.y;
    const v = dist / Math.max(1, performance.now() - d.t); // px/ms
    const h = sheet.current?.offsetHeight ?? 600;
    if (dist > Math.min(160, h * 0.28) || (v > 0.6 && dist > 24)) w.setOpen(false);
    else setDy(0);
  };

  if (!mounted || typeof document === "undefined") return null;
  const dragging = drag.current !== null;
  const dragProps = { onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp };
  return createPortal(
    <div className="ws-sheet-root fixed inset-0 z-50 lg:hidden" data-shown={shown || undefined}>
      <div className="ws-scrim absolute inset-0" onClick={() => w.setOpen(false)} aria-hidden
        style={dy > 0 ? { opacity: Math.max(0, 1 - dy / 500) } : undefined} />
      <div ref={sheet} role="dialog" aria-modal="true" aria-label={t("workspace")} tabIndex={-1}
        className="ws-sheet absolute inset-x-0 bottom-0 flex flex-col overflow-hidden focus:outline-none"
        data-drag={dragging || undefined}
        style={shown && dy !== 0 ? { transform: `translate3d(0, ${dy}px, 0)` } : undefined}>
        <div className="flex h-5 shrink-0 cursor-grab touch-none items-end justify-center active:cursor-grabbing" {...dragProps}>
          <span className="ws-grabber" aria-hidden />
        </div>
        <DockBody onClose={() => w.setOpen(false)} sheet dragProps={dragProps} />
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- shared body ---------------- */

type DragProps = Pick<React.HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
type Shown = { panels: PanelSpec[]; activeId: string | null };
const NOTHING: Shown = { panels: [], activeId: null };

/** What the dock shows. While it slides shut after its last panel closed, that panel stays up (no flash of the empty state). */
function useShownPanels(): Shown {
  const w = useWorkspace();
  const last = useRef<Shown>(NOTHING);
  const [, redraw] = useState(0);
  if (w.panels.length) last.current = { panels: w.panels, activeId: w.activeId };
  const empty = w.panels.length === 0;
  useEffect(() => {
    if (!empty) return;
    if (w.open) { last.current = NOTHING; return; }
    const t = setTimeout(() => { last.current = NOTHING; redraw((n) => n + 1); }, 260);
    return () => clearTimeout(t);
  }, [empty, w.open]);
  return empty && !w.open ? last.current : { panels: w.panels, activeId: w.activeId };
}

function DockBody({ onClose, sheet, dragProps }: { onClose: () => void; sheet?: boolean; dragProps?: DragProps }) {
  const t = useT("app.workspace.dock");
  const tc = useT("app.common");
  const { panels, activeId } = useShownPanels();
  const active = panels.find((p) => p.id === activeId) ?? panels[panels.length - 1];
  return (
    <>
      <div className={cx("flex shrink-0 items-center gap-1 ps-3 pe-2", sheet ? "h-12 touch-pan-x" : "h-[52px]")} {...dragProps}>
        {panels.length === 0
          ? <h2 className="min-w-0 flex-1 truncate ps-1 text-fs-14 font-medium text-muted">{t("workspace")}</h2>
          : <Tabs panels={panels} activeId={active?.id ?? null} />}
        <AddMenu />
        <button type="button" className="icon-btn" aria-label={t("closeWorkspace")} title={sheet ? tc("close") : t("closeWorkspaceTip", { shortcut: "⌘." })} onClick={onClose}>
          <Glyph name={sheet ? "x" : "panel-right"} size={18} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {panels.length === 0 ? <DockEmpty /> : panels.map((p) => (
          <div key={p.id} role="tabpanel" id={`ws-panel-${p.id}`} aria-labelledby={`ws-tab-${p.id}`} hidden={p.id !== active?.id}
            className={cx("ws-scroll-area @container absolute inset-0 overflow-y-auto overscroll-contain", p.id === active?.id && "ws-pane-in")}>
            <PanelBody panel={p} />
          </div>
        ))}
      </div>
    </>
  );
}

/** Live browser while Vixi has cloud tabs open (or is starting one mid-turn); otherwise the step-by-step replay. */
function BrowserSlot() {
  const live = useContext(LiveBrowserCtx);
  return showsLiveDock(live) ? live!.dock : <BrowserPanel />;
}

function PanelBody({ panel }: { panel: PanelSpec }) {
  switch (panel.kind) {
    case "browser": return <BrowserSlot />;
    case "activity": return <ActivityPanel />;
    case "files": return <FilesPanel />;
    case "notes": return <NotesPanel />;
    case "web": return <WebPanel panel={panel} />;
    case "tool": return <ToolPanel panel={panel} />;
  }
}

/** One quiet tab strip. The open tab carries its own pin and close; the others are just their name. */
function Tabs({ panels, activeId }: { panels: PanelSpec[]; activeId: string | null }) {
  const t = useT("app.workspace.dock");
  const tc = useT("app.common");
  const kt = useKindText();
  const w = useWorkspace();
  const live = isBrowserRunning(w.feed.messages);
  const liveCtx = useContext(LiveBrowserCtx);
  // Keep the active tab in view.
  useEffect(() => {
    const el = activeId ? document.getElementById(`ws-tabwrap-${activeId}`) : null;
    el?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
  }, [activeId]);
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = panels.findIndex((p) => p.id === activeId);
    const next = panels[(i + (e.key === "ArrowRight" ? 1 : -1) + panels.length) % panels.length];
    if (next) { e.preventDefault(); w.activate(next.id); document.getElementById(`ws-tab-${next.id}`)?.focus(); }
  };
  return (
    <div role="tablist" aria-label={t("panels")} onKeyDown={onKey} className="ws-tabs flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1.5">
      {panels.map((p) => {
        const on = p.id === activeId;
        const name = p.kind === "browser" && liveCtx?.title && showsLiveDock(liveCtx) ? liveCtx.title : kt.shown(p);
        return (
          <div key={p.id} id={`ws-tabwrap-${p.id}`} className="ws-tab" data-on={on || undefined}>
            <button type="button" role="tab" id={`ws-tab-${p.id}`} aria-selected={on} aria-controls={`ws-panel-${p.id}`} tabIndex={on ? 0 : -1}
              onClick={() => w.activate(p.id)} title={name} className="chip">
              <span className="relative inline-flex">
                <Glyph name={KIND_ICON[p.kind]} size={16} />
                {p.kind === "browser" && live && <span className="ws-live absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-accent ring-2 ring-bg" aria-hidden />}
              </span>
              <span className="truncate">{name}</span>
              {p.pinned && !on && <Glyph name="pin" size={12} fill="currentColor" className="rotate-45 opacity-60" />}
            </button>
            {on && (
              <span className="ws-tab-acts vx-fade">
                <button type="button" aria-pressed={p.pinned} aria-label={p.pinned ? t("unpin", { title: name }) : t("pin", { title: name })}
                  title={p.pinned ? t("pinnedTip") : t("pinTip")} onClick={() => w.setPinned(p.id, !p.pinned)} className="icon-btn icon-btn-sm">
                  <Glyph name="pin" size={14} fill={p.pinned ? "currentColor" : "none"} className={cx("transition-transform duration-200", p.pinned && "rotate-45")} />
                </button>
                <button type="button" aria-label={t("closeTab", { title: name })} title={tc("close")} onClick={() => w.close(p.id)} className="icon-btn icon-btn-sm">
                  <Glyph name="x" size={14} />
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function AddMenu() {
  const t = useT("app.workspace.dock");
  const tc = useT("app.common");
  const kt = useKindText();
  const w = useWorkspace();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useBackClose(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); (root.current?.querySelector("button") as HTMLButtonElement | null)?.focus(); } };
    document.addEventListener("pointerdown", onDoc);
    window.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => (root.current?.querySelector('[role="menuitem"]') as HTMLElement | null)?.focus());
    return () => { document.removeEventListener("pointerdown", onDoc); window.removeEventListener("keydown", onKey, true); };
  }, [open]);
  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemcheckbox"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={root} className="relative shrink-0">
      <button type="button" className="icon-btn" aria-label={t("addPanel")} aria-haspopup="menu" aria-expanded={open} title={t("addPanel")} onClick={() => setOpen((o) => !o)}>
        <Glyph name="plus" size={18} />
      </button>
      <div role="menu" aria-label={t("addPanel")} onKeyDown={onMenuKey} inert={!open} data-state={open ? "open" : "closed"} className="menu pop ws-add-menu">
        {ADD.map((kind) => {
          const exists = kind !== "web" && w.panels.some((p) => p.kind === kind);
          return (
            <button key={kind} type="button" role="menuitem" className="menu-item" onClick={() => { setOpen(false); w.show(kind); }}>
              <Glyph name={KIND_ICON[kind]} size={18} />
              <span className="min-w-0 flex-1">
                {kt.label[kind]}
                <span className="menu-hint truncate">{kt.hint[kind]}</span>
              </span>
              {exists && <span className="menu-kbd">{tc("open")}</span>}
            </button>
          );
        })}
        <div className="menu-sep" />
        <button type="button" role="menuitemcheckbox" aria-checked={w.follow} className="menu-item" onClick={() => w.setFollow(!w.follow)}>
          <Glyph name="follow" size={18} />
          <span className="min-w-0 flex-1">
            {t("follow.title")}
            <span className="menu-hint">{t("follow.hint")}</span>
          </span>
          {w.follow && <Glyph name="check" size={16} strokeWidth={2} className="menu-check vx-pop" />}
        </button>
      </div>
    </div>
  );
}

/** Opened by hand with nothing in it: one calm line and the few things that can go here. */
function DockEmpty() {
  const t = useT("app.workspace.dock");
  const kt = useKindText();
  const w = useWorkspace();
  return (
    <div className="flex h-full flex-col items-center overflow-y-auto px-4 pb-10 pt-[12vh]">
      <div className="vx-rise flex flex-col items-center text-center">
        <span className="tile tile-lg text-muted"><Glyph name="panel-right" size={22} /></span>
        <p className="mt-3 max-w-[280px] text-fs-14 leading-[1.5] text-muted">{t("empty.body")}</p>
      </div>
      <div className="vx-stagger mt-5 w-full max-w-[300px]">
        {ADD.map((kind) => (
          <button key={kind} type="button" className="menu-item" onClick={() => w.show(kind)}>
            <Glyph name={KIND_ICON[kind]} size={18} />
            <span className="min-w-0 flex-1">
              {kt.label[kind]}
              <span className="menu-hint truncate">{kt.hint[kind]}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
