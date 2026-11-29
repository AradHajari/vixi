"use client";
// Per-project agent switches, small and self-contained so it can be dropped inline on project home:
//   <ProjectAgentSwitches policy={project.agentPolicy} onChange={(patch) => patchProject(project.id, { agentPolicy: patch })} projectId={project.id} />
// `patch` is a Partial<AgentPolicy> for PATCH /v1/projects/:id (FACTORY-API.md). An agent that is off is never used in this project.
import { useT } from "../../i18n/provider";
import { Toggle } from "../../ui";
import Link from "../../../platform/router";
import { Rows, Row, Status } from "../pages-ui";
import { AgentMeter } from "./usage";
import { cardState, isAllowed, togglePolicy, type Policy } from "./logic";
import { AGENT_ICON, AGENT_KEYS, AGENT_NAME, type AgentKey, type AgentsApi } from "./types";
import { useAgents, useAgentsApi, useAgentUsage } from "./use-agents";

export function ProjectAgentSwitches({ policy, onChange, projectId, api: apiOverride, disabled }: {
  policy: Policy; onChange: (patch: Partial<Policy>) => void | Promise<void>; projectId?: string; api?: AgentsApi; disabled?: boolean;
}) {
  const t = useT("app.settings.agents");
  const api = useAgentsApi(apiOverride);
  const [list] = useAgents(api);
  const [usage] = useAgentUsage(api, projectId);
  if (list.state === "loading") return <div className="skel-row group-row" aria-busy="true" aria-hidden><span className="skel" /><span className="skel-row-lines"><span className="skel" /><span className="skel" /></span></div>;
  if (list.state === "error") return <p className="field-error" role="alert">{t("loadError")}</p>;
  const shown = list.data.filter((a) => a.id === "hermes" || a.installed);
  const ids = AGENT_KEYS.filter((k) => shown.some((a) => a.id === k));
  return (
    <div data-testid="project-agent-switches">
      <Rows>
        {shown.map((a) => {
          const state = cardState(a, false);
          const accountOff = !a.enabled;
          const note = accountOff ? t("project.offInSettings") : state === "needs_login" ? t("project.notConnected") : null;
          return (
            <Row key={a.id} icon={AGENT_ICON[a.id]} title={AGENT_NAME[a.id]} testid={`project-agent-${a.id}`}
              detail={note ?? <Status tone={state === "working" ? "on" : "idle"}>{t(`state.${state}`)}</Status>}>
              <AgentMeter agent={a.id} usage={usage.state === "ready" ? usage.data.find((u) => u.agent === a.id) : undefined} className="max-[479px]:hidden" />
              <Toggle
                label={t("project.allow", { agent: AGENT_NAME[a.id] })} checked={accountOff ? false : isAllowed(policy, a.id as AgentKey)}
                disabled={disabled || accountOff || a.id === "hermes"} onChange={(on) => void onChange(togglePolicy(policy, a.id as AgentKey, on, ids))}
              />
            </Row>
          );
        })}
      </Rows>
      <p className="mt-2 text-fs-12 text-muted">{t("project.hint")} <Link href="/app/settings#agents" className="link">{t("project.manage")}</Link></p>
    </div>
  );
}
