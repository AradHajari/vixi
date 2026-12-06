"use client";
// The Run card (docs/SWARM.md §8): where delegate_task ran, one card for the whole run instead of a "Working on a
// subtask" row. Header (title, helpers, elapsed, spend/budget, Stop all), then Helpers / Board / Messages. A helper row
// has a status dot, its goal, the device it works on, what it is doing now, tokens and cost, Message and Stop; it
// expands to its steps. Tapping a helper opens its own chat (team/focus.ts). Helpers nest one step per level, up to
// MAX_INDENT (deeper ones line up with the last level). Questions and approval asks from helpers render as their own
// cards after it. Goals and steps keep their own direction (dir="auto"), so they are cut at their own end on any page.
import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import {
  boardGroups, compactTokens, openQuestions, currentStep, effectiveRunStatus, formatDuration, isMemberActive, isSwarmRunActive, mailFeed, memberKey, memberName, memberRows,
  questions as runQuestions, runElapsed, runSpend, stepLabel, usd,
  type SwarmBoardItem, type SwarmMessage, type SwarmRunStatus, type UiSwarmMember, type UiSwarmRun,
} from "@hermes/client";
import { deviceName, deviceOs, deviceShort, goalTitle, resultText } from "../../../../lib/swarm-ui";
import { toolLabelText, toolTargetText } from "../../../../lib/tool-text";
import { useLocale, useT } from "../../../i18n/provider";
import type { Translator } from "../../../../lib/i18n/format";
import { Spinner, cx } from "../../../ui";
import { StatusMark, ToolGlyph, UiGlyph } from "../tool-icons";
import { Collapse } from "../tools";
import { useNow, useSwarm } from "./context";
import { TimerPill, useCardTimer } from "../answer-timer";
import { DeviceChip, HelpersGlyph, OsGlyph, TierChip } from "./device-chip";
import { TeamChoiceCard } from "./team-choice-card";
import { HelperApprovalCard, useAskHistory } from "./helper-approval-card";
import { useTeamFocus } from "../team/focus";
import { HelperPath } from "../team/helper-path";
import { askingMembers, isWorking } from "../team/team-summary";
import { waitLabel } from "../team/team-row";
import { parseTeamChoiceMeta } from "@hermes/protocol";
import "./swarm.css";

/* ---------------- bits ---------------- */

export type MemberTone = "queued" | "running" | "waiting" | "done" | "failed" | "stopped" | "interrupted";
/** A helper's status as a small dot (the helper chat's header uses it too). */
export function StatusDot({ status, label }: { status: MemberTone; label: string }) {
  return <span className="sw-dot" data-s={status} role="img" aria-label={label} title={label} />;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** The member's current step, in tool-row words (the person's language, like the helper chat's tool rows). */
function stepText(m: UiSwarmMember): string | null {
  const s = currentStep(m);
  if (!s) return null;
  const l = stepLabel(s, "running");
  const label = toolLabelText(l.label);
  return l.target ? `${label} · ${toolTargetText(l.target)}` : label;
}

/** Indent steps the card draws at most (a deeper helper lines up with the last one). */
export const MAX_INDENT = 3;

/** How deep each helper sits in its run (0 = one of Vixi's own helpers), its chain of known parents counted; a parent
 *  loop or an unknown parent ends the chain (pure, tested). */
export function memberDepths(run: Pick<UiSwarmRun, "members">): Map<string, number> {
  const out = new Map<string, number>();
  const parentOf = (m: UiSwarmMember | undefined): string | null => {
    const p = m?.parentId;
    return p && p !== "root" && p !== m!.id && run.members[p] && run.members[p]!.kind !== "root" ? p : null;
  };
  for (const id of Object.keys(run.members)) {
    const seen = new Set<string>([id]);
    let d = 0;
    for (let p = parentOf(run.members[id]); p && !seen.has(p); p = parentOf(run.members[p])) { seen.add(p); d++; }
    out.set(id, d);
  }
  return out;
}

/**
 * How a helper row reads (pure, tested): its status (the dot) and its line. A helper the feed still shows as queued or
 * working in a run that ended (it never started, or a restart lost its last event) reads as stopped, with no Message or
 * Stop. A live one says why it waits in the dock's words (team-row waitLabel: "Waiting for a free spot"), else its step.
 */
export function memberView(
  run: UiSwarmRun, runStatus: SwarmRunStatus, m: UiSwarmMember, step: string | null, t: Translator, locale: string,
): { live: boolean; shown: MemberTone; line: string; approving: boolean; asking: boolean } {
  const live = isSwarmRunActive(runStatus) && isMemberActive(m.status);
  // A helper with an open question or approval waits on the person (its step is what waits for that OK).
  const approving = live && (run.approvals.some((a) => a.member_id === m.id) || m.waitingOn?.kind === "approval");
  const asking = live && (approving || m.waitingOn?.kind === "answer" || openQuestions(run).some((q) => q.from_id === m.id));
  const shown: MemberTone = asking ? "waiting"
    : isMemberActive(m.status) && !live ? (runStatus === "interrupted" ? "interrupted" : "stopped")
    : m.status;
  const statusLabel = t(`status.${shown}`);
  const line = approving ? t("team.waitingOn.approval") : asking ? t("waitingForYou")
    : live ? waitLabel(m.waitingOn, t, locale) ?? step ?? statusLabel
    : resultText(m.summary) || statusLabel;
  return { live, shown, line, approving, asking };
}

/* ---------------- the card ---------------- */

/**
 * Whether Stop all has anything to stop (pure, tested): a helper of the run that is still queued or working. The run's
 * own status is not enough: it reads "running" until the instance's idle watcher ends it, so after its last helper
 * stopped, the card kept a Stop all that stopped nothing (prod check on 6d83105).
 */
export function canStopAll(run: Pick<UiSwarmRun, "members">, runStatus: SwarmRunStatus): boolean {
  return isSwarmRunActive(runStatus) && Object.values(run.members).some((m) => m.kind !== "root" && isMemberActive(m.status));
}

/** The instance's note that a helper waits for an approval (delegation_ext.py: `… is waiting for your approval.`). */
export const isAskNotice = (text: string): boolean => /\bis waiting for your approval\.?\s*$/i.test(text.trim());

/** A stopped run: one warn note, the icon and the sentence, then Resume at the end (under the sentence on a narrow card). */
export function ResumeLine({ run }: { run: UiSwarmRun }) {
  const t = useT("app.chat.swarm");
  const { actions } = useSwarm();
  const [busy, setBusy] = useState(false);
  return (
    <div className="vc-note sw-resume" data-tone="warn" data-testid="run-resume">
      <p className="sw-resume-text"><UiGlyph name="alert" /><span>{t("interruptedHint")}</span></p>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => { setBusy(true); await actions!.resume(run.id); setBusy(false); }} data-testid="run-resume-btn">
        {busy && <Spinner className="size-3" />}{t("resume")}
      </button>
    </div>
  );
}

export function Steps({ m }: { m: UiSwarmMember }) {
  const t = useT("app.chat.swarm");
  const live = isMemberActive(m.status);
  // A finished helper whose live steps this screen never saw (reload, other device): its steps are in the transcript, not "none yet".
  if (!m.steps.length) return !live && m.toolCount > 0 ? null : <p className="sw-empty">{t("noSteps")}</p>;
  return (
    <ol className="sw-steps">
      {m.steps.slice(-12).map((s, i, all) => {
        const last = i === all.length - 1;
        const l = stepLabel(s, last && live ? "running" : "done");
        return (
          <li key={`${s.at}:${i}`} className="sw-step-row vx-fade" data-live={last && live || undefined}>
            <span className="sw-step-mark" aria-hidden>{last && live ? <Spinner className="size-3" /> : <UiGlyph name="check" className="size-3" strokeWidth={2.4} />}</span>
            <span className="min-w-0 truncate" dir="auto">{toolLabelText(l.label)}{l.target && <span className="sw-step-target"> · {toolTargetText(l.target)}</span>}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** A finished helper's findings, files and next steps (the helper chat's result block uses it too). */
export function Result({ m }: { m: UiSwarmMember }) {
  const t = useT("app.chat.swarm");
  const r = (m.result && typeof m.result === "object" ? m.result : null) as { findings?: unknown; artifacts?: unknown; next_steps?: unknown } | null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
  const findings = list(r?.findings);
  const next = list(r?.next_steps);
  const files = Array.isArray(r?.artifacts) ? (r!.artifacts as Array<{ path?: string; ref?: string; what?: string }>).filter((a) => a && (a.path || a.ref)) : [];
  if (!findings.length && !files.length && !next.length) return null;
  return (
    <div className="sw-result">
      {findings.length > 0 && <><p className="sw-kicker">{t("findings")}</p><ul className="sw-bullets">{findings.slice(0, 8).map((f, i) => <li key={i}>{f}</li>)}</ul></>}
      {files.length > 0 && <><p className="sw-kicker">{t("files")}</p><ul className="sw-bullets">{files.map((a, i) => <li key={i}><span className="font-mono text-fs-13">{a.path ?? a.ref}</span>{a.what && <span className="text-muted"> · {a.what}</span>}</li>)}</ul></>}
      {next.length > 0 && <><p className="sw-kicker">{t("nextSteps")}</p><ul className="sw-bullets">{next.slice(0, 5).map((f, i) => <li key={i}>{f}</li>)}</ul></>}
    </div>
  );
}

export function SteerBox({ run, m, goal, onDone }: { run: UiSwarmRun; m: UiSwarmMember; goal: string; onDone: () => void }) {
  const t = useT("app.chat.swarm");
  const { actions } = useSwarm();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const send = async () => {
    const v = text.trim();
    if (!v || busy || !actions) return;
    setBusy(true);
    const ok = await actions.steer(run.id, m.id, v);
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <form className="sw-steer vx-fade" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <input
        ref={ref} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("messagePlaceholder")} aria-label={t("messageTo", { goal })}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); } }} className="input input-sm" data-testid="steer-input"
      />
      <button type="button" className="btn btn-ghost" onClick={onDone}>{t("cancel")}</button>
      <button type="submit" className="btn btn-primary" disabled={!text.trim() || busy} data-testid="steer-send">{busy && <Spinner className="size-4" />}{t("send")}</button>
    </form>
  );
}

/* ---------------- board + mail ---------------- */

function Who({ run, id }: { run: UiSwarmRun; id: string | null | undefined }) {
  const t = useT("app.chat.swarm");
  const { nodes } = useSwarm();
  const w = memberName(run, id);
  const label = w.kind === "you" ? t("mail.you") : w.kind === "root" ? t("mail.vixi") : w.kind === "all" ? t("mail.toAll") : clean(w.label);
  const initial = (w.kind === "member" ? label : w.kind === "root" ? "V" : label).trim().charAt(0).toUpperCase() || "?";
  return (
    <span className="sw-who" title={label}>
      <span className="sw-avatar" data-kind={w.kind} aria-hidden>{w.kind === "member" ? <OsGlyph os={deviceOs(run.members[id!]?.node ?? null, nodes)} className="size-[11px]" /> : initial}</span>
      <span className="truncate" dir="auto">{label}</span>
    </span>
  );
}

function outputText(o: unknown): string | null {
  if (o === null || o === undefined || o === "") return null;
  if (typeof o === "string") return o;
  if (typeof o === "object" && typeof (o as { summary?: unknown }).summary === "string") return (o as { summary: string }).summary;
  try { return JSON.stringify(o); } catch { return null; }
}
/** A board output ref the person can open: a stored file id (`f_…` / hermes-file:) opens the file preview path; a URL opens as is. */
function refHref(ref: string): string | null {
  if (/^https?:\/\//i.test(ref)) return ref;
  const f = /(?:hermes-file:)?(f_[A-Za-z0-9]+)/.exec(ref);
  return f ? `/app/files?f=${encodeURIComponent(f[1]!)}` : null;
}

export function BoardView({ run }: { run: UiSwarmRun }) {
  const t = useT("app.chat.swarm");
  const groups = boardGroups(run);
  if (!groups.length) return <p className="sw-empty">{t("board.empty")}</p>;
  return (
    <div className="sw-board" data-testid="run-board">
      {groups.map((g) => (
        <section key={g.status} className="sw-board-group">
          <h4 className="sw-kicker" data-s={g.status}><span className="sw-board-pip" data-s={g.status} aria-hidden />{t(`boardStatus.${g.status}`)}<span className="sw-tab-n">{g.items.length}</span></h4>
          <ul className="sw-board-items">{g.items.map((i) => <BoardRow key={i.id} run={run} item={i} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function BoardRow({ run, item }: { run: UiSwarmRun; item: SwarmBoardItem }) {
  const t = useT("app.chat.swarm");
  const out = outputText(item.output);
  const href = item.output_ref ? refHref(item.output_ref) : null;
  return (
    <li className="sw-item" data-s={item.status} data-testid="board-item">
      <div className="flex min-w-0 items-start gap-2">
        <span className="sw-item-id" aria-hidden>{item.id}</span>
        <div className="min-w-0 flex-1">
          <p className="sw-item-title">{item.title}</p>
          {item.detail && <p className="sw-item-detail">{item.detail}</p>}
          <div className="sw-item-meta">
            {item.owner ? <Who run={run} id={item.owner} /> : <span className="text-faint-text">{t("board.unowned")}</span>}
            {item.deps.length > 0 && <span className="sw-dep">{t("board.needs", { ids: item.deps.join(", ") })}</span>}
          </div>
          {(out || item.output_ref) && (
            <p className="sw-item-out">
              {out && <span className="sw-item-out-text">{out}</span>}
              {item.output_ref && (href
                ? <a className="link" href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{t("board.openOutput")}</a>
                : <code className="sw-ref" title={item.output_ref}>{item.output_ref}</code>)}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

export function MailView({ run, items }: { run: UiSwarmRun; items: SwarmMessage[] }) {
  const t = useT("app.chat.swarm");
  if (!items.length) return <p className="sw-empty">{t("mail.empty")}</p>;
  return (
    <ol className="sw-mail" data-testid="run-mail">
      {items.slice(-30).map((m) => (
        <li key={m.id} className="sw-mail-row vx-fade" data-kind={m.kind}>
          <div className="sw-mail-head">
            <Who run={run} id={m.from_id} /><span className="text-faint-text" aria-label={t("mail.to")}>→</span><Who run={run} id={m.to_id} />
            {m.kind === "steer" && <span className="sw-tag">{t("mail.steer")}</span>}
          </div>
          <p className="sw-mail-body">{m.body}</p>
        </li>
      ))}
    </ol>
  );
}

/* ---------------- questions (ask_user) ---------------- */

/**
 * The run's ask_user questions and helpers' approval asks as cards in the root chat (open ones take an answer; answered
 * ones say how they ended). One card per request id in this view: an ask the live root turn shows inline
 * (`chatApprovals`) is not repeated here. An ask that ends stays where it was, reading its result.
 */
export const RunQuestions = memo(function RunQuestions({ runId }: { runId: string }) {
  const { state, chatApprovals } = useSwarm();
  const run = state.runs[runId];
  const qs = useMemo(() => (run ? runQuestions(run) : []), [run]);
  const approvals = run?.approvals;
  const open = useMemo(() => {
    const seen = new Set<string>();
    return (approvals ?? []).filter((a) => !chatApprovals.has(a.request_id) && !seen.has(a.request_id) && !!seen.add(a.request_id)).map((a) => ({ a, runId }));
  }, [approvals, chatApprovals, runId]);
  const asks = useAskHistory(open).filter((x) => !chatApprovals.has(x.a.request_id));
  if (!run || (!qs.length && !asks.length)) return null;
  return (
    <>
      {qs.map(({ q, answer }) => parseTeamChoiceMeta(q.meta) ? <TeamChoiceCard key={q.id} run={run} q={q} answer={answer} /> : <QuestionCard key={q.id} run={run} q={q} answer={answer} />)}
      {asks.map((x) => <HelperApprovalCard key={x.a.request_id} run={run} a={x.a} />)}
    </>
  );
});

/** A helper's ask_user question (open: options + a free answer; answered: what you said). The helper chat uses it too. */
export function QuestionCard({ run, q, answer }: { run: UiSwarmRun; q: SwarmMessage; answer: SwarmMessage | null }) {
  const t = useT("app.chat.swarm");
  const { actions } = useSwarm();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const from = run.members[q.from_id];
  const open = !answer && !q.read_at && isSwarmRunActive(effectiveRunStatus(run));
  const options = Array.isArray(q.options) ? q.options.filter((o) => typeof o === "string" && o) : [];
  const recommended = typeof q.meta?.recommended === "string" && options.includes(q.meta.recommended) ? q.meta.recommended : options[0];
  const timer = useCardTimer(String(q.id), open && !busy);
  const tt = useT("app.chat.timer");
  const byTimer = answer?.meta?.via === "timer";
  const after = typeof answer?.meta?.after_s === "number" ? answer.meta.after_s : 20;
  const send = async (v: string) => {
    if (!actions || busy || !v.trim()) return;
    setBusy(v);
    await actions.answer(run.id, q.id, v.trim(), q.from_id);
    setBusy(null);
  };
  return (
    <div ref={timer.ref} className="card vc vx-rise" role="group" aria-label={t("question.kicker")} data-testid="question-card" data-state={open ? "open" : "answered"}>
      <div className="vc-head">
        <span className="tile" aria-hidden><ToolGlyph name="chat" /></span>
        <div className="vc-head-text">
          <p className="vc-title">{t("question.kicker")}</p>
        </div>
        <TimerPill view={open ? timer.view : null} />
      </div>
      <div className="vc-body">
        {/* Who asks and where, the same row as a helper's approval card: "Helper  Vixi › … › Test the Windows build  [PC]". */}
        {from && from.kind !== "root" && <HelperPath memberKey={memberKey(run.id, from.id)} />}
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{q.body}</p>
        {open ? (
          <>
            {options.length > 0 && (
              <div className="vc-rows">
                {options.map((o) => (
                  <button key={o} type="button" className="vc-row" disabled={!!busy} onClick={() => send(o)} data-testid="question-option" data-recommended={o === recommended || undefined}>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{o}</span>
                    {o === recommended && options.length > 1 && <span className="badge shrink-0">{tt("recommended")}</span>}
                    {busy === o ? <Spinner className="size-4" /> : <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />}
                  </button>
                ))}
              </div>
            )}
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
              <input value={text} onChange={(e) => setText(e.target.value)} className="input input-sm min-w-0 flex-1" placeholder={options.length ? t("question.orType") : t("question.placeholder")} aria-label={t("question.placeholder")} disabled={!!busy} data-testid="question-input" />
              <button type="submit" className={cx("btn", options.length ? "btn-secondary" : "btn-primary")} disabled={!text.trim() || !!busy}>{busy && busy === text.trim() ? <Spinner className="size-4" /> : null}{t("question.send")}</button>
            </form>
          </>
        ) : (
          <p className="vc-result vx-fade" data-tone="ok" data-testid="question-answer" aria-live="polite">
            <UiGlyph name="check" strokeWidth={2} />
            <span className="min-w-0">{answer && byTimer ? tt("answeredAfter", { seconds: after, text: clean(answer.body) }) : answer ? t("question.answered", { text: clean(answer.body) }) : t("question.answeredElsewhere")}</span>
          </p>
        )}
      </div>
    </div>
  );
}
