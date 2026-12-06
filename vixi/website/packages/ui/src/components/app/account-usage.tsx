"use client";
// The USAGE section of the account menu: how full each connected subscription's tightest limit is, and Vixi's own daily allowance.
// Opens instantly (skeleton rows, then data), refreshes when the menu opens (cached 60 s), hidden when nothing is connected.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "../../platform/router";
import { useT, useLocale } from "../i18n/provider";
import { Meter } from "./pages-ui";
import { Icon } from "./icons";
import { useApp } from "./app-root";
import { useAgentsApi } from "./agents/use-agents";
import { AGENT_ICON, AGENT_NAME, type AgentInfo, type AgentUsage } from "./agents/types";
import { resetWhen, usageRows, type PlanLike, type UsageRow } from "./account-usage-logic";

interface Snap { at: number; agents: AgentInfo[] | null; usage: AgentUsage[] | null; plan: PlanLike | null }
let cache: Snap | null = null;
const TTL = 60_000;

/** Rows for the menu. `open` triggers a refresh when the last one is older than 60 s; never throws, never blocks. */
export function useAccountUsage(open: boolean): { rows: UsageRow[]; loading: boolean } {
  const { client } = useApp();
  const api = useAgentsApi();
  const [snap, setSnap] = useState<Snap | null>(cache);
  const busy = useRef(false);
  useEffect(() => {
    if (!open || busy.current || (cache && Date.now() - cache.at < TTL)) return;
    busy.current = true;
    const ac = new AbortController();
    void Promise.allSettled([api.list(ac.signal), api.usage(undefined, ac.signal), client.planUsage()]).then(([l, u, p]) => {
      busy.current = false;
      if (ac.signal.aborted) return;
      cache = { at: Date.now(), agents: l.status === "fulfilled" ? l.value : null, usage: u.status === "fulfilled" ? u.value : null, plan: p.status === "fulfilled" ? p.value : null };
      setSnap(cache);
    });
    return () => { ac.abort(); busy.current = false; };
  }, [open, api, client]);
  return { rows: snap ? usageRows(snap.agents, snap.usage, snap.plan) : [], loading: !snap };
}

function useWindowName() {
  const t = useT("app.nav.account.usage");
  return (w: string | null) => (w === "5h" ? t("window5h") : w === "7d" ? t("window7d") : w === "30d" ? t("window30d") : w === "day" ? t("windowDay") : t("windowOther"));
}

function useResetText() {
  const t = useT("app.nav.account.usage");
  const locale = useLocale();
  return (iso: string | null): string | null => {
    const r = resetWhen(iso);
    if (!r) return null;
    if (r.kind === "in") {
      const u = (n: number, unit: string) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(n);
      return t("resetsIn", { when: [r.h ? u(r.h, "hour") : "", r.m || !r.h ? u(r.m, "minute") : ""].filter(Boolean).join(" ") });
    }
    return t("resetsAt", { when: new Intl.DateTimeFormat(locale, { weekday: "short", hour: "numeric" }).format(r.date) });
  };
}

/** Rows, a thin bar each. Rendered between the theme switch and the page links. */
export function AccountUsage({ open, onGo }: { open: boolean; onGo: (href: string) => void }) {
  const t = useT("app.nav.account.usage");
  const windowName = useWindowName();
  const resetText = useResetText();
  const { rows, loading } = useAccountUsage(open);
  if (!loading && rows.length === 0) return null;
  return (
    <div role="group" aria-label={t("title")} aria-busy={loading || undefined} data-testid="account-usage">
      <div className="menu-sep" />
      <p className="menu-label">{t("title")}</p>
      {loading ? (
        <div className="grid gap-1 px-2.5 pb-1" aria-hidden data-testid="account-usage-loading">
          {[0, 1].map((i) => <div key={i} className="grid h-[38px] content-center gap-1.5"><span className="skel h-3 w-2/3 rounded" /><span className="skel h-1 w-full rounded-full" /></div>)}
        </div>
      ) : rows.map((r) => {
        const name = AGENT_NAME[r.agent];
        const win = windowName(r.window);
        const reset = r.pct === null ? null : resetText(r.resetsAt);
        const label = r.pct === null ? `${name}: ${t("notReported")}` : `${name}: ${t("used", { pct: r.pct, window: win })}${reset ? `, ${reset}` : ""}`;
        return (
          <button key={r.agent} type="button" role="menuitem" className="menu-item account-usage-row" title={label} aria-label={label} data-testid={`account-usage-${r.agent}`} data-tone={r.tone} onClick={() => onGo(r.href)}>
            <Icon name={AGENT_ICON[r.agent]} />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="flex items-baseline justify-between gap-2 text-fs-14">
                <span className="min-w-0 truncate">{name}</span>
                {r.pct === null
                  ? <span className="shrink-0 text-fs-12 text-muted">{t("notReported")}</span>
                  : <span className="shrink-0 tabular-nums">{r.pct}%<span className="ms-1 text-fs-12 text-muted">{win}</span></span>}
              </span>
              {r.pct !== null && <Meter value={r.pct / 100} tone={r.tone} label={label} className="!h-1" />}
              {reset && <span className="truncate text-fs-12 leading-4 text-muted">{reset}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
