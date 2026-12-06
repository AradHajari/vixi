"use client";
// Project home: agents on/off, default agent and model, memory, scripts, recent chats and git state in one page.
import { useState } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Spinner, Toggle } from "../../ui";
import { SignInNote } from "../agents/sign-in-note";
import type { SignInPhase } from "../agents/types";
import { AGENT_IDS, type AgentId, type ChatRow, type ModelChoice, type Project, type ProjectApproval } from "./types";
import { AGENT_LABEL, ageLabel, currentChoiceId } from "./logic";
import { AgentMark } from "./projects-panel";
import { AgentModelPicker } from "./agent-picker";
import { ProjectNotifyToggle } from "../notify-scope";
import "./code.css";

export interface ProjectHomeProps {
  project: Project; chats: ChatRow[]; memory: string | null; scripts: string[]; choices: ModelChoice[];
  detected: Partial<Record<AgentId, "ready" | "login" | "missing">>;
  git?: { branch: string; dirty: number; ahead: number; behind: number } | null;
  onPolicy: (p: Partial<Project["agentPolicy"]>) => void;
  onMemory: (text: string) => void; onRunScript: (s: string) => void; onOpenChat: (r: ChatRow) => void; onNewChat: () => void; onOpenGit?: () => void;
  onConnect?: (a: AgentId) => void;
  /** Where each Sign in is (starting, waiting for the person, failed) and the Terminal fallback; the row shows it under the agent. */
  signIn?: Partial<Record<AgentId, SignInPhase>>; onOpenTerminal?: (a: AgentId) => void;
  /** The computer the repo lives on (null name = unknown computer). */
  where?: { cloud: boolean; name: string | null };
  /** True while this computer is asked directly which coding agents it has: rows that are not ready say "Checking…". */
  detecting?: boolean;
  /** "Remove from Vixi": forgets the project in Vixi only (the caller confirms first); files on disk are never touched. */
  onRemove?: () => void;
  /** "Always allowed in this project": null while loading, an Error-free empty list when none; remove revokes at once. */
  approvals?: ProjectApproval[] | null; onRevokeApproval?: (a: ProjectApproval) => void;
  /** Adds a command rule by hand; resolves to an error message (the server refuses delete / send / spend classes) or null. */
  /** Just added from "Add a project": a one-line confirmation above the cards. */
  justAdded?: boolean;
  onAddApproval?: (agent: AgentId, command: string) => Promise<string | null>;
  /** "Add folder": opens the folder / repo picker that adds to THIS project; "Remove": drops one folder from the project (files on disk are never touched). */
  onAddFolder?: () => void; onRemoveRepo?: (repoId: string) => void;
}
export function ProjectHome(p: ProjectHomeProps) {
  const t = useT("app.code.home");
  const ta = useT("app.code.add");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.memory ?? "");
  const [adding, setAdding] = useState(false);
  const [ruleAgent, setRuleAgent] = useState<AgentId>("claude-code");
  const [ruleCmd, setRuleCmd] = useState("");
  const [ruleErr, setRuleErr] = useState<string | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [moreAgents, setMoreAgents] = useState(false);
  const addRule = async () => {
    if (!p.onAddApproval || !ruleCmd.trim() || ruleBusy) return;
    setRuleBusy(true); setRuleErr(null);
    const err = await p.onAddApproval(ruleAgent, ruleCmd.trim());
    setRuleBusy(false);
    if (err) setRuleErr(err); else { setRuleCmd(""); setAdding(false); }
  };
  const allowed = (a: AgentId) => p.project.agentPolicy.allow === null || p.project.agentPolicy.allow.includes(a);
  const setAllowed = (a: AgentId, on: boolean) => {
    const cur = p.project.agentPolicy.allow ?? AGENT_IDS.filter((x) => p.detected[x] === "ready" || x === "hermes");
    p.onPolicy({ allow: on ? [...new Set([...cur, a])] : cur.filter((x) => x !== a) });
  };
  // The line under the title names the folders only when that says more than the title does.
  const folders = p.project.repos.length === 1 && p.project.repos[0]!.name === p.project.name ? "" : p.project.repos.map((r) => r.name).join(", ");
  const stateOf = (a: AgentId) => (a === "hermes" ? "ready" : p.detected[a] ?? "missing");
  const shownAgents = AGENT_IDS.filter((a) => a !== "acp");
  // Agents this computer does not have wait behind one row ("Not installed 6"); one being connected stays in view.
  const folded = p.detecting ? [] : shownAgents.filter((a) => stateOf(a) === "missing" && !p.signIn?.[a]);
  const fold = folded.length > 1;
  const agentRow = (a: AgentId) => {
    const st = stateOf(a);
    const ph = p.signIn?.[a];
    const busy = ph?.kind === "starting" || ph?.kind === "waiting";
    return (
      <div key={a} className="ph-agent">
        <AgentMark agent={a} title={false} />
        <span><b>{AGENT_LABEL[a]}</b><small>{p.detecting && st !== "ready" ? t("detect.checking") : t(`detect.${st}`)}</small></span>
        {st === "ready" ? <Toggle checked={allowed(a)} onChange={(v) => setAllowed(a, v)} label={t("allow", { agent: AGENT_LABEL[a] })} /> : <button className="btn btn-secondary btn-sm" disabled={busy || !p.onConnect} onClick={() => p.onConnect?.(a)} data-testid={`ph-connect-${a}`}>{busy && <Spinner className="size-3" />}{t(st === "login" ? "signIn" : "connect")}</button>}
        {ph && st !== "ready" && <SignInNote agent={AGENT_LABEL[a]} phase={ph} onRetry={() => p.onConnect?.(a)} onTerminal={p.onOpenTerminal ? () => p.onOpenTerminal!(a) : undefined} />}
      </div>
    );
  };
  return (
    <div className="ph">
      <header className="ph-head">
        <Icon name="folder" className="size-6" /><h1>{p.project.name}</h1>
        <span className="ph-sub">{folders ? `${folders} · ` : ""}{(p.where?.cloud || p.project.computerId === "cloud") ? t("onCloud") : p.where?.name ? t("onNamed", { name: p.where.name }) : t("onComputer")}</span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-primary" onClick={p.onNewChat}>{t("newChat")}</button>
      </header>
      {p.justAdded && <p className="ph-added" role="status" data-testid="project-added">{ta("added", { name: p.project.name })}</p>}
      <div className="ph-grid">
        <section className="card ph-card" aria-label={t("agents")}>
          <h2>{t("agents")}</h2>
          <AgentModelPicker choices={p.choices} value={currentChoiceId(p.choices, p.project.agentPolicy.defaultAgent as AgentId, p.project.agentPolicy.defaultModel)} onChange={(c) => p.onPolicy({ defaultAgent: c.agent, defaultModel: c.id.split(":")[1] ?? null })} onConnect={p.onConnect} />
          {shownAgents.filter((a) => !fold || !folded.includes(a)).map(agentRow)}
          {fold && (
            <button type="button" className="ph-chat ph-fold" aria-expanded={moreAgents} onClick={() => setMoreAgents((v) => !v)} data-testid="ph-agents-more">
              <span className="ph-fold-marks">{folded.map((a) => <AgentMark key={a} agent={a} title={false} />)}<span>{t("detect.missing")}</span><span className="ph-quiet tabular-nums">{folded.length}</span></span>
              <Icon name="chevron-down" className="ph-fold-chev size-4" />
            </button>
          )}
          {fold && moreAgents && folded.map(agentRow)}
        </section>
        <ProjectNotifyToggle projectId={p.project.id} />
        {(p.onAddFolder || p.project.repos.length > 1) && (
          <section className="card ph-card" aria-label={t("folders.title")} data-testid="project-folders">
            <h2>{t("folders.title")}<span style={{ flex: 1 }} />{p.onAddFolder && <button className="btn btn-ghost btn-sm" onClick={p.onAddFolder} data-testid="project-add-folder">{t("folders.add")}</button>}</h2>
            <ul className="ph-rules">
              {p.project.repos.map((r) => (
                <li key={r.id} className="ph-rule" data-testid="project-folder">
                  <Icon name="folder" className="size-4" />
                  <span className="ph-rule-text"><code>{r.name}</code><small>{r.path}</small></span>
                  {p.onRemoveRepo && p.project.repos.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => p.onRemoveRepo!(r.id)} aria-label={t("folders.removeAria", { name: r.name })}>{t("folders.remove")}</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="card ph-card" aria-label={t("memory")}>
          <h2>{t("memory")}<span style={{ flex: 1 }} /><button className="btn btn-ghost btn-sm" onClick={() => { setDraft(p.memory ?? ""); setEditing((v) => !v); }}>{editing ? t("cancel") : t("edit")}</button></h2>
          {editing ? (
            <>
              <textarea className="textarea" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={t("memory")} />
              <button className="btn btn-primary btn-sm" style={{ justifySelf: "end" }} onClick={() => { p.onMemory(draft); setEditing(false); }}>{t("save")}</button>
            </>
          ) : p.memory ? <pre className="ph-memory">{p.memory}</pre> : <p className="ph-quiet">{t("memoryEmpty")}</p>}
        </section>
        {p.approvals !== undefined && (
          <section className="card ph-card" aria-label={t("approvals.title")}>
            <h2>{t("approvals.title")}</h2>
            {p.approvals === null ? <div className="ph-skel" role="status" aria-busy="true" aria-label={t("approvals.loading")} /> : p.approvals.length ? (
              <ul className="ph-rules">
                {p.approvals.map((a) => (
                  <li key={a.id} className="ph-rule">
                    <AgentMark agent={a.agent} title={false} />
                    <span className="ph-rule-text"><code>{a.kind === "command" ? a.pattern : t(`approvals.kind.${a.kind}`)}</code><small>{AGENT_LABEL[a.agent]}{a.pathScope ? ` · ${a.pathScope}` : ""}</small></span>
                    <button className="btn btn-ghost btn-sm" onClick={() => p.onRevokeApproval?.(a)} aria-label={t("approvals.removeAria", { rule: a.kind === "command" ? a.pattern : t(`approvals.kind.${a.kind}`) })}>{t("approvals.remove")}</button>
                  </li>
                ))}
              </ul>
            ) : <p className="ph-quiet">{t("approvals.empty")}</p>}
            {p.onAddApproval && p.approvals !== null && (adding ? (
              <form className="ph-rule-add" onSubmit={(e) => { e.preventDefault(); void addRule(); }} data-testid="approval-add-form">
                <div className="flex gap-2 max-[479px]:flex-col">
                  <select className="input" value={ruleAgent} onChange={(e) => setRuleAgent(e.target.value as AgentId)} aria-label={t("approvals.add.agent")}>
                    {AGENT_IDS.filter((x) => x !== "hermes").map((x) => <option key={x} value={x}>{AGENT_LABEL[x]}</option>)}
                  </select>
                  <input className="input min-w-0 flex-1" value={ruleCmd} maxLength={300} placeholder={t("approvals.add.placeholder")} aria-label={t("approvals.add.placeholder")} aria-invalid={ruleErr ? true : undefined} autoFocus
                    onChange={(e) => { setRuleCmd(e.target.value); setRuleErr(null); }} data-testid="approval-add-command" />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={ruleBusy || !ruleCmd.trim()} data-testid="approval-add-save">{t("approvals.add.save")}</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setAdding(false); setRuleErr(null); }}>{t("cancel")}</button>
                </div>
                {ruleErr && <p className="field-error" role="alert" data-testid="approval-add-error">{t("approvals.add.error")}</p>}
              </form>
            ) : <button className="btn btn-ghost btn-sm" style={{ justifySelf: "start" }} onClick={() => setAdding(true)} data-testid="approval-add-open">{t("approvals.add.open")}</button>)}
          </section>
        )}
        <section className="card ph-card" aria-label={t("git")}>
          <h2>{t("git")}</h2>
          {p.git ? (
            <button className="ph-chat" onClick={p.onOpenGit}><span><b>{p.git.branch}</b><br /><span className="ph-quiet">{t("dirty", { count: p.git.dirty })}{p.git.ahead ? ` · ↑${p.git.ahead}` : ""}{p.git.behind ? ` · ↓${p.git.behind}` : ""}</span></span><Icon name="chevron-right" className="size-4" /></button>
          ) : <p className="ph-quiet">{t("noGit")}</p>}
          <h2>{t("scripts")}</h2>
          {p.scripts.length ? <div className="ph-scripts">{p.scripts.map((s) => <button key={s} className="chip" onClick={() => p.onRunScript(s)}><Icon name="terminal" className="size-3.5" />{s}</button>)}</div> : <p className="ph-quiet">{t("noScripts")}</p>}
        </section>
        <section className="card ph-card" aria-label={t("recent")}>
          <h2>{t("recent")}</h2>
          {p.chats.length ? p.chats.slice(0, 5).map((r) => <button key={r.chat.sessionId} className="ph-chat" onClick={() => p.onOpenChat(r)}><span style={{ display: "inline-flex", gap: 8, alignItems: "center", minWidth: 0 }}><i className="pp-dot" data-state={r.state} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.chat.title}</span></span><span className="ph-quiet">{ageLabel(r.chat.lastActive)}</span></button>) : <p className="ph-quiet">{t("noChats")}</p>}
        </section>
      </div>
      {p.onRemove && <div className="ph-remove"><button className="btn btn-danger-outline btn-sm" onClick={p.onRemove} data-testid="project-remove">{t("remove.cta")}</button><span className="ph-quiet">{t("remove.hint")}</span></div>}
    </div>
  );
}
