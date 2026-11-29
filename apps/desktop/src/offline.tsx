/** "Can't reach Vixi": shown instead of the app when the first request fails; retries by itself (backing off 5 s to 60 s, and on focus or when the network comes back). Vixi droops while offline and hops once when the connection returns. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Vixi } from "@vixi/ui/components/brand/vixi";
import { useT } from "@vixi/ui/components/i18n/provider";

export type Probe = () => Promise<boolean>;

export function makeProbe(apiUrl: string, f: typeof fetch, timeoutMs = 8000): Probe {
  return async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try { const r = await f(`${apiUrl}/v1/config`, { signal: ctl.signal, cache: "no-store" }); return r.status < 500; }
    catch { return false; }
    finally { clearTimeout(t); }
  };
}

/** How long "Back online" (Vixi's hop) shows before the app takes over. */
export const BACK_MS = 900;

/** Re-probe delays while offline: 5 s doubling to 60 s (the network can be up while the API is down or returning 5xx). */
export function retryDelay(attempt: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, attempt));
}

type Phase = "checking" | "offline" | "back" | "online";

export function OfflineGate({ probe, children, action }: { probe: Probe; children: ReactNode; /** Under Retry: changing a chosen server that is down. */ action?: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("checking");
  const [busy, setBusy] = useState(false);
  const reached = useRef(false);
  useEffect(() => { if (phase === "online" || phase === "back") reached.current = true; }, [phase]);
  const t = useT("app.desktop.offline");
  // Once reached, it stays reached; coming back from the offline screen passes through "back" so the recovery is seen.
  const check = useCallback(async () => {
    setBusy(true);
    const ok = await probe();
    setPhase((p) => (p === "online" || p === "back" ? p : ok ? (p === "offline" ? "back" : "online") : "offline"));
    setBusy(false);
  }, [probe]);
  useEffect(() => {
    void check();
    // Once online the gate never comes back, so focus and visibility probe only until then (no request on every focus).
    const on = () => { if (!reached.current) void check(); };
    const vis = () => { if (document.visibilityState === "visible" && !reached.current) void check(); };
    window.addEventListener("online", on);
    window.addEventListener("focus", on);
    document.addEventListener("visibilitychange", vis);
    return () => { window.removeEventListener("online", on); window.removeEventListener("focus", on); document.removeEventListener("visibilitychange", vis); };
  }, [check]);
  // Retry by itself while offline, backing off; any probe (Retry, focus, online) moves to the next step.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (phase !== "offline" || busy) return;
    const id = setTimeout(() => { setAttempt((a) => a + 1); void check(); }, retryDelay(attempt));
    return () => clearTimeout(id);
  }, [phase, busy, attempt, check]);
  useEffect(() => {
    if (phase !== "back") return;
    const id = setTimeout(() => setPhase("online"), BACK_MS);
    return () => clearTimeout(id);
  }, [phase]);
  if (phase === "online") return <>{children}</>;
  if (phase === "checking") return null;
  const back = phase === "back";
  return (
    <main className="gate vx-fade" data-phase={phase} data-testid="offline">
      <Vixi state={back ? "done" : "error"} size={120} priority />
      <h1 className="gate-title" role="status">{back ? t("back") : t("title")}</h1>
      <p className="gate-lead" aria-hidden={back || undefined}>{t("body")}</p>
      <button type="button" className="btn btn-primary gate-action" disabled={busy || back} onClick={() => void check()}>{busy ? t("trying") : t("retry")}</button>
      {!back && action}
    </main>
  );
}
