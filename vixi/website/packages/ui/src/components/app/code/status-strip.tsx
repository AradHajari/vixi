"use client";
// One status strip per chat: project, branch / worktree, agent in use (and why), running state, dirty files, ahead/behind,
// cost and usage. Every long operation shows here with a Stop.
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { tokenLabel } from "./logic";
import { TokenMeter } from "./meters";
import type { ReactNode } from "react";
import type { AgentId, ChatWorkMode, RunState, TokenMeterData } from "./types";
import "./code.css";

export interface StatusStripProps {
  project: string; mode: ChatWorkMode; branch: string | null; agent: AgentId; agentWhy?: string | null; state: RunState;
  dirty: number; ahead: number; behind: number; cost?: string | null; tokens?: TokenMeterData | null; model?: string | null;
  onProject?: () => void; onBranch?: () => void; onAgent?: () => void; onGit?: () => void; onStop?: () => void; onClear?: () => void;
  meter?: ReactNode;
  /** "cloud": the project lives on the Vixi cloud computer. */
  host?: "cloud" | null;
}
export function StatusStrip(s: StatusStripProps) {
  const t = useT("app.code.strip");
  const tp = useT("app.code.projects");
  return (
    <div className="ss" role="status" aria-label={t("label")}>
      <button className="ss-i" onClick={s.onProject}><Icon name="folder" />{s.project}</button>
      {s.host === "cloud" && <span className="ss-i" data-testid="strip-host"><Icon name="cloud" />{t("hostCloud")}</span>}
      <button className="ss-i" onClick={s.onBranch} title={s.mode === "worktree" ? t("worktree") : s.mode === "scratch" ? t("scratch") : t("shared")}>
        <Icon name="code" />{s.mode === "scratch" ? t("scratch") : s.branch ?? t("noBranch")}{s.mode === "worktree" && <span className="badge">{t("worktree")}</span>}
      </button>
      <span className="ss-i ss-run" data-state={s.state}><i className="pp-dot" data-state={s.state} />{t(`state.${s.state}`)}</span>
      {s.dirty > 0 && <button className="ss-i ss-dirty" onClick={s.onGit}>{t("dirty", { count: s.dirty })}</button>}
      {(s.ahead > 0 || s.behind > 0) && <button className="ss-i" onClick={s.onGit} aria-label={t("aheadBehind", { ahead: s.ahead, behind: s.behind })}>{s.ahead > 0 && <>↑{s.ahead}</>}{s.behind > 0 && <>↓{s.behind}</>}</button>}
      <span className="ss-sp" />
      {s.meter}
      {s.cost && <span className="ss-i">{s.cost}</span>}
      {s.onClear && <button className="icon-btn icon-btn-sm" aria-label={tp("cancel")} onClick={s.onClear}><Icon name="x" className="size-3.5" /></button>}
      {s.tokens && <TokenMeter data={s.tokens} compact />}
      {s.state === "working" && s.onStop && <button className="btn btn-secondary btn-sm ss-stop" onClick={s.onStop}>{t("stop")}</button>}
    </div>
  );
}
export { tokenLabel };
