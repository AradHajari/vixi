"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserView } from "@hermes/protocol";
import { AUTO_CLOSE_MS, dockOpen, mergeClosed, needsAttention, pickActive, shownTabs, visibleTabs, type DockPref, type DockTab } from "../../lib/browser-dock";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { useApp } from "./app-root";
import { useBrowserView } from "./use-browser-view";

/** The live browser pane's state for this chat (docs/BROWSER-VIEW.md). */
export function useBrowserPane(streaming: boolean, session: string | null, sendChat: (text: string) => void, starting = false, gridAll = false) {
  const { client, toast } = useApp();
  const tb = useT("app.browser");
  const [pref, setPref] = useState<DockPref>("auto");
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [split, setSplit] = useState(false);
  const [linger, setLinger] = useState(false);
  const seen = useRef(new Set<string>());
  const pendingDone = useRef(false);
  const hadTabs = useRef(false);
  const known = useRef<DockTab[]>([]);

  const select = (v: BrowserView) => {
    const tabs = visibleTabs(mergeClosed(known.current, v.tabs), dismissed);
    // The Live pane's grid shows every tab as a tile: frames for all of them (devices-live §E3); otherwise the shown ones.
    if (gridAll) return tabs.filter((t) => !t.closed).map((t) => t.id);
    return dockOpen(pref, tabs.length, starting) ? shownTabs(tabs, pickActive(tabs, picked), split).map((t) => t.id) : [];
  };
  const { view, frames } = useBrowserView(streaming, session, select);
  const merged = mergeClosed(known.current, view.tabs);
  known.current = merged;
  const tabs = visibleTabs(merged, dismissed);
  const front = pickActive(tabs, picked);
  const shown = shownTabs(tabs, front, split);
  const open = dockOpen(pref, tabs.length, starting) || (pref !== "closed" && linger);

  useEffect(() => { setDismissed(new Set()); setPicked(null); setPref("auto"); known.current = []; }, [session]);

  // The pane stays a few seconds after its last tab goes, then returns to auto.
  useEffect(() => {
    if (tabs.length > 0) { hadTabs.current = true; setLinger(false); return; }
    if (!hadTabs.current) return;
    hadTabs.current = false;
    setLinger(true);
    const t = setTimeout(() => { setLinger(false); setPref((p) => (p === "open" ? "auto" : p)); }, AUTO_CLOSE_MS);
    return () => clearTimeout(t);
  }, [tabs.length]);

  // A Watch that opened the pane for a browser that never came (the turn ended first) returns it to auto, so the
  // panel shows the replay again and a later turn in the user's own browser never sits on an empty live pane.
  useEffect(() => {
    if (!streaming && tabs.length === 0 && !hadTabs.current) setPref((p) => (p === "open" ? "auto" : p));
  }, [streaming, tabs.length]);

  // Stable: the tool cards' Watch reads it through a context of its own (chat.tsx OpenLivePaneCtx).
  const openPane = useCallback(() => { setPref("open"); setPicked(null); }, []);

  // A tab handed to the user re-opens a collapsed pane once, and comes to the front.
  useEffect(() => {
    const fresh = needsAttention(tabs, seen.current);
    if (!fresh.length) return;
    for (const t of tabs) if (t.handoff) seen.current.add(`${t.id}:${t.handoff.at}`);
    setPref((p) => (p === "closed" ? "auto" : p));
    setPicked(null);
  }, [tabs]);

  // "Done" tells the agent in chat; a turn still streaming gets it as soon as it ends.
  useEffect(() => {
    if (!streaming && pendingDone.current) { pendingDone.current = false; sendChat(tb("doneMessage")); }
  }, [streaming, sendChat, tb]);

  const done = async (t: DockTab) => {
    try { await client.releaseBrowserTab(t.id); } catch (e) { toast(errorMessage(e), "error"); return; }
    if (streaming) pendingDone.current = true; else sendChat(tb("doneMessage"));
  };
  const dismiss = (t: DockTab) => {
    setDismissed((d) => new Set(d).add(t.id));
    // A tab Hermes is acting in is only hidden here, and one it already closed has nothing left to close; the rest are closed on the instance.
    if (!t.closed && !t.busy) client.closeBrowserTab(t.id).catch((e) => toast(errorMessage(e), "error"));
  };

  return {
    open, count: tabs.length, attention: tabs.some((t) => t.handoff), toggleVisible: tabs.length > 0 || open,
    toggle: () => setPref(open ? "closed" : "open"),
    openPane,
    dock: {
      view, frames, tabs, shown, front, streaming, starting: starting && tabs.length === 0, split, canSplit: tabs.length > 1,
      onPick: (id: string) => setPicked(id), onDismiss: dismiss, onSplit: () => setSplit((x) => !x), onCollapse: () => setPref("closed"), onDone: (t: DockTab) => void done(t),
    },
  };
}
