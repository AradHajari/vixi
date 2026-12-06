"use client";
// The empty chat's starters (GET /v1/starters; docs/qa/2026-10-29/fixes/onboarding-starters.md Step 5). Paints the
// last reply from this browser at once, then the server's; if neither arrives within 600 ms, the catalog pick with
// no connections (only tiles that need no app, so it can never be wrong). A reply that says `refreshing` is fetched
// once more after 3.5 s for the personalised ones. Refetches on any connect/disconnect and on `reload()`.
import { pickStarters, type Interest, type Starter } from "@hermes/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../components/app/app-root";
import { useLocale } from "../components/i18n/provider";

const FALLBACK_MS = 600;
const REFRESH_MS = 3500;
const cacheKey = (userId: string, locale: string) => `vixi:starters:${userId}:${locale}`;

function readCache(key: string): Starter[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as unknown;
    return Array.isArray(v) && v.length && v.every((s) => s && typeof s === "object" && typeof (s as Starter).key === "string" && typeof (s as Starter).text === "string") ? (v as Starter[]) : null;
  } catch { return null; }
}
function writeCache(key: string, s: Starter[]) {
  try { localStorage.setItem(key, JSON.stringify(s)); } catch { /* storage blocked: no instant paint next time */ }
}
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

export function useStarters(o: { enabled: boolean; interests: Interest[] }): { starters: Starter[] | null; loading: boolean; reload: () => void } {
  const { client, user, connectionsVersion } = useApp();
  const locale = useLocale();
  const key = cacheKey(user.id, locale);
  const [starters, setStarters] = useState<Starter[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const interests = useRef(o.interests);
  interests.current = o.interests;

  useEffect(() => {
    if (!o.enabled) return;
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const cached = readCache(key);
    if (cached) setStarters(cached);
    let answered = !!cached;
    setLoading(true);
    timers.push(setTimeout(() => {
      if (!live || answered) return;
      setStarters(pickStarters({ connections: null, interests: interests.current, role: null, recent: [], seed: Math.floor(Date.now() / 86_400_000) }));
    }, FALLBACK_MS));
    const fetchOnce = (again: boolean) => client.starters({ locale, tz: timeZone() }).then((r) => {
      if (!live) return;
      answered = true;
      if (r.starters.length) { setStarters(r.starters); writeCache(key, r.starters); }
      setLoading(false);
      if (r.refreshing && again) timers.push(setTimeout(() => { if (live) void fetchOnce(false); }, REFRESH_MS));
    }, () => {
      // Offline or an older server: keep what is on screen (cache or the no-app fallback).
      if (!live) return;
      setLoading(false);
    });
    void fetchOnce(true);
    return () => { live = false; for (const t of timers) clearTimeout(t); };
  }, [o.enabled, client, key, locale, connectionsVersion, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { starters, loading, reload };
}
