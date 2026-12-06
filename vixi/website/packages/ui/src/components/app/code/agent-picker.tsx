"use client";
// Per-project agent + model picker: what each choice costs and which account pays; overridable per chat.
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { AGENT_LABEL } from "./logic";
import { AgentMark } from "./projects-panel";
import { Pop } from "./pop";
import type { AgentId, ModelChoice } from "./types";
import "./code.css";

export function AgentModelPicker({ choices, value, onChange, label, scope = "project", onConnect }: {
  choices: ModelChoice[]; value: string | null; onChange: (c: ModelChoice) => void; label?: string; scope?: "project" | "chat"; onConnect?: (agent: AgentId) => void;
}) {
  const t = useT("app.code.picker");
  const cur = choices.find((c) => c.id === value) ?? choices[0];
  const groups: Array<[string, ModelChoice[]]> = [];
  for (const c of choices) { const g = groups.find(([k]) => k === c.agent); if (g) g[1].push(c); else groups.push([c.agent, [c]]); }
  return (
    <Pop label={label ?? t("label")} className="mp" trigger={({ toggle, props }) => (
      <button className="chip" onClick={toggle} {...props} aria-label={t("trigger", { name: cur?.label ?? "" })}>
        {cur && <AgentMark agent={cur.agent} title={false} />}{cur?.label ?? t("choose")}<Icon name="chevron-down" className="chip-caret size-3.5" />
      </button>
    )}>
      {(close) => (
        <>
          <p className="menu-label">{scope === "project" ? t("projectDefault") : t("thisChat")}</p>
          {groups.map(([agent, items]) => (
            <div key={agent}>
              <div className="mp-grp">{AGENT_LABEL[agent as AgentId]}</div>
              {items.map((c) => (
                <button key={c.id} role="menuitemradio" aria-checked={c.id === cur?.id} aria-disabled={!c.available} className="mp-row" onClick={() => { if (c.available) { onChange(c); close(); } else onConnect?.(c.agent); }}>
                  <AgentMark agent={c.agent} title={false} />
                  <span><b>{c.label}</b><small>{c.available ? t("paidBy", { account: c.account }) : c.note ?? t("notConnected")}{c.cost ? ` · ${c.cost}` : ""}</small></span>
                  {c.id === cur?.id ? <Icon name="check" className="size-4" /> : !c.available ? <span className="badge">{t("connect")}</span> : <span />}
                </button>
              ))}
            </div>
          ))}
        </>
      )}
    </Pop>
  );
}
