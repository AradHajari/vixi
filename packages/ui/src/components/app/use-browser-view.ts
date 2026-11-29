"use client";
import { useEffect, useRef, useState } from "react";
import { EMPTY_BROWSER_VIEW, mergeBrowserFrame, mergeBrowserView, type BrowserFrame, type BrowserView } from "@hermes/protocol";
import { runBrowserStream } from "../../lib/browser-stream";
import { useApp } from "./app-root";

/**
 * The agent's cloud browser for this chat page: one view (tabs, pointer) and the latest frame per watched tab.
 * The stream runs while the page is visible and either a turn is streaming or tabs exist; frames are only
 * requested for the tabs `select` picks (the ones on screen), so hidden tabs cost nothing.
 */
export function useBrowserView(streaming: boolean, session: string | null, select: (v: BrowserView) => string[], enabled = true) {
  const { client } = useApp();
  const [view, setView] = useState<BrowserView>(EMPTY_BROWSER_VIEW);
  const [frames, setFrames] = useState<Record<string, BrowserFrame>>({});
  const [visible, setVisible] = useState(true);
  const watch = select(view);
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const watchKey = watch.join(",");
  const open = enabled && visible && (streaming || view.tabs.length > 0);

  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === "visible");
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // A chat switch starts clean (QA-158, as on mobile): frames of a tab that is gone stay otherwise (the pane shows a closed tab's last picture), and a stream that stays connected sends a tab's
  // picture again only when its page changes, so keeping the old view would leave its tabs without a picture.
  useEffect(() => { setView(EMPTY_BROWSER_VIEW); setFrames({}); }, [session]);

  // Tabs may already exist on load (a handoff left open, or another device's run): one cheap read decides.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    client.browserView().then((v) => { if (live) setView((p) => mergeBrowserView(p, v)); }).catch(() => { /* no browser yet */ });
    return () => { live = false; };
  }, [client, enabled, session]);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    void runBrowserStream(client, {
      watch: () => watchRef.current, signal: ac.signal,
      onView: (v) => setView((p) => mergeBrowserView(p, v)),
      onFrame: (f) => setFrames((p) => ({ ...p, [f.tab]: mergeBrowserFrame(p[f.tab], f) })),
    });
    return () => ac.abort();
  }, [client, open, watchKey]);

  return { view, frames };
}
