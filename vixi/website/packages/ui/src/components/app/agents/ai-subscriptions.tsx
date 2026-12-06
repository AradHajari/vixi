"use client";
// Connections > AI subscriptions: one card per coding agent (Claude Code, Codex, OpenCode, Cursor, Antigravity), at the top of the page.
// The same cards and actions as Settings > Coding agents (controller.ts, key-form.tsx, usage.tsx), drawn as the page's own app cards:
// tile, name, one status line, one action. A connected agent is available to every chat; the switch turns it off account-wide.
import { useState, type ReactNode } from "react";
import Link from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { ErrorBox, Spinner, Toggle, cx } from "../../ui";
import { Icon } from "../icons";
import { BrandMark, needsPlate, useBrandMark } from "../brand-mark";
import { Section, Status } from "../pages-ui";
import { cardState, type CardState } from "./logic";
import { useAgentController, type AgentController } from "./controller";
import { KeyForm } from "./key-form";
import { AgentUsageBlock } from "./usage";
import { AGENT_ICON, AGENT_KEYS, AGENT_NAME, type AgentInfo, type AgentKey } from "./types";

/** The agents that run on the user's computer (Vixi's own agent is always on and is not a subscription). */
export const SUBSCRIPTION_AGENTS = AGENT_KEYS.filter((k): k is Exclude<AgentKey, "hermes"> => k !== "hermes");
const TONE: Record<CardState, "on" | "off" | "warn" | "idle"> = { working: "on", failed: "warn", unverified: "idle", checking: "idle", needs_login: "idle", missing: "off", off: "off" };
/** Connected ones first, then the ones that need a sign-in, then the ones not installed; the fixed order inside each. */
const RANK: Record<CardState | "computer", number> = { working: 0, unverified: 0, failed: 0, checking: 0, off: 1, needs_login: 2, missing: 3, computer: 4 };
export const isConnectedState = (s: CardState) => RANK[s] <= 1;

const norm = (x: string) => x.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, " ");
/** Search by name: every typed word must be in the name (the same rule as the page's other cards). */
export const matchesAgent = (id: AgentKey, terms: string[]) => terms.every((w) => norm(`${AGENT_NAME[id]} ${id}`).includes(w));

interface Entry { id: Exclude<AgentKey, "hermes">; agent: AgentInfo | null }

function useStatusLine() {
  const t = useT("app.connections.ai");
  const s = useT("app.settings.agents");
  return (a: AgentInfo | null, state: CardState, connecting: boolean): string => {
    if (!a) return t("needsComputer");
    if (connecting) return s("connecting");
    if (state === "checking") return s("state.checking");
    if (state === "missing") return t("notInstalled");
    if (state === "needs_login") return t("signInNeeded");
    if (state === "off") return t("off");
    if (state === "failed") return t("failed");
    const how = a.auth === "api_key" ? t("viaKey") : a.plan ? t("viaPlan", { plan: a.plan[0]!.toUpperCase() + a.plan.slice(1) }) : t("viaSubscription");
    return state === "working" ? t("connectedVia", { how }) : t("signedInUntested", { how });
  };
}

function AgentConn({ entry, ctl }: { entry: Entry; ctl: AgentController }) {
  const t = useT("app.connections.ai");
  const s = useT("app.settings.agents");
  const line = useStatusLine();
  const [keyOpen, setKeyOpen] = useState(false);
  const [more, setMore] = useState(false);
  const { id, agent } = entry;
  const name = AGENT_NAME[id];
  const mark = useBrandMark(id);
  const checking = ctl.checking.has(id), connecting = ctl.connecting.has(id);
  const state: CardState | null = agent ? cardState(agent, checking) : null;
  const err = ctl.errors[id] ?? (state === "failed" ? agent?.check.message ?? null : null);
  const canLogin = !!agent?.connect.includes("cli_login"), canKey = !!agent?.connect.includes("api_key");
  const busy = checking || connecting;
  const hasMore = !!state && (state === "working" || state === "unverified" || state === "failed");
  const needsLogin = state === "needs_login";
  let action: ReactNode = null;
  // No computer yet: the one "Pair a computer" button sits in the section head; a card keeps a small way in (icon first).
  if (!state) action = <Link href="/app/devices" className="icon-btn" aria-label={t("pairComputer")} title={t("pairComputer")} data-testid={`ai-pair-${id}`}><Icon name="laptop" /></Link>;
  else if (state === "missing") action = <button type="button" className="btn btn-secondary btn-sm" aria-expanded={more} data-testid={`ai-install-${id}`} onClick={() => setMore((v) => !v)}>{t("howInstall")}</button>;
  else if (state === "needs_login") action = canLogin
    ? <button type="button" className="btn btn-secondary btn-sm" disabled={connecting} data-testid={`ai-connect-${id}`} onClick={() => void ctl.connect(id)}>{connecting && <Spinner className="size-3" />}{t("connect")}</button>
    : null;
  else if (state === "unverified" || state === "failed") action = <button type="button" className="btn btn-secondary btn-sm" disabled={busy} data-testid={`ai-test-${id}`} onClick={() => void ctl.test(id)}>{s(state === "failed" ? "testAgain" : "test")}</button>;
  else if (state === "checking") action = <span className="grid size-7 place-items-center text-muted" role="status"><Spinner className="size-3.5" /><span className="sr-only">{s("state.checking")}</span></span>;
  else action = <Toggle label={s("allow", { agent: name })} checked={agent!.enabled} onChange={(on) => void ctl.toggle(id, on)} disabled={busy} id={`ai-toggle-${id}`} />;
  const showMore = !!state && (!!err || (needsLogin && (canKey || canLogin)) || keyOpen || more);
  return (
    <article aria-label={name} data-testid={`ai-${id}`} data-state={state ?? "computer"} data-open={more || keyOpen || undefined} className="card cn-app cn-agent">
      <span aria-hidden className={cx("tile cn-icon tile-lg", !state && "opacity-60")} data-plate={needsPlate(mark) ? "" : undefined}>{mark ? <BrandMark mark={mark} /> : mark === undefined ? null : <Icon name={AGENT_ICON[id]} className="" />}</span>
      <div className="cn-app-text">
        <div className="cn-app-name"><h3>{name}</h3></div>
        <span className="cn-app-desc" title={line(agent, state ?? "missing", connecting)} data-testid={`ai-status-${id}`}>
          <Status tone={state ? TONE[state] : "off"} className="max-w-full"><span className="truncate">{line(agent, state ?? "missing", connecting)}</span></Status>
        </span>
      </div>
      <div className="cn-app-end">
        {action}
        {hasMore && <button type="button" className="icon-btn" aria-label={s("usage.title")} aria-expanded={more} data-testid={`ai-usage-toggle-${id}`} onClick={() => setMore((v) => !v)}><Icon name="chevron-down" className={cx("size-3.5 transition-transform", more && "rotate-180")} /></button>}
      </div>
      {showMore && (
        <div className="cn-agent-more">
          {err && <p className="field-error" role="alert" data-testid={`ai-error-${id}`}>{err}</p>}
          {state === "needs_login" && canLogin && <p className="text-fs-12 text-muted" role={connecting ? "status" : undefined}>{s(connecting ? (id === "opencode" ? "connectingHintTerminal" : "connectingHint") : (id === "opencode" ? "connectHintTerminal" : "connectHint"), { agent: name })}</p>}
          {state === "missing" && more && <p className="text-fs-13 text-muted" data-testid={`ai-hint-${id}`}>{agent?.installHint ? s("missingHint", { hint: agent.installHint }) : s("missing")}</p>}
          <div className="cn-agent-actions">
            {state === "needs_login" && canKey && !keyOpen && <button type="button" className="btn btn-ghost btn-sm" data-testid={`ai-usekey-${id}`} onClick={() => setKeyOpen(true)}>{s("useKey")}</button>}
            {state === "failed" && canLogin && <button type="button" className="btn btn-ghost btn-sm" disabled={connecting} data-testid={`ai-reconnect-${id}`} onClick={() => void ctl.connect(id)}>{connecting && <Spinner className="size-3" />}{t("reconnect")}</button>}
            {agent?.keySet && !busy && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void ctl.clearKey(id)}>{s("key.remove")}</button>}
            {hasMore && canKey && !agent?.keySet && !keyOpen && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setKeyOpen(true)}>{s("useKey")}</button>}
          </div>
          {keyOpen && agent && <KeyForm agent={agent} api={ctl.api} onCancel={() => setKeyOpen(false)} onDone={async () => { setKeyOpen(false); await ctl.refresh(); }} />}
          {hasMore && more && <div className="border-t border-border pt-3"><AgentUsageBlock agent={id} usage={ctl.usageOf(id)} /></div>}
        </div>
      )}
    </article>
  );
}

/**
 * The top group of the Connections page. `query` is the page's search (by name); `show` is false when a category filter hides it.
 * With no paired computer every card says "Needs a computer" and offers "Pair a computer" instead of a dead button.
 */
export function AiSubscriptions({ terms, show = true }: { terms: string[]; show?: boolean }) {
  const t = useT("app.connections.ai");
  const s = useT("app.settings.agents");
  const ctl = useAgentController();
  if (!show) return null;
  const { list } = ctl;
  const noComputer = list.state === "ready" && list.data.length === 0;
  const entries: Entry[] = SUBSCRIPTION_AGENTS.map((id) => ({ id, agent: list.state === "ready" ? list.data.find((a) => a.id === id) ?? null : null }));
  const rank = (e: Entry) => (e.agent ? RANK[cardState(e.agent, ctl.checking.has(e.id))] : RANK.computer);
  const shown = entries.filter((e) => matchesAgent(e.id, terms)).sort((a, b) => rank(a) - rank(b));
  if (list.state === "ready" && !shown.length) return null;
  const connected = entries.filter((e) => e.agent && isConnectedState(cardState(e.agent, false))).length;
  return (
    <Section id="conn-ai" title={t("title")} description={t("lead")} testid="conn-ai"
      action={list.state !== "ready" ? undefined : noComputer
        ? <Link href="/app/devices" className="btn btn-secondary btn-sm" data-testid="ai-pair">{t("pairComputer")}</Link>
        : <span className="text-fs-13 text-muted" data-testid="ai-count">{t("connectedCount", { connected, total: entries.length })}</span>}>
      {list.state === "loading" && (
        <div className="cn-grid" aria-busy="true" aria-label={t("title")} data-testid="ai-loading">
          {[0, 1, 2].map((i) => <div key={i} className="card cn-app" aria-hidden><span className="ui-skeleton size-11 flex-none rounded-[12px]" /><span className="cn-app-text grid gap-2"><span className="ui-skeleton block h-3.5 w-28 max-w-full rounded-[6px]" /><span className="ui-skeleton block h-3 w-44 max-w-full rounded-[6px]" /></span></div>)}
        </div>
      )}
      {list.state === "error" && <div data-testid="ai-error"><ErrorBox onRetry={ctl.reload}>{s("loadError")}</ErrorBox></div>}
      {list.state === "ready" && <div className="cn-grid vx-stagger" data-testid="ai-list" data-no-computer={noComputer || undefined}>{shown.map((e) => <AgentConn key={e.id} entry={e} ctl={ctl} />)}</div>}
    </Section>
  );
}
