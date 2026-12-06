"use client";

import { useCallback, useEffect, useState } from "react";
import { cx } from "@/lib/cx";

export type StatusService = { id: string; name: string; host: string; url?: string; note?: string };
export type StatusStrings = {
  checking: string; ok: string; partial: string; refresh: string;
  stateChecking: string; reachable: string; unreachable: string; notChecked: string;
  lastChecked: string;
};

type State = "checking" | "up" | "down";

/**
 * Reachability from the visitor's browser. There's no status backend: each URL is fetched with mode "no-cors"
 * (an opaque response still proves the host answered) and an 8 s timeout. A network error or timeout means
 * "not reachable from your browser", which can also be the visitor's own network.
 */
async function probe(url: string): Promise<{ ok: boolean; ms: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  const start = performance.now();
  try {
    await fetch(url, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch {
    return { ok: false, ms: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export function StatusBoard({ services, s }: { services: StatusService[]; s: StatusStrings }) {
  const checkable = services.filter((x) => x.url);
  const [results, setResults] = useState<Record<string, { state: State; ms: number }>>({});
  const [time, setTime] = useState<string | null>(null);

  const run = useCallback(async () => {
    setResults(Object.fromEntries(checkable.map((x) => [x.id, { state: "checking" as State, ms: 0 }])));
    const out = await Promise.all(checkable.map(async (x) => [x.id, await probe(x.url!)] as const));
    setResults(Object.fromEntries(out.map(([id, r]) => [id, { state: (r.ok ? "up" : "down") as State, ms: r.ms }])));
    setTime(new Date().toLocaleTimeString());
    // checkable is derived from props that never change on this page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Kick off the first check after mount (the page is static, so nothing is known at build time).
    const id = setTimeout(run, 0);
    return () => clearTimeout(id);
  }, [run]);

  const states = checkable.map((x) => results[x.id]?.state ?? "checking");
  const summary: State = states.some((x) => x === "checking") ? "checking" : states.every((x) => x === "up") ? "up" : "down";

  return (
    <div>
      <div className={cx("flex items-center gap-4 rounded-[28px] px-6 py-6 sm:px-8", summary === "up" ? "bg-success-soft" : summary === "down" ? "bg-danger-soft" : "bg-mist")}>
        <span aria-hidden className={cx("size-3.5 shrink-0 rounded-full", summary === "up" ? "bg-success" : summary === "down" ? "bg-danger" : "animate-pulse bg-muted")} />
        <p className="min-w-0 flex-1 font-display text-[clamp(20px,2.2vw,26px)] font-semibold leading-tight tracking-[-0.02em] text-ink" aria-live="polite">
          {summary === "up" ? s.ok : summary === "down" ? s.partial : s.checking}
        </p>
        <button type="button" onClick={run} disabled={summary === "checking"} className="btn-pill btn-pill-sm shrink-0 bg-paper text-ink ring-1 ring-line disabled:opacity-60">
          {s.refresh}
        </button>
      </div>

      <ul className="mt-5 divide-y divide-line overflow-hidden rounded-[28px] bg-paper ring-1 ring-line">
        {services.map((x) => {
          const r = results[x.id];
          const state: State | "none" = x.url ? r?.state ?? "checking" : "none";
          return (
            <li key={x.id} className="flex items-center gap-4 px-6 py-5 sm:px-8">
              <div className="min-w-0 flex-1">
                <p className="text-[17px] font-semibold text-ink">{x.name}</p>
                <p className="mt-0.5 text-[13.5px] text-muted">{x.host}</p>
                {x.note && <p className="mt-1 text-[13.5px] leading-snug text-muted">{x.note}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-end">
                <span className={cx(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium",
                  state === "up" ? "bg-success-soft text-success-text" : state === "down" ? "bg-danger-soft text-danger-text" : "bg-mist text-muted",
                )}>
                  <span aria-hidden className={cx("size-1.5 rounded-full", state === "up" ? "bg-success" : state === "down" ? "bg-danger" : "bg-muted")} />
                  {state === "up" ? s.reachable : state === "down" ? s.unreachable : state === "none" ? s.notChecked : s.stateChecking}
                </span>
                {state === "up" && r && <span className="text-[12.5px] tabular-nums text-muted">{r.ms} ms</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 px-1 text-[14px] text-muted">{time ? s.lastChecked.replace("{time}", time) : " "}</p>
    </div>
  );
}
