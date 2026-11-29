"use client";
// Settings → "Coding agents and subscriptions": one screen, one card per agent (docs: qa-archive/software-factory/SETTINGS-AGENTS-API.md).
// detected → Connect (the tool's own login, Vixi never sees the token) or an API key → a live test turn → green → on/off.
import { useState } from "react";
import Link from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { ErrorBox, Spinner, Toggle, cx } from "../../ui";
import { Icon } from "../icons";
import { EmptyCard, Rows, Section, Status } from "../pages-ui";
import { AgentUsageBlock } from "./usage";
import { cardState, type CardState } from "./logic";
import { KeyForm } from "./key-form";
import { useAgentController } from "./controller";
import { AGENT_ICON, AGENT_NAME, type AgentInfo, type AgentsApi } from "./types";

const TONE: Record<CardState, "on" | "off" | "warn" | "idle"> = { working: "on", failed: "warn", unverified: "idle", checking: "idle", needs_login: "idle", missing: "off", off: "off" };

function AgentCard({ agent, api, usage, checking, connecting, error, onConnect, onTest, onToggle, onRefresh, onClearKey }: {
  agent: AgentInfo; api: AgentsApi; usage: import("./types").AgentUsage | undefined; checking: boolean; connecting: boolean; error: string | null;
  onConnect: () => void; onTest: () => void; onToggle: (on: boolean) => void; onRefresh: () => Promise<void>; onClearKey: () => void;
}) {
  const t = useT("app.settings.agents");
  const [keyOpen, setKeyOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const state = cardState(agent, checking);
  const name = AGENT_NAME[agent.id];
  const canKey = agent.connect.includes("api_key");
  const canLogin = agent.connect.includes("cli_login");
  const via = agent.id === "hermes" ? null : agent.auth === "api_key" ? t("via.apiKey") : agent.auth === "subscription" ? (agent.plan ? t("via.plan", { plan: agent.plan[0]!.toUpperCase() + agent.plan.slice(1) }) : t("via.subscription")) : null;
  const detail = [via, agent.version ? `v${agent.version}` : null, agent.computerName ? t("foundOn", { computer: agent.computerName }) : null].filter(Boolean).join(" · ");
  const failMsg = error ?? (state === "failed" ? agent.check.message : null);
  return (
    <div className="group-row agent-card" data-testid={`agent-card-${agent.id}`} data-state={state} style={{ display: "block", height: "auto" }}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="tile"><Icon name={AGENT_ICON[agent.id]} className="" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="group-title">{name}</span>
            <Status tone={TONE[state]} testid={`agent-status-${agent.id}`}>
              {state === "checking" ? <><Spinner className="mr-1" />{t("state.checking")}</> : t(`state.${state}`)}
            </Status>
          </div>
          {detail && <p className="group-detail" data-testid={`agent-detail-${agent.id}`}>{detail}</p>}
          {state === "missing" && <p className="group-detail">{agent.installHint ? t("missingHint", { hint: agent.installHint }) : t("missing")}</p>}
          {state === "working" && agent.check.ms !== null && <p className="group-detail">{t("testOk", { s: (agent.check.ms / 1000).toFixed(1) })}</p>}
        </div>
        {state !== "missing" && (
          <Toggle label={t("allow", { agent: name })} checked={agent.enabled} onChange={onToggle} disabled={checking || connecting} id={`agent-toggle-${agent.id}`} />
        )}
      </div>

      {failMsg && <p className="field-error mt-2" role="alert" data-testid={`agent-error-${agent.id}`}>{failMsg}</p>}

      {state !== "missing" && state !== "off" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {state === "needs_login" && canLogin && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onConnect} disabled={connecting} data-testid={`agent-connect-${agent.id}`}>{connecting && <Spinner />}{connecting ? t("connecting") : t("connect")}</button>
          )}
          {state === "needs_login" && canKey && !keyOpen && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setKeyOpen(true)} data-testid={`agent-usekey-${agent.id}`}>{t("useKey")}</button>
          )}
          {(state === "unverified" || state === "failed" || state === "working") && (
            <button type="button" className={cx("btn btn-sm", state === "unverified" || state === "failed" ? "btn-primary" : "btn-ghost")} onClick={onTest} data-testid={`agent-test-${agent.id}`}>{state === "working" ? t("testAgain") : t("test")}</button>
          )}
          {state === "checking" && <span className="text-fs-13 text-muted" role="status">{t("testing")}</span>}
          {agent.keySet && state !== "checking" && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClearKey}>{t("key.remove")}</button>
          )}
          {agent.id !== "hermes" && state !== "needs_login" && canKey && !agent.keySet && !keyOpen && state !== "checking" && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setKeyOpen(true)}>{t("useKey")}</button>
          )}
          {(state === "working" || state === "unverified" || state === "failed") && (
            <button type="button" className="btn btn-ghost btn-sm ms-auto" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={`agent-usage-toggle-${agent.id}`}>{t("usage.title")}<Icon name="chevron-down" className={cx("size-3.5 transition-transform", open && "rotate-180")} /></button>
          )}
        </div>
      )}
      {state === "needs_login" && canLogin && !connecting && <p className="mt-2 text-fs-12 text-muted">{t(agent.id === "opencode" ? "connectHintTerminal" : "connectHint", { agent: name })}</p>}
      {state === "needs_login" && connecting && <p className="mt-2 text-fs-12 text-muted" role="status">{t(agent.id === "opencode" ? "connectingHintTerminal" : "connectingHint", { agent: name })}</p>}
      {keyOpen && <KeyForm agent={agent} api={api} onCancel={() => setKeyOpen(false)} onDone={async () => { setKeyOpen(false); await onRefresh(); }} />}
      {open && <div className="mt-3 border-t border-border pt-3"><AgentUsageBlock agent={agent.id} usage={usage} /></div>}
    </div>
  );
}

export function AgentsSettings({ api: apiOverride }: { api?: AgentsApi }) {
  const t = useT("app.settings.agents");
  const tc = useT("app.connections.ai");
  const { api, list, reload, refresh, checking, connecting, errors, test, connect, toggle, clearKey, usageOf } = useAgentController(apiOverride);
  return (
    <Section id="agents" title={t("title")} description={t("lead")} testid="agents-section"
      action={<Link href="/app/connections#conn-ai" className="btn btn-ghost btn-sm" data-testid="agents-in-connections">{tc("inConnections")}</Link>}>
      {list.state === "loading" && (
        <Rows aria-busy="true" data-testid="agents-loading">
          {[0, 1, 2].map((i) => <div key={i} aria-hidden className="skel-row group-row"><span className="skel" /><span className="skel-row-lines"><span className="skel" /><span className="skel" /></span></div>)}
        </Rows>
      )}
      {list.state === "error" && <div data-testid="agents-error"><ErrorBox onRetry={reload}>{t("loadError")}</ErrorBox></div>}
      {list.state === "ready" && list.data.length === 0 && (
        <EmptyCard icon="monitor" title={t("empty.title")} testid="agents-empty" action={<Link href="/app/devices" className="btn btn-primary btn-sm">{t("empty.action")}</Link>}>{t("empty.body")}</EmptyCard>
      )}
      {list.state === "ready" && list.data.length > 0 && (
        <Rows data-testid="agents-list">
          {list.data.map((a) => (
            <AgentCard
              key={a.id} agent={a} api={api} usage={usageOf(a.id)} checking={checking.has(a.id)} connecting={connecting.has(a.id)} error={errors[a.id] ?? null}
              onConnect={() => void connect(a.id)} onTest={() => void test(a.id)} onToggle={(on) => void toggle(a.id, on)} onRefresh={async () => { await refresh(); }} onClearKey={() => void clearKey(a.id)}
            />
          ))}
        </Rows>
      )}
    </Section>
  );
}
