"use client";
// The helper tray's parts (docs/design/SYSTEM.md; the owner's brief 2026-11-25: calm, one line per helper, nothing twice):
//   HelperMark     one mark per helper: spinner while it works, check when done, cross when it failed, an amber dot when
//                  it waits for you, a ring when stopped (a mark and words, never a mark and a "Done" pill)
//   useRowPhrase   the one short phrase after the title: the step in plain words, "Needs your OK", "2 files changed", why it failed
//   DockMeta       the row's quiet end: cost (the only helper's), time from 10 s, Stop, the details chevron
//   DockDetail     under the row, in place: the result first (rendered), the changes, the steps (folded), then actions
//   TrayHeader     "3 helpers · $0.12" and Stop all, only with more than one helper
// Questions and approvals stay their own cards (RunQuestions, the pinned asks): nothing here answers for them.
import { useEffect, useId, useMemo, useState, type MouseEvent } from "react";
import {
  compactTokens, effectiveRunStatus, formatDuration, isMemberActive, isSwarmRunActive, memberKey, reportText, runSpend, usd,
  type SwarmRunStatus, type TreeNode, type TreeStatus, type UiSwarmMember, type UiSwarmRun,
} from "@hermes/client";
import { contextBus } from "../../../../lib/context-bus";
import { totalChatSpendUsd } from "../../../../lib/context-meter";
import { goalTitle } from "../../../../lib/swarm-ui";
import { toolLabelText, toolTargetText } from "../../../../lib/tool-text";
import { useLocale, useT } from "../../../i18n/provider";
import type { Translator } from "../../../../lib/i18n/format";
import { Spinner } from "../../../ui";
import { Markdown } from "../../markdown";
import { StatusMark, ToolGlyph, UiGlyph } from "../tool-icons";
import { Collapse } from "../tools";
import { useNow, useSwarm } from "../swarm/context";
import { Result, ResumeLine, Steps, canStopAll } from "../swarm/run-card";
import { useTeamFocus } from "./focus";
import { shortLine, splitChanges, stepPhrase, type Changes } from "./dock-text";
import { waitLabel } from "./team-row";
import "../swarm/swarm.css";

const ACTIVE: ReadonlySet<TreeStatus> = new Set<TreeStatus>(["queued", "running", "waiting"]);
const SHOW_SECS_FROM = 10_000;

function useMember(node: TreeNode): { run: UiSwarmRun; m: UiSwarmMember; status: SwarmRunStatus } | null {
  const { state } = useSwarm();
  const run = node.runId ? state.runs[node.runId] : undefined;
  const m = run?.members[node.memberId];
  return run && m ? { run, m, status: effectiveRunStatus(run) } : null;
}

/* ---------------- the mark ---------------- */

/** One mark per helper, in a fixed 16 px box so titles line up. The spinner morphs to a check or a cross (StatusMark). */
export function HelperMark({ status, label }: { status: TreeStatus; label?: string }) {
  const kind = status === "running" ? "running" : status === "done" ? "done" : status === "failed" ? "failed" : null;
  return (
    <span className="tm-mark" data-s={status} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {kind ? <StatusMark status={kind} className="size-4" /> : <span className="sw-dot tm-dot" data-s={status} />}
    </span>
  );
}

/* ---------------- the phrase ---------------- */

/** What the helper does or did, in a few plain words (never the title, never a status badge's word twice). */
export function phraseOf(node: TreeNode, ctx: { m: UiSwarmMember } | null, t: Translator, locale: string): string {
  if (node.kind === "earlier") return "";
  if (ACTIVE.has(node.status)) {
    const asked = node.needs[0]?.kind;
    if (asked) return t(asked === "question" ? "dock.needsAnswer" : "dock.needsOk");
    const wait = waitLabel(node.waitingOn, t, locale);
    if (wait) return wait;
    if (node.step) {
      const label = toolLabelText(node.step.label);
      const target = node.step.target ? toolTargetText(node.step.target) : undefined;
      return stepPhrase(label, target, {
        editing: (file) => t("dock.editing", { file }), reading: (file) => t("dock.reading", { file }), tests: t("dock.runningTests"), building: t("dock.building"),
      }) ?? (target ? `${label} · ${target}` : label);
    }
    return node.status === "queued" ? t("status.queued") : t("status.running");
  }
  if (node.status === "done") {
    const split = splitChanges(reportText(ctx?.m.summary ?? node.activity ?? ""));
    if (split.changes && split.changes.files.length) return t("dock.filesChanged", { count: split.changes.files.length });
    return shortLine(split.text) || t("status.done");
  }
  if (node.status === "failed") return shortLine(reportText(ctx?.m.summary ?? node.activity ?? ""), 90) || t("status.failed");
  // Vixi's own row between steps is "idle": it reads as working, like the helper chat says (member-chat.tsx).
  return t(`status.${node.status === "idle" ? "running" : node.status}`);
}

/** Vixi's own row: what it is doing, in three plain states ("Idle" only once something below it has run). */
function useRootPhrase(node: TreeNode): string {
  const t = useT("app.chat.swarm");
  const { state } = useSwarm();
  const helpersBusy = Object.values(state.runs).some((r) => isSwarmRunActive(effectiveRunStatus(r)));
  // Only Vixi's own ask: a helper's ask is said once, on the helper's row.
  const asked = node.needs[0]?.kind ?? null;
  if (asked) return t(asked === "question" ? "dock.needsAnswer" : "dock.needsOk");
  if (node.status === "running" || node.status === "waiting") return t(helpersBusy ? "dock.root.waiting" : "dock.root.working");
  return t("dock.root.idle");
}

/** The tray's one cost on Vixi's row: live total spend for this chat (main chat + helpers). */
export function RootMeta() {
  const runs = useRuns();
  const sid = runs[0]?.rootSessionId ?? null;
  const [meter, setMeter] = useState(() => contextBus.latest(sid));
  useEffect(() => {
    setMeter(contextBus.latest(sid));
    if (!sid) return;
    return contextBus.subscribe((sig) => {
      if (sig.kind === "meter" && sig.sessionId === sid) setMeter(sig.meter);
    });
  }, [sid]);
  const helperRuns = runs.reduce((a, r) => a + runSpend(r), 0);
  const total = totalChatSpendUsd(meter, helperRuns);
  return total ? <span className="tm-meta"><span className="tm-stats tabular-nums" data-testid="run-spent">{usd(total.usd)}</span></span> : null;
}

export function useRowPhrase(node: TreeNode): string {
  const t = useT("app.chat.swarm");
  const locale = useLocale();
  const ctx = useMember(node);
  const rootPhrase = useRootPhrase(node);
  const summary = ctx?.m.summary;
  const phrase = useMemo(() => phraseOf(node, summary === undefined ? null : { m: { summary } as UiSwarmMember }, t, locale), [node, summary, t, locale]);
  return node.kind === "root" ? rootPhrase : phrase;
}

/* ---------------- a helper's row end ---------------- */

/** Cost (only when it is the chat's one helper: with more, the header shows the total once), time from 10 s, Stop, details.
 *  Stop and the chevron are pointer targets (the tree's keys own the row: Enter opens the conversation, "d" the details). */
export function DockMeta({ node }: { node: TreeNode }) {
  const t = useT("app.chat.swarm");
  const tsub = useT("app.connections.ai");
  const { actions } = useSwarm();
  const ctx = useMember(node);
  const [stopping, setStopping] = useState(false);
  const live = !!ctx && isSwarmRunActive(ctx.status) && isMemberActive(ctx.m.status);
  useEffect(() => { if (!live) setStopping(false); }, [live]);
  if (!ctx) return null;
  const { run, m } = ctx;
  const goal = goalTitle(m.goal) || m.id;
  const stop = async (e: MouseEvent) => {
    e.stopPropagation();
    if (!actions || stopping) return;
    setStopping(true);
    if (!(await actions.stopMember(run.id, m.id))) setStopping(false);
  };
  // An external coding agent (code_delegate, member `coder:*`) runs on the user's own subscription: its usage shows on its
  // own row, never in Vixi's total (runSpend leaves it out).
  const coder = m.id.startsWith("coder:");
  const toks = (m.inputTokens ?? 0) + (m.outputTokens ?? 0);
  return (
    <span className="tm-meta">
      {coder && ((m.costUsd ?? 0) > 0 || toks > 0) && (
        <span className="tm-stats tabular-nums" data-testid="coder-usage"
          title={[tsub("viaSubscription"), toks > 0 ? t("tokens", { tokens: compactTokens(toks) }) : ""].filter(Boolean).join(" · ")}>
          {(m.costUsd ?? 0) > 0 ? usd(m.costUsd ?? 0) : compactTokens(toks)}
        </span>
      )}
      {live && actions && (
        <button type="button" className="icon-btn icon-btn-sm tm-stop" aria-label={t("stopHelper", { goal })} title={t("stop")} disabled={stopping} onClick={stop} tabIndex={-1} data-testid="member-stop">
          {stopping ? <Spinner className="size-3.5" /> : <span className="sw-stop-sq" aria-hidden />}
        </button>
      )}
    </span>
  );
}

/* ---------------- the tray ---------------- */

/** The chat's runs (the tree is built from them; the settled tree already reads ended ones as ended). */
export function useRuns(): UiSwarmRun[] {
  const { state } = useSwarm();
  return useMemo(() => Object.values(state.runs).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)), [state.runs]);
}

/** A stopped run's way back: Resume (shown once, under the rows, while nothing runs). */
export function TrayResume() {
  const runs = useRuns();
  const r = runs.find((x) => effectiveRunStatus(x) === "interrupted");
  const active = runs.some((x) => isSwarmRunActive(effectiveRunStatus(x)));
  return r && !active ? <div className="tm-resume"><ResumeLine run={r} /></div> : null;
}

