"use client";
// The browser tab asks for attention while it is in the background and a chat needs the user (an approval) or just
// finished: the title flashes and the favicon gets a dot. Looking at the tab again clears both (lib/attention.ts).
import { useEffect } from "react";
import { SESSION_ACTIVITY, type SessionActivity } from "@hermes/client";
import { AttentionTracker, attentionTitle, dottedFavicon, setFavicon } from "../../lib/attention";
import { useT } from "../i18n/provider";

const BEAT_MS = 1200;
const away = () => typeof document !== "undefined" && (document.visibilityState === "hidden" || !document.hasFocus());

export function useTabAttention(onEvent: (kind: string, fn: (body: unknown) => void) => () => void): void {
  const t = useT("app.attention");
  useEffect(() => {
    if (typeof document === "undefined") return;
    const tracker = new AttentionTracker();
    let timer: ReturnType<typeof setInterval> | null = null;
    let beat = 0, base = document.title, shown = "", dot: string | null = null, live = true;
    const text = (kind: "input" | "done") => (kind === "input" ? t("needsYou") : t("done"));
    const paint = () => {
      // The page may retitle itself meanwhile (another route): whatever is not our own flash text is the new base.
      if (document.title !== shown) base = document.title;
      shown = attentionTitle(base, tracker.state, beat++, text);
      document.title = shown;
    };
    const render = () => {
      const st = away() ? tracker.state : null;
      if (st && !timer) {
        base = document.title;
        beat = 0;
        paint();
        timer = setInterval(paint, BEAT_MS);
        void (dot ? Promise.resolve(dot) : dottedFavicon("/icon-192.png")).then((d) => { dot = d; if (live && timer && d) setFavicon(d); });
      } else if (!st && timer) {
        clearInterval(timer);
        timer = null;
        if (document.title === shown) document.title = base;
        shown = "";
        setFavicon(null);
      }
    };
    const back = () => { if (!away()) { tracker.clear(); render(); } };
    const off = onEvent(SESSION_ACTIVITY, (b) => { if (tracker.note(b as SessionActivity, away())) render(); });
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      live = false;
      off();
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
      tracker.clear();
      render();
    };
  }, [onEvent, t]);
}
