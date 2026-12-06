"use client";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/components/ui";

type Check = { id: "web" | "api" | "edge"; url: string; state: "checking" | "up" | "down"; ms?: number; detail?: string };

async function probe(url: string): Promise<{ ok: boolean; ms: number; down?: string[]; unreachable?: boolean }> {
  const t0 = performance.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    clearTimeout(timer);
    const ms = Math.round(performance.now() - t0);
    let body: Record<string, unknown> = {};
    try { body = await r.json(); } catch { /* not json */ }
    const sub = Object.entries(body).filter(([k, v]) => typeof v === "boolean" && k !== "ok" && k !== "mock" && !v).map(([k]) => k);
    return { ok: r.ok && body.ok !== false && sub.length === 0, ms, down: sub.length ? sub : undefined };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - t0), unreachable: true };
  }
}

export function StatusBoard({ apiUrl, edgeUrl: edgeFromEnv }: { apiUrl: string; edgeUrl: string }) {
  const t = useT("status.board");
  const locale = useLocale();
  // The rows render from the first paint (server HTML included) in "checking", so the results only change text in place
  // and the footer never jumps when they land (Lighthouse CLS 0.09–0.125 from the footer shifting, QA round 2b).
  const [checks, setChecks] = useState<Array<Check & { down?: string[]; unreachable?: boolean }>>(() => [
    { id: "web", url: "/config.json", state: "checking" },
    { id: "api", url: `${apiUrl}/healthz`, state: "checking" },
    { id: "edge", url: edgeFromEnv ? `${edgeFromEnv}/healthz` : "", state: "checking" },
  ]);
  const [at, setAt] = useState<Date | null>(null);

  const run = useCallback(async () => {
    let edgeUrl = edgeFromEnv;
    if (!edgeUrl) {
      try { edgeUrl = ((await (await fetch(`${apiUrl}/v1/config`)).json()) as { edgeUrl?: string }).edgeUrl ?? ""; } catch { /* api down */ }
    }
    const targets: Array<Pick<Check, "id" | "url">> = [
      { id: "web", url: "/config.json" },
      { id: "api", url: `${apiUrl}/healthz` },
      ...(edgeUrl ? [{ id: "edge" as const, url: `${edgeUrl}/healthz` }] : []),
    ];
    setChecks((prev) => targets.map((x) => ({ ...x, state: "checking", ms: prev.find((p) => p.id === x.id)?.ms })));
    const results = await Promise.all(targets.map((x) => probe(x.url)));
    setChecks(targets.map((x, i) => ({ ...x, state: results[i]!.ok ? "up" : "down", ms: results[i]!.ms, down: results[i]!.down, unreachable: results[i]!.unreachable })));
    setAt(new Date());
  }, [apiUrl, edgeFromEnv]);

  useEffect(() => {
    void run();
    const timer = setInterval(run, 30_000);
    return () => clearInterval(timer);
  }, [run]);

  const done = checks.length > 0 && checks.every((c) => c.state !== "checking");
  const allUp = done && checks.every((c) => c.state === "up");
  return (
    <div className="mt-12 space-y-5">
      <div
        className={cx(
          "flex items-center gap-4 rounded-[28px] p-6 transition-colors duration-300 ease-out sm:p-8",
          !done ? "bg-mist" : allUp ? "bg-success-soft" : "bg-danger-soft",
        )}
        aria-live="polite"
      >
        <span className="relative inline-flex size-4 shrink-0" aria-hidden>
          {done && allUp && <span className="absolute inset-0 animate-ping rounded-full bg-success opacity-40 motion-reduce:animate-none" />}
          <span className={cx("relative size-4 rounded-full", !done ? "bg-faint animate-pulse" : allUp ? "bg-success" : "bg-danger")} />
        </span>
        <p className="font-display text-[clamp(20px,2.2vw,26px)] font-semibold tracking-[-0.02em] text-ink" data-testid="status-summary">
          {!done ? t("checking") : allUp ? t("allUp") : t("someDown")}
        </p>
        <button type="button" className="btn-pill btn-pill-secondary btn-pill-sm ms-auto min-h-11 !bg-paper" onClick={() => void run()}>{t("refresh")}</button>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-[28px] bg-paper ring-1 ring-line">
        {checks.map((c) => (
          <li key={c.id} data-check={c.id} className="flex items-center justify-between gap-4 px-6 py-5 sm:px-8">
            <p className="min-w-0 text-[17px] font-semibold tracking-[-0.012em] text-ink">{t(`checks.${c.id}.name`)}</p>
            <div className="shrink-0 text-end">
              <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium", c.state === "up" ? "bg-success-soft text-success-text" : c.state === "down" ? "bg-danger-soft text-danger-text" : "bg-mist text-muted")}>
                <span aria-hidden className={cx("size-1.5 rounded-full", c.state === "up" ? "bg-success" : c.state === "down" ? "bg-danger" : "bg-faint")} />
                {c.state === "up" ? t("up") : c.state === "down" ? t("down") : t("checkingShort")}
              </span>
              <p className="mt-1.5 text-[12.5px] tabular-nums text-muted">{c.ms === undefined ? "\u00a0" : c.unreachable ? t("unreachable") : c.down ? t("partsDown", { parts: c.down.join(", ") }) : t("ms", { ms: c.ms })}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-1 text-[13px] text-muted">
        <p>{at ? t("lastChecked", { time: at.toLocaleTimeString(locale) }) : "\u00a0"}</p>
        {checks.length > 0 && (
          <details className="group">
            <summary className="cursor-pointer list-none py-2 -my-2 hover:text-ink [&::-webkit-details-marker]:hidden">{t("technical")}<span aria-hidden className="ms-1 inline-block transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90">›</span></summary>
            <dl className="mt-3 space-y-1.5">
              {checks.map((c) => (
                <div key={c.id} className="flex flex-wrap gap-x-3">
                  <dt className="text-ink">{t(`checks.${c.id}.service`)}</dt>
                  <dd className="break-all font-mono text-[12.5px]" dir="ltr">{c.url}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
    </div>
  );
}
