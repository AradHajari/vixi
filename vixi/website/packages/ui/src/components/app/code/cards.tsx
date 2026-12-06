"use client";
// Cards and chips in the coding thread: delegation card, approval card (Allow once / for project / Decline with feedback),
// large-paste chip, tool-call visibility modes.
import { useState } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Spinner, cx } from "../../ui";
import { AGENT_LABEL, pasteKind, sizeLabel, stepVisible } from "./logic";
import { AgentMark } from "./projects-panel";
import type { Delegation, ToolVisibility } from "./types";
import "./code.css";

export function DelegationCard({ d, onOpen, onStop, onRetry, onMerge }: { d: Delegation; onOpen?: () => void; onStop?: () => void; onRetry?: () => void; onMerge?: () => void }) {
  const t = useT("app.code.delegation");
  const running = d.status === "running" || d.status === "queued";
  return (
    <article className="card dg vx-rise" aria-label={t("label", { agent: AGENT_LABEL[d.agent] })} data-status={d.status}>
      <div className="dg-h">
        <AgentMark agent={d.agent} title={false} /><b>{AGENT_LABEL[d.agent]}</b>
        <span className={cx("badge", d.status === "done" || d.status === "merged" ? "badge-success" : d.status === "failed" ? "badge-danger" : d.status === "waiting" ? "badge-warn" : "badge-accent")}>
          {running && <Spinner className="size-3" />}{t(`status.${d.status}`)}
        </span>
      </div>
      <p className="dg-task">{d.task}</p>
      <p className="dg-why">{t("why")}: {d.why}</p>
      <div className="dg-meta">
        {d.branch && <span className="chip"><Icon name="code" className="size-3.5" />{d.branch}</span>}
        {d.worktree && <span className="chip"><Icon name="folder" className="size-3.5" />{d.worktree}</span>}
        {d.cost && <span className="chip">{d.cost}</span>}
        {d.files ? <span className="chip">{t("files", { count: d.files })}</span> : null}
      </div>
      {d.result && <p className={cx("dg-task", d.status === "failed" && "cd-minus")}>{d.result}</p>}
      <div className="dg-a">
        {running && onStop && <button className="btn btn-secondary btn-sm" onClick={onStop}>{t("stop")}</button>}
        {d.status === "failed" && onRetry && <button className="btn btn-secondary btn-sm" onClick={onRetry}>{t("retry")}</button>}
        {d.status === "done" && onMerge && <button className="btn btn-primary btn-sm" onClick={onMerge}>{t("merge")}</button>}
        {onOpen && <button className="btn btn-ghost btn-sm" onClick={onOpen}>{t("open")}</button>}
      </div>
    </article>
  );
}

export type ApprovalDecision = { choice: "once" | "project" | "decline"; feedback?: string };
export function CodeApprovalCard({ agent, what, detail, project, onDecide, answered }: {
  agent: Delegation["agent"]; what: string; detail?: string; project: string; onDecide: (d: ApprovalDecision) => void; answered?: ApprovalDecision["choice"] | null;
}) {
  const t = useT("app.code.approval");
  const [declining, setDeclining] = useState(false);
  const [fb, setFb] = useState("");
  return (
    <article className="card dg vx-rise" aria-label={t("label")} data-answered={answered ?? undefined}>
      <div className="dg-h"><AgentMark agent={agent} title={false} /><b>{what}</b></div>
      {detail && <pre className="ph-memory" style={{ maxHeight: 96 }}>{detail}</pre>}
      {answered ? <p className="dg-why" aria-live="polite">{t(`answered.${answered}`)}</p> : declining ? (
        <form className="dg-fb" onSubmit={(e) => { e.preventDefault(); onDecide({ choice: "decline", feedback: fb.trim() || undefined }); }}>
          <textarea className="textarea" rows={2} autoFocus value={fb} onChange={(e) => setFb(e.target.value)} placeholder={t("feedbackPlaceholder")} aria-label={t("feedback")} />
          <div className="dg-a"><button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeclining(false)}>{t("back")}</button><button className="btn btn-secondary btn-sm" type="submit">{t("decline")}</button></div>
        </form>
      ) : (
        <div className="dg-a">
          <button className="btn btn-ghost btn-sm" onClick={() => setDeclining(true)}>{t("declineWith")}</button>
          <button className="btn btn-secondary btn-sm" onClick={() => onDecide({ choice: "project" })}>{t("forProject", { project })}</button>
          <button className="btn btn-primary btn-sm" onClick={() => onDecide({ choice: "once" })}>{t("once")}</button>
        </div>
      )}
    </article>
  );
}

/** A large paste turned into an attachment chip: name, kind and size, removable; the agent reads it in chunks. */
export function PasteChip({ text, name, onRemove, onOpen }: { text: string; name?: string; onRemove: () => void; onOpen?: () => void }) {
  const t = useT("app.code.paste");
  const kind = pasteKind(text);
  const lines = text.split("\n").length;
  return (
    <span className="pc" role="group" aria-label={t("label")}>
      <Icon name="file-text" className="size-4" />
      <button className="pc-n" onClick={onOpen} style={{ background: "none" }}>{name ?? t(`kind.${kind}`)}</button>
      <span className="pc-m">{sizeLabel(new Blob([text]).size)} · {t("lines", { count: lines })}</span>
      <span className="pc-prev" aria-hidden>{text.trimStart().slice(0, 60).replace(/\s+/g, " ")}</span>
      <button className="icon-btn icon-btn-sm" aria-label={t("remove")} onClick={onRemove}><Icon name="x" className="size-3.5" /></button>
    </span>
  );
}

export interface ToolStep { id: string; label: string; detail?: string; status: "ok" | "failed" | "running" | "waiting"; kind: "tool" | "edit" | "message" }
export const VISIBILITY_MODES: ToolVisibility[] = ["default", "hide-successful", "hide-all", "zen"];
export function VisibilityModes({ value, onChange }: { value: ToolVisibility; onChange: (m: ToolVisibility) => void }) {
  const t = useT("app.code.tools");
  return (
    <div className="seg" style={{ ["--n" as string]: 4, ["--i" as string]: VISIBILITY_MODES.indexOf(value) }} role="group" aria-label={t("modes")}>
      <span className="seg-thumb" />
      {VISIBILITY_MODES.map((m) => <button key={m} className="seg-opt" aria-pressed={m === value} onClick={() => onChange(m)}>{t(`mode.${m}`)}</button>)}
    </div>
  );
}
export function ToolSteps({ steps, mode }: { steps: ToolStep[]; mode: ToolVisibility }) {
  const t = useT("app.code.tools");
  const shown = steps.filter((s) => stepVisible(mode, s));
  const hidden = steps.length - shown.length;
  return (
    <div className="tv" role="list" aria-label={t("steps")}>
      {shown.map((s) => (
        <div key={s.id} role="listitem" className="tv-row" data-failed={s.status === "failed" || undefined}>
          {s.status === "running" ? <Spinner className="size-3.5" /> : <Icon name={s.status === "failed" ? "x-circle" : s.status === "waiting" ? "clock" : s.kind === "edit" ? "edit" : "check"} />}
          <span>{s.label}</span>{s.detail && <span className="ph-quiet">{s.detail}</span>}
        </div>
      ))}
      {hidden > 0 && <span className="tv-fold">{t("hidden", { count: hidden })}</span>}
    </div>
  );
}
