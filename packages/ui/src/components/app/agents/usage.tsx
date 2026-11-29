"use client";
// Usage numbers for the agents screen, and the compact meter for a project or chat header (exported: `AgentMeter`).
// Every number is what the provider or Vixi counted; a missing one reads "not reported", never a guess.
import { relativeTime } from "../../../lib/format";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { Meter } from "../pages-ui";
import { AGENT_NAME, type AgentKey, type AgentUsage, type UsagePeriod, type UsageWindow } from "./types";
import { formatCost, formatTokens, headlineWindow, notReported, windowTone } from "./logic";

const pct = (w: UsageWindow) => Math.round((w.utilization ?? 0) * 100);

function useWindowName() {
  const t = useT("app.settings.agents");
  return (w: string) => (w === "5h" ? t("usage.window5h") : w === "7d" ? t("usage.window7d") : t("usage.windowOther"));
}

function Period({ label, p }: { label: string; p: UsagePeriod | null }) {
  const t = useT("app.settings.agents");
  const v = !p || (p.tokens === null && p.costUsd === null) ? null : [p.tokens !== null ? t("usage.tokens", { n: formatTokens(p.tokens) }) : null, p.costUsd !== null ? formatCost(p.costUsd) : null].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0">
      <dt className="text-fs-12 text-muted">{label}</dt>
      <dd className="text-fs-14 tabular-nums">{v ?? <span className="text-muted">{t("usage.notReportedShort")}</span>}</dd>
    </div>
  );
}

/** Plan, limit windows with reset time, tokens and cost this session, week and month, and the per-project split. */
export function AgentUsageBlock({ agent, usage }: { agent: AgentKey; usage: AgentUsage | undefined }) {
  const t = useT("app.settings.agents");
  const windowName = useWindowName();
  const name = AGENT_NAME[agent];
  const none = notReported(usage);
  return (
    <div className="agent-usage" data-testid={`agent-usage-${agent}`} data-source={usage?.source ?? "none"}>
      {usage && usage.windows.length > 0 && (
        <ul className="grid gap-3">
          {usage.windows.map((w) => (
            <li key={w.window} data-testid={`agent-window-${agent}-${w.window}`}>
              <div className="flex items-baseline justify-between gap-3 text-fs-13">
                <span className="font-medium">{windowName(w.window)}</span>
                <span className="text-muted tabular-nums">
                  {w.utilization === null ? t("usage.notReportedShort") : t("usage.used", { pct: pct(w) })}
                  {w.resetsAt && <> · {t("usage.resets", { when: relativeTime(w.resetsAt) })}</>}
                </span>
              </div>
              {w.utilization !== null && <Meter className="mt-1.5" value={w.utilization} tone={windowTone(w)} label={`${windowName(w.window)}: ${t("usage.used", { pct: pct(w) })}`} />}
            </li>
          ))}
        </ul>
      )}
      {none && (
        <p className="text-fs-13 text-muted" data-testid={`agent-notreported-${agent}`}>
          {t("usage.notReported", { agent: name })}
          {usage?.source === "counted" && usage.month?.tokens != null && <> {t("usage.counted", { n: formatTokens(usage.month.tokens) })}</>}
        </p>
      )}
      {usage && !none && (
        <dl className="mt-3 grid grid-cols-3 gap-3 max-[479px]:grid-cols-1">
          <Period label={t("usage.session")} p={usage.session} />
          <Period label={t("usage.week")} p={usage.week} />
          <Period label={t("usage.month")} p={usage.month} />
        </dl>
      )}
      {usage && usage.byProject.length > 0 && (
        <div className="mt-3">
          <p className="text-fs-12 text-muted">{t("usage.byProject")}</p>
          <ul className="mt-1 grid gap-1">
            {usage.byProject.map((p) => (
              <li key={p.projectId} className="flex items-baseline justify-between gap-3 text-fs-13">
                <span className="min-w-0 truncate">{p.name}</span>
                <span className="shrink-0 text-muted tabular-nums">{[p.tokens !== null ? t("usage.tokens", { n: formatTokens(p.tokens) }) : null, p.costUsd !== null ? formatCost(p.costUsd) : null].filter(Boolean).join(" · ") || t("usage.notReportedShort")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {usage?.syncedAt && <p className="mt-2 text-fs-12 text-muted">{t("usage.synced", { when: relativeTime(usage.syncedAt) })}</p>}
    </div>
  );
}

/** A compact meter for a project or chat header: the agent's fullest limit window as a thin bar and a percent; the reset time is its tooltip. Renders nothing when the provider reports no number. */
export function AgentMeter({ agent, usage, className }: { agent: AgentKey; usage: AgentUsage | undefined; className?: string }) {
  const t = useT("app.settings.agents");
  const windowName = useWindowName();
  const w = headlineWindow(usage);
  if (!w) return null;
  const title = `${AGENT_NAME[agent]} · ${windowName(w.window)}: ${t("usage.used", { pct: pct(w) })}${w.resetsAt ? ` · ${t("usage.resets", { when: relativeTime(w.resetsAt) })}` : ""}`;
  return (
    <span className={cx("agent-meter inline-flex items-center gap-1.5 text-fs-12 text-muted tabular-nums", className)} title={title} data-testid={`agent-meter-${agent}`} data-tone={windowTone(w)}>
      <span className="font-medium text-text">{AGENT_NAME[agent]}</span>
      <Meter value={w.utilization ?? 0} tone={windowTone(w)} label={title} className="!w-10 !h-1" />
      <span>{pct(w)}%</span>
    </span>
  );
}
