"use client";
// "Run a coding agent here": the entry point from a project. Streams the agent's structured events from the
// computer and renders them as steps, diff links and approval cards; optional own worktree per run (create + clean up).
import { useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { Spinner } from "../../ui";
import { CodeApprovalCard, DelegationCard, ToolSteps } from "./cards";
import { emptyCoderView, reduceCoder, useFactory, type CoderView } from "./factory";
import { AGENT_IDS, type AgentId, type Project, type ProjectRepo } from "./types";
import { AGENT_LABEL, failText } from "./logic";

export function CoderRunPanel({ project, repo, onDone, onOpenDiff }: { project: Project; repo: ProjectRepo; onDone: () => void; onOpenDiff: (path: string, staged: boolean) => void }) {
  const t = useT("app.code");
  const tc = useT("app.common");
  const f = useFactory();
  const say = (e: unknown, key: string) => failText(e, t(key), { offline: t("errors.offline"), noComputer: t("factory.noComputer") });
  const allowed = AGENT_IDS.filter((a) => a !== "hermes" && a !== "acp" && (project.agentPolicy.allow === null || project.agentPolicy.allow.includes(a)));
  const [agent, setAgent] = useState<AgentId>(allowed.includes(project.agentPolicy.defaultAgent) ? project.agentPolicy.defaultAgent : allowed[0] ?? "claude-code");
  const [prompt, setPrompt] = useState("");
  const [worktree, setWorktree] = useState(false);
  const [view, setView] = useState<CoderView | null>(null);
  const [wt, setWt] = useState<{ path: string; chatId: string } | null>(null);
  // What failed, in words, and which step Try again repeats (with what is in the form now).
  const [err, setErr] = useState<{ text: string; again: "run" | "drop" } | null>(null);
  const ac = useRef<AbortController | null>(null);
  const running = view !== null && (view.state === "starting" || view.state === "working" || view.state === "waiting");

  const run = async () => {
    if (!prompt.trim() || running) return;
    setErr(null);
    let v = emptyCoderView(agent);
    setView(v);
    try {
      let cwd = repo.path;
      if (worktree) {
        const chatId = `run-${Date.now().toString(36)}`;
        const w = await f.fx.op<{ path: string; branch: string; base: string }>("projects.worktree.create", { repo: repo.path, chatId });
        cwd = w.path; setWt({ path: w.path, chatId });
      }
      ac.current = new AbortController();
      const res = await f.fx.coderRun({ agent: agent.replace(/-/g, "_"), prompt, cwd, model: project.agentPolicy.defaultModel, mode: "accept_edits" }, (e) => { v = reduceCoder(v, e); setView(v); }, ac.current.signal);
      if (typeof res.cost_usd === "number" && v.cost === null) setView((x) => x && { ...x, cost: res.cost_usd as number });
      onDone();
    } catch (e) {
      setErr({ text: say(e, "errors.agentStart"), again: "run" });
      setView((x) => x && { ...x, state: "failed" });
    }
  };
  const decide = (id: string, choice: "once" | "project" | "decline") => {
    setView((x) => x && { ...x, approvals: x.approvals.map((a) => (a.id === id ? { ...a, answered: choice } : a)) });
    void f.fx.coderApprove(view?.runId ?? "", id, choice === "decline" ? "decline" : choice === "project" ? "allow_session" : "allow_once");
  };
  const dropWorktree = async () => {
    if (!wt) return;
    setErr(null);
    try { await f.fx.op("projects.worktree.remove", { repo: repo.path, chatId: wt.chatId }); setWt(null); } catch (e) { setErr({ text: say(e, "errors.worktreeRemove"), again: "drop" }); }
  };

  return (
    <section className="wb-block" data-testid="coder-run" aria-label={t("factory.runAgent")}>
      <h3 className="wb-h">{t("factory.runAgent")}</h3>
      {!f.computer ? <p className="text-muted" role="status">{t("factory.noComputer")}</p> : (
        <div className="cr-form">
          <select className="input" aria-label={t("picker.label")} value={agent} onChange={(e) => setAgent(e.target.value as AgentId)} disabled={running}>
            {allowed.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
          </select>
          <input className="input cr-prompt" placeholder={t("factory.runPlaceholder")} value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void run(); }} disabled={running} data-testid="coder-prompt" />
          <label className="cr-wt"><input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} disabled={running} />{t("factory.worktree")}</label>
          <button className="btn btn-primary btn-sm" onClick={() => void run()} disabled={running || !prompt.trim()} data-testid="coder-go">{running && <Spinner className="size-3" />}{t("factory.run")}</button>
        </div>
      )}
      {err && (
        <p className="field-error cr-err" role="alert">
          <span>{err.text}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void (err.again === "run" ? run() : dropWorktree())} data-testid="coder-retry">{tc("retry")}</button>
        </p>
      )}
      {view && (
        <div className="cr-out" data-testid="coder-out" data-state={view.state}>
          <ToolSteps steps={view.steps} mode="default" />
          {view.diffs.map((d) => (
            <button key={d.id} className="chip cr-diff" onClick={() => onOpenDiff(relTo(d.path, [wt?.path ?? "", repo.path]), false)} data-testid="coder-diff"><span>{d.path}</span><span className="cd-plus">+{d.additions}</span><span className="cd-minus">-{d.deletions}</span></button>
          ))}
          {view.approvals.map((a) => (
            <CodeApprovalCard key={a.id} agent={view.agent} what={a.title} detail={a.detail} project={project.name} answered={a.answered} onDecide={(d) => decide(a.id, d.choice)} />
          ))}
          {(view.state === "done" || view.state === "failed") && (
            <DelegationCard d={{ id: view.runId ?? "run", agent: view.agent, task: prompt, why: project.name, worktree: wt?.path ?? null, branch: null, status: view.state === "done" ? "done" : "failed", cost: view.cost != null ? `$${view.cost.toFixed(2)}` : null, result: view.message || null, files: view.diffs.length }} />
          )}
          {wt && !running && <button className="btn btn-ghost btn-sm" onClick={() => void dropWorktree()} data-testid="wt-remove">{t("factory.removeWorktree")}</button>}
        </div>
      )}
    </section>
  );
}

/** The agent reports absolute paths; the git panel works with repo-relative ones. */
function relTo(path: string, roots: string[]): string {
  for (const r of roots) if (r && path.startsWith(r.replace(/\/$/, "") + "/")) return path.slice(r.replace(/\/$/, "").length + 1);
  return path;
}
