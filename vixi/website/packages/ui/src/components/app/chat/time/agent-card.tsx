"use client";
// Chat cards for the agents tool (agent_manage, docs/AGENTS.md §5): `{kind: "agent", id}` draws one agent (emoji, name,
// role, status, Open) and `{kind: "agents"}` a compact roster with Open Agents. Both read the live list (useAgents), so
// a card keeps showing the agent's status as it changes; the tool result's own brief is the fallback until it loads.
import type { ReactNode } from "react";
import type { AgentStatus, UserAgentDto } from "@hermes/client";
import Link from "../../../../platform/router";
import { useT } from "../../../i18n/provider";
import { Icon } from "../../icons";
import { AgentAvatar, AgentStatusPill } from "../../../agents/agent-parts";
import { useAgents } from "../../../agents/use-agents";

type Brief = Pick<UserAgentDto, "id" | "name" | "emoji" | "role" | "status">;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const STATUSES: readonly string[] = ["working", "needs_you", "idle", "paused"];

/** An agent as a tool result names it (a full DTO or a short brief), read leniently. */
function briefOf(v: unknown): Brief | null {
  const o = obj(v);
  if (!o || typeof o.id !== "string" || typeof o.name !== "string") return null;
  const status = typeof o.status === "string" && STATUSES.includes(o.status) ? (o.status as AgentStatus) : o.state === "paused" || o.paused === true ? "paused" : "idle";
  return { id: o.id, name: o.name, emoji: typeof o.emoji === "string" && o.emoji ? o.emoji : "🤖", role: typeof o.role === "string" ? o.role : "", status };
}

/** The card a finished call asks for with `card.kind` "agent" or "agents"; null for every other result. */
export function agentCardFor(callId: string, result: unknown): { key: string; node: ReactNode } | null {
  const r = obj(result);
  const card = obj(r?.card);
  if (card?.kind === "agent" && typeof card.id === "string") return { key: `agent:${card.id}`, node: <AgentCard id={card.id} brief={briefOf(r?.agent)} deleted={card.deleted === true} /> };
  if (card?.kind === "agents") return { key: `agents:${callId}`, node: <AgentsCard briefs={(Array.isArray(r?.agents) ? r.agents : []).map(briefOf).filter((x): x is Brief => !!x)} /> };
  return null;
}

function AgentCard({ id, brief, deleted }: { id: string; brief: Brief | null; deleted: boolean }) {
  const t = useT("app.agents");
  const { byId, loaded } = useAgents();
  const live = byId(id);
  const a: Brief | null = live ?? brief;
  if (!a) return null;
  const gone = deleted || (loaded && !live);
  return (
    <section className="card vc vx-rise" data-testid="time-agent-card" aria-label={a.name} data-undone={gone || undefined}>
      <div className="vc-head">
        <AgentAvatar emoji={a.emoji} />
        <div className="vc-head-text">
          <h3 className="vc-title">{a.name}</h3>
          <p className="vc-sub">{gone ? t("card.gone") : a.role || t("noRole")}</p>
        </div>
        {!gone && <AgentStatusPill status={a.status} className="ag-vc-status" />}
      </div>
      {!gone && live?.status === "needs_you" && live.needsYou?.question && <div className="vc-body"><p className="[overflow-wrap:anywhere]">{live.needsYou.question}</p></div>}
      {!gone && <div className="vc-foot"><Link href={`/app/agents/${encodeURIComponent(a.id)}`} className="btn btn-secondary">{t("card.open")}</Link></div>}
    </section>
  );
}

function AgentsCard({ briefs }: { briefs: Brief[] }) {
  const t = useT("app.agents");
  const { agents, loaded } = useAgents();
  const rows: Brief[] = loaded ? agents : briefs;
  if (!rows.length && !loaded) return null;
  return (
    <section className="card vc vx-rise" data-testid="time-agents-card" aria-label={t("title")}>
      <div className="vc-head">
        <span className="tile" aria-hidden><Icon name="agent" /></span>
        <div className="vc-head-text"><h3 className="vc-title">{t("title")}</h3></div>
        <span className="badge tabular-nums">{rows.length}</span>
      </div>
      <div className="vc-body">
        {rows.length ? (
          <ul className="vc-rows">
            {rows.slice(0, 6).map((a) => (
              <li key={a.id} className="contents">
                <Link href={`/app/agents/${encodeURIComponent(a.id)}`} className="vc-row ag-vc-row">
                  <AgentAvatar emoji={a.emoji} size="sm" />
                  <span className="vc-row-text">{a.name}{a.role && <span className="text-muted"> · {a.role}</span>}</span>
                  <AgentStatusPill status={a.status} className="ag-vc-status" />
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">{t("emptyTitle")}</p>}
      </div>
      <div className="vc-foot"><Link href="/app/agents" className="btn btn-secondary">{rows.length > 6 ? t("card.seeAll", { count: rows.length }) : t("card.openAgents")}</Link></div>
    </section>
  );
}
