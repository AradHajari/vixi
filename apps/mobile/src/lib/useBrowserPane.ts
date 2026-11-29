// The docked browser's state for a chat screen: what is shown, what the user hid or picked, and the handoff round trip.
// Auto opens with the first tab and closes a few seconds after the last one is gone; collapsing is the user's call.
import {
  AUTO_CLOSE_MS, dockOpen, mergeClosed, needsAttention, pickActive, shownTabs, visibleTabs, type BrowserView, type DockPref, type DockTab,
} from "@hermes/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { dockStarting } from "./browserPane";
import { hermes } from "./hermes";
import { useBrowserView } from "./useBrowserView";

const fail = (e: unknown) => Alert.alert("Browser", e instanceof Error ? e.message : String(e));

export function useBrowserPane(streaming: boolean, session: string | null, sendChat: (text: string) => void, starting = false) {
  const [pref, setPref] = useState<DockPref>("auto");
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [linger, setLinger] = useState(false);
  const seen = useRef(new Set<string>());
  const pendingDone = useRef(false);
  const hadTabs = useRef(false);
  const known = useRef<DockTab[]>([]);
  // Tabs already open on the instance when this chat was opened belong to another chat or device: hidden here unless
  // this chat's turn works in one (busy) or one is handed to the user.
  const foreign = useRef<{ session: string | null; ids: Set<string> | null }>({ session, ids: null });
  if (foreign.current.session !== session) foreign.current = { session, ids: null };

  // One tab on screen: a phone has no room for a side-by-side view.
  const select = (v: BrowserView) => {
    const tabs = visibleTabs(mergeClosed(known.current, v.tabs), dismissed).filter((t) => !foreign.current.ids?.has(t.id) || t.busy || !!t.handoff);
    return dockOpen(pref, tabs.length, starting) ? shownTabs(tabs, pickActive(tabs, picked), false).map((t) => t.id) : [];
  };
  const { view, frames } = useBrowserView(streaming, session, select);
  if (foreign.current.ids === null && !streaming && view.tabs.length > 0) foreign.current.ids = new Set(view.tabs.map((t) => t.id));
  const merged = mergeClosed(known.current, view.tabs);
  known.current = merged;
  const other = foreign.current.ids;
  const tabs = visibleTabs(merged, dismissed).filter((t) => !other?.has(t.id) || t.busy || !!t.handoff);
  const front = pickActive(tabs, picked);
  const open = dockOpen(pref, tabs.length, starting) || (pref !== "closed" && linger);

  useEffect(() => { setDismissed(new Set()); setPicked(null); setPref("auto"); setLinger(false); hadTabs.current = false; known.current = []; }, [session]);

  // The pane stays a few seconds after its last tab goes, then returns to auto.
  useEffect(() => {
    if (tabs.length > 0) { hadTabs.current = true; setLinger(false); return; }
    if (!hadTabs.current) return;
    hadTabs.current = false;
    setLinger(true);
    const t = setTimeout(() => { setLinger(false); setPref((p) => (p === "open" ? "auto" : p)); }, AUTO_CLOSE_MS);
    return () => clearTimeout(t);
  }, [tabs.length]);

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
    if (!streaming && pendingDone.current) { pendingDone.current = false; sendChat("Done with the page."); }
  }, [streaming, sendChat]);

  const openPane = useCallback(() => { setPref("open"); setPicked(null); }, []);
  const done = useCallback(async (t: DockTab) => {
    try { await hermes.releaseBrowserTab(t.id); } catch (e) { fail(e); return; }
    if (streaming) pendingDone.current = true; else sendChat("Done with the page.");
  }, [streaming, sendChat]);
  const dismiss = useCallback((t: DockTab) => {
    setDismissed((d) => new Set(d).add(t.id));
    // A tab Hermes is acting in is only hidden here, and one it already closed has nothing left to close; the rest are closed on the instance.
    if (!t.closed && !t.busy) hermes.closeBrowserTab(t.id).catch(fail);
  }, []);

  return {
    open, count: tabs.length, attention: tabs.some((t) => t.handoff), toggleVisible: tabs.length > 0 || open,
    toggle: () => setPref(open ? "closed" : "open"),
    openPane,
    dock: { view, frames, tabs, front, streaming, starting: dockStarting(starting, tabs.length), onPick: setPicked, onDismiss: dismiss, onCollapse: () => setPref("closed"), onDone: (t: DockTab) => void done(t) },
  };
}
