"use client";
// Workspace: the pinnable side panels next to the chat (browser view, activity, files, notes, web page, tool results).
// Exports are the contract used by the chat: useWorkspace, WorkspaceProvider, Workspace, WorkspaceToggle (+ types).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isBrowserTool, type ToolCall } from "@hermes/client";
import { useApp } from "../app-root";
import { useT } from "../../i18n/provider";
import { Glyph, cx } from "./glyphs";
import {
  DEFAULT_STATE, clampWidth, closePanel, dropForeignBrowser, findCall, isBrowserRunning, parsePersisted, pinToolPanel, prunePanels,
  serializePersisted, storageKey, upsertPanel, type Persisted,
} from "./model";
import type { PanelKind, PanelSpec, WorkspaceApi, WorkspaceFeed } from "./types";
import { Ctx, DockCtx, useWorkspace, type DockState } from "./context";
import "./workspace.css";

export type { PanelKind, PanelSpec, WorkspaceApi, WorkspaceFeed } from "./types";
// The dock itself (Workspace) is imported from "./dock" lazily by chat.tsx (sf3-bundle): not re-exported here.
export { useWorkspace } from "./context";

function readStored(key: string): Persisted {
  if (typeof window === "undefined") return { ...DEFAULT_STATE };
  try { return parsePersisted(window.localStorage.getItem(key)); } catch { return { ...DEFAULT_STATE }; }
}

const isDesktop = () => typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches === true;
/** The panel never opens by itself with nothing to show: a stored "open" comes back only on desktop (it must not cover the
 *  chat on a phone) and only with a pinned panel. A chat's own browser view comes back once that chat has loaded. */
const restoresOpen = (s: Persisted) => s.open && isDesktop() && s.panels.some((p) => p.pinned);

/** Wraps the chat page. Holds panels, the open state and the live feed. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useApp();
  const key = storageKey(user.id);
  const initial = useMemo(() => readStored(key), [key]);
  const [panels, setPanels] = useState<PanelSpec[]>(initial.panels);
  const [activeId, setActiveId] = useState<string | null>(initial.activeId);
  const [open, setOpenState] = useState(() => restoresOpen(initial));
  /** The stored state was open: the chat's own browser view reopens when that chat is the one that loads (QA-158). */
  const reopen = useRef(initial.open);
  const [width, setWidthState] = useState(initial.width);
  const [follow, setFollow] = useState(initial.follow);
  const [focusedCallId, setFocused] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [feed, setFeedState] = useState<WorkspaceFeed>({ sessionId: null, messages: [], streaming: false });

  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const sessionRef = useRef(feed.sessionId);
  sessionRef.current = feed.sessionId;

  // Another user signed in on this tab: load their workspace.
  const loadedKey = useRef(key);
  useEffect(() => {
    if (loadedKey.current === key) return;
    loadedKey.current = key;
    const s = readStored(key);
    setPanels(s.panels); setActiveId(s.activeId); setOpenState(restoresOpen(s)); reopen.current = s.open; setWidthState(s.width); setFollow(s.follow);
  }, [key]);

  // Persist (debounced; dragging the width writes once at the end).
  useEffect(() => {
    const t = setTimeout(() => {
      try { window.localStorage.setItem(key, serializePersisted({ panels, activeId, open, width, follow })); } catch { /* storage full or blocked */ }
    }, 250);
    return () => clearTimeout(t);
  }, [key, panels, activeId, open, width, follow]);

  const setFeed = useCallback((f: WorkspaceFeed) => {
    // Shallow compare, so a caller that rebuilds the array every render can't loop.
    const same = (a: WorkspaceFeed["messages"], b: WorkspaceFeed["messages"]) => a === b || (a.length === b.length && a.every((m, i) => m === b[i]));
    setFeedState((p) => (p.sessionId === f.sessionId && p.streaming === f.streaming && same(p.messages, f.messages) ? p : f));
  }, []);

  // Chat switch: unpinned panels close. (null → id is the first message of a new chat: keep everything.)
  const prevSession = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevSession.current;
    prevSession.current = feed.sessionId;
    if (prev === null && feed.sessionId) {
      // A restored browser view stays only on its own chat, and brings the panel back there.
      const kept = dropForeignBrowser(panelsRef.current, feed.sessionId);
      if (kept !== panelsRef.current) { panelsRef.current = kept; setPanels(kept); }
      if (reopen.current && isDesktop() && kept.some((p) => p.kind === "browser" && p.sessionId === feed.sessionId)) setOpenState(true);
      reopen.current = false;
    }
    if (prev === null || prev === feed.sessionId) return;
    setFocused(null);
    setPanels((ps) => {
      const r = prunePanels(ps, null);
      return r.panels.length === ps.length ? ps : r.panels;
    });
  }, [feed.sessionId]);
  // Nothing left to show (the last panel was closed, or a chat switch dropped them all): the panel closes.
  const hadPanels = useRef(panels.length > 0);
  useEffect(() => {
    if (hadPanels.current && panels.length === 0) setOpenState(false);
    hadPanels.current = panels.length > 0;
  }, [panels.length]);
  // Keep the active id valid whenever panels change.
  useEffect(() => {
    if (activeId && panels.some((p) => p.id === activeId)) return;
    const next = panels[panels.length - 1]?.id ?? null;
    if (next !== activeId) setActiveId(next);
  }, [panels, activeId]);

  // Follow Vixi: when a turn starts using a browser, the browser view comes forward (the dock opens by itself on
  // desktop only). Once per turn, so the user can switch to another panel while it keeps working.
  const seen = useRef(new Set<string>());
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    let fresh = false;
    for (const m of feed.messages) {
      if (m.status !== "streaming" || seen.current.has(m.id)) continue;
      if (!m.tools.some((c) => c.status === "running" && isBrowserTool(c.name))) continue;
      seen.current.add(m.id);
      fresh = true;
    }
    if (!fresh || !followRef.current) return;
    setPanels((ps) => upsertPanel(ps, "browser", {}, feed.sessionId).panels);
    setActiveId("browser");
    setFocused(null);
    if (isDesktop()) setOpenState(true);
  }, [feed.messages, feed.sessionId]);

  // Opened by hand in a chat with no id yet (a new chat): a browser view left over from another chat is not shown.
  const dropStale = useCallback(() => { if (!sessionRef.current) setPanels((ps) => dropForeignBrowser(ps, null)); }, []);
  const setOpen = useCallback((o: boolean) => { if (o) dropStale(); setOpenState(o); }, [dropStale]);
  const toggle = useCallback(() => { dropStale(); setOpenState((o) => !o); }, [dropStale]);
  const setWidth = useCallback((w: number) => setWidthState(clampWidth(w)), []);

  const commit = useCallback((r: { panels: PanelSpec[]; id: string }) => {
    panelsRef.current = r.panels;
    setPanels(r.panels);
    setActiveId(r.id);
    setOpenState(true);
  }, []);
  const show = useCallback<WorkspaceApi["show"]>((kind: PanelKind, opts) => {
    commit(upsertPanel(panelsRef.current, kind, opts ?? {}, sessionRef.current));
    if (opts?.focusCallId !== undefined) setFocused(opts.focusCallId);
  }, [commit]);

  const messagesRef = useRef(feed.messages);
  messagesRef.current = feed.messages;
  const focusCall = useCallback((callId: string) => {
    const c = findCall(messagesRef.current, callId);
    const kind: PanelKind = !c || isBrowserTool(c.name) ? "browser" : "activity";
    commit(upsertPanel(panelsRef.current, kind, {}, sessionRef.current));
    setFocused(c?.id ?? callId);
    setFocusTick((t) => t + 1);
  }, [commit]);

  const pinTool = useCallback((call: ToolCall) => commit(pinToolPanel(panelsRef.current, call, sessionRef.current)), [commit]);
  const setPinned = useCallback((id: string, pinned: boolean) => setPanels((ps) => ps.map((p) => (p.id === id ? { ...p, pinned } : p))), []);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const close = useCallback((id: string) => {
    const r = closePanel(panelsRef.current, activeRef.current, id);
    panelsRef.current = r.panels;
    setPanels(r.panels);
    setActiveId(r.activeId);
    if (!r.panels.length) setOpenState(false); // the last panel closed: so does the dock
  }, []);

  // ⌘. / Ctrl+. toggles the dock from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "." && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) { e.preventDefault(); toggle(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const api = useMemo<WorkspaceApi>(() => ({
    panels, activeId, open, setOpen, toggle, show, focusCall, focusedCallId, pinTool, setPinned, close, activate: setActiveId,
    follow, setFollow, feed, setFeed,
  }), [panels, activeId, open, setOpen, toggle, show, focusCall, focusedCallId, pinTool, setPinned, close, follow, feed, setFeed]);
  const updatePanel = useCallback((id: string, patch: Partial<PanelSpec>) => setPanels((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch, id: p.id } : p))), []);
  const dock = useMemo<DockState>(() => ({ width, setWidth, userId: user.id, updatePanel, focusTick }), [width, setWidth, user.id, updatePanel, focusTick]);
  return <Ctx.Provider value={api}><DockCtx.Provider value={dock}>{children}</DockCtx.Provider></Ctx.Provider>;
}

/** Header button that opens/closes the dock (shows a live dot while Vixi is using the browser). */
export function WorkspaceToggle({ className }: { className?: string }) {
  const t = useT("app.workspace.toggle");
  const w = useWorkspace();
  const live = isBrowserRunning(w.feed.messages);
  const [mac, setMac] = useState(true);
  useEffect(() => { setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)); }, []);
  const tip = t("tip", { shortcut: `${mac ? "⌘" : "Ctrl+"}.` });
  return (
    <button
      type="button" aria-pressed={w.open} aria-label={live ? t("labelLive") : t("label")} title={live ? t("labelLive") : t("label")} data-tip={tip}
      onClick={w.toggle}
      className={cx("icon-btn", className)}
    >
      <Glyph name="panel-right" size={18} />
      {live && <span aria-hidden className="vx-pop absolute end-1 top-1 grid size-2 rounded-full bg-accent ring-2 ring-bg"><span className="ws-live size-2 rounded-full bg-accent" /></span>}
    </button>
  );
}
