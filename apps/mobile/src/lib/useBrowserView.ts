// The agent's cloud browser for a chat screen (docs/BROWSER-VIEW.md): one view (tabs, pointer) and the latest frame per
// watched tab. The stream runs while the app is in the foreground and a turn is streaming or tabs exist; frames are only
// requested for the tabs `select` picks (the ones on screen), so hidden tabs cost nothing. expo/fetch streams the SSE.
import { runBrowserStream } from "@hermes/client";
import { EMPTY_BROWSER_VIEW, mergeBrowserFrame, mergeBrowserView, type BrowserFrame, type BrowserView } from "@hermes/protocol";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { hermes } from "./hermes";

export function useBrowserView(streaming: boolean, session: string | null, select: (v: BrowserView) => string[]) {
  const [view, setView] = useState<BrowserView>(EMPTY_BROWSER_VIEW);
  const [frames, setFrames] = useState<Record<string, BrowserFrame>>({});
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const watch = select(view);
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const watchKey = watch.join(",");
  const open = foreground && (streaming || view.tabs.length > 0);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    return () => sub.remove();
  }, []);

  // Tabs may already exist on open (a handoff left waiting, or another device's run): one cheap read decides.
  useEffect(() => {
    if (!foreground) return;
    let live = true;
    hermes.browserView().then((v) => { if (live) setView((p) => mergeBrowserView(p, v)); }).catch(() => { /* no browser yet */ });
    return () => { live = false; };
  }, [foreground, session]);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    void runBrowserStream(hermes, {
      watch: () => watchRef.current, signal: ac.signal,
      onView: (v) => setView((p) => mergeBrowserView(p, v)),
      onFrame: (f) => setFrames((p) => ({ ...p, [f.tab]: mergeBrowserFrame(p[f.tab], f) })),
    });
    return () => ac.abort();
  }, [open, watchKey]);

  // Frames stay after a tab is gone: the pane shows a closed tab's last picture until the user dismisses it.
  useEffect(() => { setFrames({}); setView(EMPTY_BROWSER_VIEW); }, [session]);

  return { view, frames };
}
