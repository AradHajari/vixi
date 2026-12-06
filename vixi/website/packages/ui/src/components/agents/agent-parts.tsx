"use client";
// Small pieces the Agents pages, the automations chip and the chat card share: the emoji avatar, the status pill, the
// daily-limit meter, the plan note and the next-wake words. Looks: agents.css on the system primitives.
import { useEffect, useState, type ReactNode } from "react";
import { HermesApiError, type UserAgentDto } from "@hermes/client";
import Link from "../../platform/router";
import { isSelfHosted } from "../../lib/edition";
import { errorMessage } from "../../lib/hermes";
import { useLocale, useT } from "../i18n/provider";
import { cx } from "../ui";
import { Icon } from "../app/icons";
import { relativeFromNow } from "../calendar/dates";
import { nextWake, runsShare } from "./model";
import "../app/pages.css";
import "./agents.css";

/** The agent's face: its emoji on the system tile. `sm` 32, default 44, `lg` 56. */
export function AgentAvatar({ emoji, size = "md", className }: { emoji: string; size?: "sm" | "md" | "lg"; className?: string }) {
  return <span aria-hidden className={cx("ag-avatar", className)} data-size={size}>{emoji}</span>;
}

/** Pause / play glyphs (the shared icon set has none), drawn on the same 24 grid and stroke. */
export function Glyph({ name, className }: { name: "pause" | "play"; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      {name === "pause" ? <path d="M9 6v12M15 6v12" /> : <path d="M8 5.5v13l10.5-6.5z" />}
    </svg>
  );
}

const PILL = { working: "badge-accent", needs_you: "badge-warn", idle: "", paused: "" } as const;
/** Working (the dot breathes), Needs you, Idle or Paused. The label cross-fades when the status changes. */
export function AgentStatusPill({ status, className }: { status: UserAgentDto["status"]; className?: string }) {
  const t = useT("app.agents");
  return (
    <span key={status} className={cx("badge vx-fade", PILL[status], className)} data-status={status} data-testid="agent-status">
      {status === "paused" ? <Glyph name="pause" className="ag-pill-glyph" /> : <span className={cx("dot", status === "working" && "auto-live")} aria-hidden />}
      {t(`status.${status}`)}
    </span>
  );
}

/** A clock that re-renders its reader every half minute, so "in 12 min" stays true while the page is open. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return now;
}

/** "in 2 hr", "Any minute", "Paused", "Tomorrow" (limit reached) or "Off". */
export function NextWakeText({ a, now }: { a: Pick<UserAgentDto, "state" | "status" | "capReached" | "nextWakeAt">; now: number }) {
  const t = useT("app.agents");
  const locale = useLocale();
  const n = nextWake(a, now);
  if (n.k !== "at") return <>{t(`next.${n.k}`)}</>;
  return <time dateTime={new Date(n.at).toISOString()} title={new Date(n.at).toLocaleString(locale)}>{relativeFromNow(n.at, now, locale)}</time>;
}

/** Today's runs against the daily limit: "7 of 24" and a thin meter that turns amber when the limit is used up. */
export function RunsToday({ a, label }: { a: Pick<UserAgentDto, "name" | "runsToday" | "dailyRuns" | "capReached">; label?: boolean }) {
  const t = useT("app.agents");
  return (
    <span className="ag-runs" data-capped={a.capReached || undefined}>
      <span className="tabular-nums">{t(label ? "runsOfLong" : "runsOf", { used: a.runsToday, limit: a.dailyRuns })}</span>
      <span className="meter" role="meter" aria-label={t("runsMeter", { name: a.name })} aria-valuemin={0} aria-valuemax={a.dailyRuns} aria-valuenow={Math.min(a.runsToday, a.dailyRuns)}
        data-tone={a.capReached ? "warn" : undefined} style={{ ["--v" as string]: runsShare(a) }}><span /></span>
    </span>
  );
}

/** The plan limit (403 upgrade_required): what the server said and where the plans are. Never a red error with a Retry that cannot work. */
export function AgentUpgrade({ message, onDismiss, className }: { message: string; onDismiss?: () => void; className?: string }) {
  const t = useT("app.agents");
  return (
    <div role="status" className={cx("banner vx-rise", className)} data-testid="agent-upgrade">
      <Icon name="lock" />
      <p className="banner-text">{message}</p>
      {!isSelfHosted() && <Link href="/app/billing#plans" className="btn btn-secondary btn-sm">{t("seePlans")}</Link>}
      {onDismiss && <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>{t("notNow")}</button>}
    </div>
  );
}
/** Splits a failed call: the plan limit's message (for AgentUpgrade), or the plain error text (for a toast). */
export function agentError(e: unknown): { upgrade: string | null; text: string } {
  const text = errorMessage(e);
  return { upgrade: e instanceof HermesApiError && e.code === "upgrade_required" ? text : null, text };
}

/** A calm note inside a page: an icon, one or two sentences, at most one action. `warn` tints it amber. */
export function AgentNote({ icon, tone, children, action, testid }: { icon: ReactNode; tone?: "warn"; children: ReactNode; action?: ReactNode; testid?: string }) {
  return (
    <div role="status" className="banner ag-note vx-rise" data-tone={tone} data-testid={testid}>
      {icon}
      <p className="banner-text">{children}</p>
      {action}
    </div>
  );
}

/** An agent's name with its emoji, as a small link to its page (the automations list and page show it on a routine). */
export function AgentChip({ agent, className }: { agent: Pick<UserAgentDto, "id" | "name" | "emoji">; className?: string }) {
  const t = useT("app.agents");
  return (
    <Link href={`/app/agents/${encodeURIComponent(agent.id)}`} className={cx("ag-chip", className)} title={t("chipTitle", { name: agent.name })} data-testid="agent-chip">
      <span aria-hidden>{agent.emoji}</span><span className="ag-chip-name">{agent.name}</span>
    </Link>
  );
}
