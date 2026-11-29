// Home's starter tiles for a new account (GET /v1/starters; docs/qa/2026-10-29/fixes/onboarding-starters.md Step 8).
// Same endpoint and picker as the web. The app is English, so catalog starters use the server's English text.
import { afterConnect, pickStarters, type Starter, type StarterIcon } from "@hermes/protocol";
import { useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import type { GlyphName } from "@/components/Glyph";
import { tap } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { getState, refreshConnections, useStore } from "@/lib/store";

export const STARTER_GLYPH: Record<StarterIcon, GlyphName> = {
  search: "search", plane: "plane", compose: "pen", file: "file", brain: "brain", home: "home", globe: "globe", code: "code",
  inbox: "mail", calendar: "calendar", chat: "bubble", github: "branch", cards: "bookmark", quiz: "sparkle", chart: "list",
  grade: "pen", school: "bookmark",
};

const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

/** Starters while `enabled`; until the server answers, the no-app catalog pick (never wrong for a new account). */
export function useStarters(enabled: boolean, version = 0): Starter[] | null {
  const interests = useStore((s) => s.settings?.onboarding?.interests) ?? [];
  const [list, setList] = useState<Starter[] | null>(null);
  const key = interests.join();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setList((cur) => cur ?? pickStarters({ connections: null, interests, role: null, recent: [], seed: Math.floor(Date.now() / 86_400_000) }));
    const load = (again: boolean) => hermes.starters({ locale: "en", tz: timeZone() }).then((r) => {
      if (!live) return;
      if (r.starters.length) setList(r.starters);
      if (r.refreshing && again) setTimeout(() => { if (live) void load(false); }, 3500);
    }, () => undefined);
    void load(true);
    return () => { live = false; };
  }, [enabled, version, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return list;
}

/** The line under a starter tile: what it sends, or that it connects its app first. */
export function starterSubtitle(s: Starter, connecting: boolean): string {
  if (s.connect) return connecting ? "Connecting…" : `Connect ${s.connect.name}, then: ${s.text}`;
  return s.action === "prefill" ? `${s.text.trim()}…` : s.text;
}

/**
 * Runs a tapped starter (Home and New chat). `send` starts the chat; `draft` opens the composer with the text
 * (`attach`: with the attach sheet open, so "Summarize a file" never goes out without the file). A connect-first
 * starter signs in to its app in the system browser, then sends once that app is connected (afterConnect rule).
 */
export function useStarterRunner(o: { send: (text: string) => void; draft: (text: string, attach: boolean) => void; isEmpty: () => boolean }) {
  const router = useRouter();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const opts = useRef(o);
  opts.current = o;
  const run = async (s: Starter) => {
    tap();
    if (!s.connect) {
      if (s.action === "send") opts.current.send(s.text);
      else opts.current.draft(s.text, s.action === "attach");
      return;
    }
    const target = s.connect;
    const startedAt = Date.now();
    setConnecting(s.key);
    try {
      const r = await hermes.startConnection(target.id);
      if (r.kind !== "oauth") { router.push("/connections"); return; }
      await WebBrowser.openAuthSessionAsync(r.url, Linking.createURL("connections"));
      // The callback can land a moment after the browser closes: look a few times, then send once it is connected.
      for (let i = 0; i < 5; i++) {
        await refreshConnections();
        const conn = getState().connections?.find((c) => c.id === target.id);
        const d = afterConnect({ conn, startedAt, now: Date.now(), stillEmpty: opts.current.isEmpty(), sent: false });
        if (d === "send") { opts.current.send(s.text); break; }
        if (d === "drop") break;
        await new Promise((res) => setTimeout(res, 1500));
      }
      setVersion((v) => v + 1);
    } catch (e) {
      Alert.alert(`Couldn't connect ${target.name}`, e instanceof Error ? e.message : String(e));
    } finally { setConnecting(null); }
  };
  return { run, connecting, version };
}
