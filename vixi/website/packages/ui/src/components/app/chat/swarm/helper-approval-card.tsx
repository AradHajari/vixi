"use client";
// A helper's approval ask, at any depth, on any screen (docs/handoffs/subagent-tree/ui.md §3.2, §7.5; docs/SWARM.md §14.1).
// The same card as the root chat's approval (chat/approval-card.tsx): the tile, what will happen as the title, the
// countdown, then WHO asks and WHERE (`HelperPath`: "Helper  Vixi › Research flights › Check prices  [Mac mini]"), the
// command, and Deny / Allow once (a quiet "Allow for this chat" checkbox; a hold card swaps Allow for the hold button). The
// answer crossfades into a one-line result in the same cell, so nothing moves: "Allowed once", "Denied", "This approval
// expired", or "Answered on another screen" when another screen, the timer or Auto got there first.
// It reads the store's one list (`run.approvals`, `run.resolved`), so every screen shows the same card and resolves it
// together. While it is on screen it registers with the answer timer (hold pings), so a helper's clock counts only while
// someone can see the card; the countdown follows `timer_ends_at` when the ask carries it.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  countdownSeconds, inSubtree, isMemberActive, parseMemberKey, ROOT_KEY, stripHelperLabel, subtreeIds, swarmMs,
  type HermesClient, type MemberKey, type ResolvedAsk, type StoredApproval, type SwarmApproval, type UiSwarmApproval, type UiSwarmRun,
} from "@hermes/client";
import { getHost } from "../../../../platform/host";
import { useT } from "../../../i18n/provider";
import { Spinner, cx } from "../../../ui";
import { HoldToApprove } from "../live/hold";
import { useLiveActions } from "../live/context";
import { StatusMark, ToolGlyph, UiGlyph } from "../tool-icons";
import { TimerPill, useCardTimer, type TimerView } from "../answer-timer";
import { askPath } from "../team/helper-path";
import { useTeamFocus } from "../team/focus";
import { DeviceChip } from "./device-chip";
import { useSwarm } from "./context";
import { answeredElsewhere, confirmOnDevice, markAnsweredHere, useAnsweredHere, type HelperAnswer, type HelperChoice } from "./answer";
import "../team/asks.css";

/* ---------------- state ---------------- */

export type AskState = "pending" | "sending" | "allowed" | "denied" | "expired" | "elsewhere";
export interface AskOutcome { state: AskState; choice?: string | null; via?: string | null; afterS?: number | null }
/** What this screen did with the card: sent (the optimistic result until the store says), or found it already answered. */
export type LocalAnswer = { state: "allowed" | "denied"; choice: HelperChoice } | { state: "elsewhere" } | null;

function fromResolved(r: ResolvedAsk): AskOutcome {
  const extra = r as unknown as { after_s?: unknown; afterS?: unknown };
  const afterS = typeof extra.after_s === "number" ? extra.after_s : typeof extra.afterS === "number" ? extra.afterS : null;
  const base = { choice: r.choice ?? null, via: r.via ?? null, afterS };
  if (r.state === "answered") return { ...base, state: !r.choice ? "elsewhere" : r.choice === "deny" ? "denied" : "allowed" };
  return { ...base, state: r.state };
}

/**
 * How a card reads now (pure, tested). The store's word wins (an approval.responded / swarm.ask.done / snapshot), except
 * that "gone from a snapshot" never hides what this screen itself sent. Gone with no word at all = answered elsewhere.
 * `here`: a view on this screen sent the answer (markAnsweredHere). A person's Allow / Deny that nobody here sent reads
 * "Answered on another screen", not "Allowed once"; the timer's and Auto's answers keep their own words.
 */
export function askOutcome(open: boolean, resolved: ResolvedAsk | null | undefined, local: LocalAnswer, busy: HelperChoice | null, here = false): AskOutcome {
  if (resolved && !(resolved.state === "elsewhere" && local && local.state !== "elsewhere")) {
    const o = fromResolved(resolved);
    const mine = here || !!busy || (!!local && local.state !== "elsewhere");
    if ((o.state === "allowed" || o.state === "denied") && answeredElsewhere({ human: true, via: o.via, here: mine })) return { state: "elsewhere", via: o.via };
    return o;
  }
  if (local) return local.state === "elsewhere" ? { state: "elsewhere" } : { state: local.state, choice: local.choice, via: "user" };
  if (busy) return { state: "sending", choice: busy };
  return { state: open ? "pending" : "elsewhere" };
}

/** The card's title: the server's plain headline (`what`, localised), else the description without the helper prefix, else the command. */
export function askHeadline(a: Pick<SwarmApproval, "what" | "description" | "command"> & { member_id?: string | null }, t: (k: string, v?: Record<string, string | number>) => string): string {
  const w = a.what as unknown;
  if (w && typeof w === "object" && typeof (w as { id?: unknown }).id === "string") return t(`what.${(w as { id: string }).id}`, { target: ltrIsolate(String((w as { target?: unknown }).target ?? "")) });
  const coder = coderAskTitle(typeof w === "string" ? w : a.description, a.member_id, t);
  if (coder) return coder;
  // A plain-text `what` is Hermes's description again ("recursive delete", on asks raised after the turn ended).
  const d = stripHelperLabel(typeof w === "string" && w.trim() ? w : String(a.description ?? "")).replace(/\s+/g, " ").trim();
  // Hermes's own descriptions are lowercase phrases ("installs software"): shown as a headline, they start with a capital.
  return d ? capFirst(d) : String(a.command ?? "").trim();
}
/**
 * A coding agent's own ask ("Bash wants to run") in a person's words: "Claude Code wants to run a command", "… to change a
 * file". The agent is named from its member id; null when the text is not such an ask.
 */
export function coderAskTitle(description: unknown, memberId: string | null | undefined, t: (k: string, v?: Record<string, string | number>) => string): string | null {
  const m = /^\s*([A-Za-z_][\w .-]*?) wants to run\s*$/i.exec(typeof description === "string" ? description : "");
  if (!m) return null;
  const id = `${memberId ?? ""} ${typeof description === "string" ? description : ""}`.toLowerCase();
  const agent = /codex/.test(id) ? "Codex" : /claude/.test(id) ? "Claude Code" : t("coder.agent");
  const tool = m[1]!.toLowerCase();
  const kind = tool === "bash" || tool === "shell" || tool === "terminal" ? "runCommand" : /^(write|edit|multiedit|notebookedit)$/.test(tool) ? "editFile" : "useTool";
  return t(`coder.${kind}`, { agent });
}
export const capFirst = (s: string): string => (s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s);
/** A write to a file that steers future agent behaviour (AGENTS.md, CLAUDE.md, SOUL.md, .cursorrules; protocol `what`
 *  `changeInstructions`): only the person answers it, once. Its card says why instead of "Run a command", shows no command
 *  block (`<write to …>` is not a shell command) and never offers a wider grant. */
export const isInstructionsWrite = (what: unknown): boolean =>
  !!what && typeof what === "object" && (what as { id?: unknown }).id === "changeInstructions";
/** A command for a card's `<pre>`: each word stays whole (`--verbose` never splits after its dashes at a line end);
 *  a word longer than the line still wraps inside (`.vc-tok`, chat.css). The text and copy are unchanged. */
export function CmdText({ text }: { text: string }) {
  return <>{text.split(/(\s+)/).map((p, i) => (i % 2 ? p : p ? <span key={i} className="vc-tok">{p}</span> : null))}</>;
}
/** A path, command, host or URL inside a sentence, kept left-to-right in an RTL sentence (the string form of
 *  `<bdi dir="ltr">`): "حذف ./build", not "build/. حذف". */
export const ltrIsolate = (s: string): string => (s ? `\u2066${s}\u2069` : s);
/** The text without bidi isolates (for a message sent to the model, a copy). */
export const stripIsolates = (s: string): string => s.replace(/[\u2066-\u2069]/g, "");

const DEFAULT_TIMER_S = 20;

/** Re-renders every `ms` while `on` (the countdown ticks on its own; the timer provider's state only changes every few seconds). */
function useTick(on: boolean, ms = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [on, ms]);
  return now;
}

/**
 * The card's countdown. Registers the card with the answer timer while it waits (the provider watches it on screen and
 * sends the hold pings) and shows the provider's view: the server's relative time left, read every few seconds, so a
 * paused clock, a timer turned off or a skewed device clock read right. `timer_ends_at` (the instance's wall clock) only
 * fills in before the first read.
 */
export function useAskTimer(a: Pick<SwarmApproval, "request_id" | "timer_ends_at">, waiting: boolean): { ref: (el: HTMLElement | null) => void; view: TimerView | null } {
  // A helper's approval counts down only while some screen shows it (this view's "seen" pings, SWARM §14.1); never
  // "Paused while you read": a clock that does not run says it waits for you.
  const timer = useCardTimer(a.request_id, waiting, { helper: true });
  const ends = waiting ? swarmMs(a.timer_ends_at ?? null) : null;
  const now = useTick(waiting && (ends !== null || timer.view !== null));
  return { ref: timer.ref, view: askTimerView(waiting, timer, a.timer_ends_at, now) };
}
/** What the countdown shows (useAskTimer): the provider's live view once it has read the timer, the ask's end time before. */
export function askTimerView(waiting: boolean, timer: { ready: boolean; view: TimerView | null }, timerEndsAt: SwarmApproval["timer_ends_at"], now: number): TimerView | null {
  if (!waiting) return null;
  if (timer.view?.floor) return timer.view;
  if (timer.ready) return timer.view && !timer.view.waits && !timer.view.paused ? timer.view : WAITS;
  const ends = swarmMs(timerEndsAt ?? null);
  if (ends !== null) {
    const seconds = countdownSeconds(ends - now);
    return { seconds, total: Math.max(DEFAULT_TIMER_S, seconds), paused: false, floor: null, kind: "approval" };
  }
  return timerEndsAt === null ? WAITS : null;
}
const WAITS: TimerView = { seconds: 0, total: 0, paused: false, floor: null, kind: "approval", waits: true };

/**
 * "Ask again" on an expired card (the root card's recovery): nothing ran, so the step is asked for again. A helper that
 * still works gets "Please try that again: …" as a steer (it retries and asks again, on every screen); otherwise Vixi
 * gets it in the main chat (only while the main chat is what the person sees). Null when neither can take it.
 */
export function useAskAgain(runId: string | null, memberId: string | null, what: string): { onClick: () => void; busy: boolean } | null {
  const t = useT("app.chat.approval");
  const { state, actions, focus } = useSwarm();
  const live = useLiveActions();
  const [sent, setSent] = useState<"idle" | "busy" | "done">("idle");
  const member = runId && memberId ? state.runs[runId]?.members[memberId] : undefined;
  const text = t("askAgainMessage", { what: stripIsolates(what) });
  if (sent === "done") return null;
  if (runId && memberId && member && isMemberActive(member.status) && actions) {
    return {
      busy: sent === "busy",
      onClick: () => {
        if (sent !== "idle") return;
        setSent("busy");
        void actions.steerHelper(runId, memberId, text).then((r) => setSent(r.ok ? "done" : "idle"), () => setSent("idle"));
      },
    };
  }
  if (live && focus.focus === ROOT_KEY) return { busy: live.busy, onClick: () => { if (live.send(text)) setSent("done"); } };
  return null;
}

/* ---------------- the card ---------------- */

export interface HelperApprovalViewProps {
  a: UiSwarmApproval & { runId: string };
  outcome: AskOutcome;
  timer?: TimerView | null;
  /** Pinned above the composer: head + path + Deny / Allow, no command block, no checkbox. */
  compact?: boolean;
  onAnswer?: (choice: HelperChoice, reason?: string) => void;
  /** An expired card's "Ask again" (useAskAgain); absent = not offered. */
  askAgain?: { onClick: () => void; busy: boolean } | null;
  cardRef?: (el: HTMLElement | null) => void;
}

/** Presentational (rendered by tests and the harness as is). */
export function HelperApprovalView({ a, outcome, timer = null, compact = false, onAnswer, askAgain = null, cardRef }: HelperApprovalViewProps) {
  const t = useT("app.chat.approval");
  const ts = useT("app.chat.swarm");
  const tt = useT("app.chat.timer");
  const { state } = useSwarm();
  const [wider, setWider] = useState(false);
  const [reason, setReason] = useState("");
  const tr = useT("app.chat.approval.reason");
  // A coding agent (`coder:` member) can be told why, or what to do instead: its decline carries the words back to it.
  const isCoder = !!a.member_id?.startsWith("coder:");
  const askReason = !compact && isCoder;
  const tp = useT("app.chat.approval.project");
  const waiting = outcome.state === "pending" || outcome.state === "sending";
  const busy = outcome.state === "sending" ? (outcome.choice as HelperChoice | null) ?? "once" : null;
  const protectedWrite = isInstructionsWrite(a.what);
  const command = protectedWrite ? "" : String(a.command ?? "").trim();
  const headline = askHeadline(a, t);
  const kind = protectedWrite ? t("protected.why") : command ? t("runCommand") : ts("approval.kicker");
  const path = askPath(state, ts("team.root"), a.runId, a.member_id, a);
  const asker = path[path.length - 1]!.name;
  // Once answered the card is one line (or nothing): an allowed ask that this screen never saw waiting has no card at all.
  const waitedHere = useRef(false);
  if (outcome.state === "pending" || outcome.state === "sending") waitedHere.current = true;
  const hold = a.hold === true;
  // "Allow for this chat" never on a hold, sensitive or protected-instructions card (the root card's rule for "always" / "session").
  const session = !hold && !protectedWrite && a.sensitive !== true && !compact && (!Array.isArray(a.choices) || a.choices.includes("session"));
  const ok = outcome.state === "allowed";
  const result = outcome.state === "allowed"
    ? outcome.via === "timer" ? tt("approvedAfter", { seconds: outcome.afterS ?? timer?.total ?? DEFAULT_TIMER_S })
      : outcome.via === "auto" ? t("result.auto")
      : outcome.choice === "session" ? (isCoder ? tp("result") : t("result.session")) : outcome.choice === "always" ? t("result.always") : t("result.approved")
    : outcome.state === "denied" ? t("result.denied")
    : outcome.state === "expired" ? t("result.expired")
    : outcome.state === "elsewhere" ? ts("team.answeredElsewhere") : "";
  const foot = (
    <div className={cx("vc-foot ct-stack", compact && "ask-row-foot")}>
      <div className={cx("grid min-w-0 gap-2", !waiting && "is-gone")}>
        {askReason && waiting && (
          <input type="text" className="input w-full" value={reason} maxLength={2000} disabled={!!busy} placeholder={tr("placeholder")} aria-label={tr("placeholder")}
            onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && reason.trim() && !busy) { e.preventDefault(); onAnswer?.("deny", reason.trim()); } }} data-testid="helper-approval-reason" />
        )}
        <div className={cx("vc-acts flex min-w-0 items-center justify-end gap-2", !waiting && "is-gone")}>
          {session && (
            <label className="vc-check">
              <input type="checkbox" checked={wider} disabled={!!busy || !waiting} onChange={(e) => setWider(e.target.checked)} data-testid="helper-approval-session" />
              <span>{isCoder ? tp("allow") : t("allowForChat")}</span>
            </label>
          )}
          <div className="vc-btns">
            <button type="button" className={cx("btn btn-ghost", compact && "btn-sm")} disabled={!!busy || !waiting} onClick={() => onAnswer?.("deny", reason.trim() || undefined)} data-testid="helper-approval-deny">
              {busy === "deny" && <Spinner className="size-4" label={t("sending")} />}{t("deny")}
            </button>
            {hold ? (
              <HoldToApprove label={t("holdToAllow")} busy={!!busy && busy !== "deny"} disabled={!!busy || !waiting} onConfirm={() => onAnswer?.("once")} />
            ) : (
              <button type="button" className={cx("btn btn-primary", compact && "btn-sm")} disabled={!!busy || !waiting} onClick={() => onAnswer?.(wider && session ? "session" : "once")} data-testid="helper-approval-once">
                {!!busy && busy !== "deny" && <Spinner className="size-4" label={t("sending")} />}{t("allowOnce")}
              </button>
            )}
          </div>
        </div>
      </div>
      <div className={cx("flex min-w-0 items-center gap-2 self-end", waiting && "is-off")} aria-live="polite">
        {!waiting && (
          <p className="vc-result" data-tone={ok ? "ok" : outcome.state === "elsewhere" ? "none" : undefined}>
            <UiGlyph name={outcome.state === "denied" || outcome.state === "expired" ? "x" : "check"} strokeWidth={2} />
            <span data-testid="helper-approval-result">{result}</span>
          </p>
        )}
        {outcome.state === "expired" && askAgain && (
          <button
            type="button" className={cx("btn btn-secondary ms-auto", compact && "btn-sm")} disabled={askAgain.busy} data-testid="helper-approval-ask-again"
            onClick={askAgain.onClick}
          >
            {askAgain.busy && <Spinner className="size-4" label={t("sending")} />}{t("askAgain")}
          </button>
        )}
      </div>
    </div>
  );
  const tile = <span className="tile" aria-hidden><ToolGlyph name={protectedWrite ? "file" : command ? "terminal" : "key"} /></span>;
  const done = !waiting ? (
    <AskDone
      tone={ok ? "ok" : outcome.state === "elsewhere" ? "none" : "bad"} text={result} detail={headline || commandFirstLine(command)} vanish={ok}
      seen={waitedHere.current} testids={{ card: "helper-approval-card", result: "helper-approval-result" }} state={outcome.state} ask={a.request_id} cardRef={cardRef} compact={compact}
      extra={outcome.state === "expired" && askAgain ? (
        <button type="button" className={cx("btn btn-secondary btn-sm ms-6", compact && "mt-1")} disabled={askAgain.busy} data-testid="helper-approval-ask-again" onClick={askAgain.onClick}>
          {askAgain.busy && <Spinner className="size-4" label={t("sending")} />}{t("askAgain")}
        </button>
      ) : null}
    />
  ) : null;
  if (done || !waiting) return done;
  const tip = a.description && a.description !== headline ? stripHelperLabel(String(a.description)) : undefined;
  return (
    <div
      ref={cardRef} className={cx("card vc ask-card vx-rise", compact && "is-compact")} role="group" tabIndex={-1}
      aria-label={t("groupLabel", { kind, description: `${headline || kind} · ${ts("team.pathLabel", { name: asker, path: path.slice(0, -1).map((p) => p.name).join(" › ") })}` })}
      data-testid="helper-approval-card" data-answering={(reason.trim() || wider || busy) ? "1" : undefined} data-state={outcome.state} data-ask={a.request_id} data-stale={a.stale || undefined}
    >
      {compact ? (
        // Pinned: one row (what + who/where, then the countdown and Deny / Allow); the buttons wrap under it when narrow.
        <div className="ask-row">
          {tile}
          <div className="ask-row-text" title={tip}>
            <p className="vc-title" dir="auto" data-testid="helper-approval-headline">{headline || kind}</p>
            <AskFrom a={a} compact />
          </div>
          <TimerPill view={waiting ? timer : null} />
          {foot}
        </div>
      ) : (
        <>
          <div className="vc-head">
            {tile}
            <div className="vc-head-text" title={tip}>
              <p className="vc-title" data-testid="helper-approval-headline">{headline || kind}</p>
              {protectedWrite && <p className="vc-sub">{kind}</p>}
            </div>
            <TimerPill view={waiting ? timer : null} />
          </div>
          <div className="vc-body">
            <AskFrom a={a} />
            {command && command !== headline && <CmdBlock command={command} testid="helper-approval-command" />}
          </div>
          {foot}
        </>
      )}
    </div>
  );
}

/** First line of a command for a one-line result ("git commit -am …"). */
function commandFirstLine(command: string): string {
  const l = command.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  return l.length > 70 ? `${l.slice(0, 70).trimEnd()} …` : command.includes("\n") && l ? `${l} …` : l;
}

/** The command in a small terminal block: its first lines, the rest one tap away (a heredoc is never a wall of text). */
export function CmdBlock({ command, testid }: { command: string; testid?: string }) {
  const t = useT("app.chat.approval");
  const lines = command.split("\n");
  const long = lines.length > 3 || command.length > 400;
  const [open, setOpen] = useState(false);
  const shown = long && !open ? `${lines.slice(0, 3).join("\n").slice(0, 400)} …` : command;
  return (
    <div className="vc-cmd" dir="ltr" data-open={open || undefined}>
      <span aria-hidden>$</span><pre data-testid={testid}><CmdText text={shown} /></pre>
      {long && <button type="button" className="vc-cmd-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("cmd.less") : t("cmd.more")}</button>}
    </div>
  );
}

/** Who asks, in words, only when it is not the chat on screen; the computer only with more than one paired. Opens that helper's chat. */
export function AskFrom({ a, compact = false }: { a: UiSwarmApproval & { runId?: string }; compact?: boolean }) {
  const ts = useT("app.chat.swarm");
  const { state, nodes } = useSwarm();
  const focus = useTeamFocus();
  const path = askPath(state, ts("team.root"), a.runId ?? (typeof a.swarm_run_id === "string" ? a.swarm_run_id : null), a.member_id, a);
  const asker = path[path.length - 1]!;
  const here = asker.key !== null && asker.key === focus.focus;
  const multi = (nodes?.length ?? 0) > 1 && !!a.node;
  if (here && !multi) return null;
  return (
    <div className={cx("ask-from", compact && "is-compact")} data-testid="ask-from">
      {!here && asker.key !== null && (
        <button type="button" className="ask-from-btn" title={asker.full} aria-label={ts("team.open", { name: asker.name })} onClick={(e) => focus.open(asker.key!, e.currentTarget)}>
          <bdi>{ts("fromAsker.label", { name: asker.name })}</bdi>
        </button>
      )}
      {multi && !compact && <DeviceChip node={a.node ?? null} />}
    </div>
  );
}

/**
 * An answered ask: one quiet line in the steps' own style, never a card. An allowed one has nothing left to say (the
 * step it allowed is in the transcript): it closes away a moment after the answer, or is not drawn at all when this
 * screen never saw it waiting. A denied, expired or answered-elsewhere one stays as its line.
 */
export function AskDone({ tone, text, detail, vanish, seen, testids, state, ask, cardRef, extra, compact = false }: {
  tone: "ok" | "bad" | "none"; text: string; detail?: string; vanish: boolean; seen: boolean;
  testids: { card: string; result: string }; state: string; ask?: string; cardRef?: (el: HTMLElement | null) => void; extra?: React.ReactNode; compact?: boolean;
}) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!vanish || !seen) return;
    const h = setTimeout(() => setGone(true), 1400);
    return () => clearTimeout(h);
  }, [vanish, seen]);
  if (vanish && !seen) return null;
  return (
    <div className="vx-collapse ask-done-fold" data-open={!(vanish && gone)} inert={(vanish && gone) || undefined} aria-hidden={(vanish && gone) || undefined}>
      <div>
        <div ref={cardRef} className={cx("ask-done", compact && "is-compact")} role="group" tabIndex={-1} data-testid={testids.card} data-state={state} data-ask={ask}>
          <p className="ct-line" data-status={tone === "bad" ? "failed" : "done"}>
            <span className="ct-line-lead"><StatusMark status={tone === "bad" ? "failed" : "done"} className="size-3.5" /></span>
            <span className="ct-line-text" aria-live="polite"><span data-testid={testids.result}>{text}</span>{detail && <span className="ct-line-kinds"> · {detail}</span>}</span>
          </p>
          {extra}
        </div>
      </div>
    </div>
  );
}

export type AnswerAsk = (a: SwarmApproval & { runId: string }, choice: HelperChoice, reason?: string) => Promise<HelperAnswer>;

/**
 * The wired card: the store says whether it still waits and how it ended; answering goes through `onAnswer`, else the
 * swarm context's `answerHelper` (swarm/answer.ts behind it), else (older providers) the device check + `actions.approve`.
 */
export function HelperApprovalCard({ a, run, compact = false, onAnswer }: { a: UiSwarmApproval; run: UiSwarmRun; compact?: boolean; onAnswer?: AnswerAsk }) {
  const { actions } = useSwarm();
  const tp = useT("app.chat.page");
  const [busy, setBusy] = useState<HelperChoice | null>(null);
  const [local, setLocal] = useState<LocalAnswer>(null);
  const here = useAnsweredHere(a.request_id);
  const open = run.approvals.some((x) => x.request_id === a.request_id);
  const outcome = askOutcome(open, run.resolved?.[a.request_id], local, busy, here);
  const timer = useAskTimer(a, outcome.state === "pending");
  const ask = useMemo(() => ({ ...a, runId: run.id }), [a, run.id]);
  const ta = useT("app.chat.approval");
  const again = useAskAgain(run.id, a.member_id ?? null, askHeadline(a, ta));
  const send: AnswerAsk = onAnswer
    ?? actions?.answerHelper
    ?? (async (x, choice, reason) => {
      if (!actions) return "error";
      if (choice !== "deny" && !(await confirmOnDevice(getHost(), x, tp("confirmDevice")))) return "cancelled";
      return (await actions.approve(x.runId, x.request_id, choice, reason)) ? "ok" : "error";
    });
  const answer = async (choice: HelperChoice, reason?: string) => {
    if (busy || outcome.state !== "pending") return;
    setBusy(choice);
    // Marked before it leaves: the settling event can arrive before the request returns.
    markAnsweredHere(a.request_id);
    const r = await send(ask, choice, reason).catch((): HelperAnswer => "error");
    if (r !== "ok") markAnsweredHere(a.request_id, false);
    setBusy(null);
    if (r === "ok") setLocal(choice === "deny" ? { state: "denied", choice } : { state: "allowed", choice });
    else if (r === "elsewhere") setLocal({ state: "elsewhere" });
  };
  return <HelperApprovalView a={ask} outcome={outcome} timer={timer.view} compact={compact} onAnswer={answer} askAgain={again} cardRef={timer.ref} />;
}

/* ---------------- history: a card that leaves the list stays to show how it ended ---------------- */

export interface AskRef { a: UiSwarmApproval; runId: string }
export interface AskEntry extends AskRef { open: boolean; goneAt: number | null }

/**
 * The asks a view shows: the open ones plus the ones it showed that have since left the list (they keep their place and
 * read their result from `run.resolved`). `linger` ms after leaving they drop out (null = they stay while the view is
 * mounted). Ordered by when they were asked, so nothing jumps.
 */
export function useAskHistory(open: AskRef[], linger: number | null = null): AskEntry[] {
  const [gone, setGone] = useState<ReadonlyMap<string, AskEntry>>(() => new Map());
  const [seen, setSeen] = useState<ReadonlyMap<string, AskRef>>(() => new Map());
  const ids = open.map((x) => x.a.request_id).join("|");
  const byId = useMemo(() => new Map(open.map((x) => [x.a.request_id, x])), [open]);
  // Remember what was shown; whatever left since is "gone" from now.
  useEffect(() => {
    const left = [...seen.entries()].filter(([k]) => !byId.has(k));
    if (left.length || [...byId.keys()].some((k) => gone.has(k))) {
      setGone((g) => {
        const n = new Map(g);
        for (const k of byId.keys()) n.delete(k);
        for (const [k, v] of left) if (!n.has(k)) n.set(k, { ...v, open: false, goneAt: Date.now() });
        return n;
      });
    }
    setSeen(byId);
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (linger === null || !gone.size) return;
    const first = Math.min(...[...gone.values()].map((g) => g.goneAt ?? 0));
    const h = setTimeout(() => setGone((g) => new Map([...g].filter(([, v]) => Date.now() - (v.goneAt ?? 0) < linger))), Math.max(0, first + linger - Date.now()));
    return () => clearTimeout(h);
  }, [gone, linger]);
  return useMemo(() => {
    const out: AskEntry[] = [
      ...open.map((x) => ({ ...x, open: true, goneAt: null })),
      ...[...gone.values()].filter((g) => !byId.has(g.a.request_id)),
    ];
    return out.sort((x, y) => (x.a.at ?? 0) - (y.a.at ?? 0) || x.a.request_id.localeCompare(y.a.request_id));
  }, [open, gone, byId]);
}

/* ---------------- a helper chat's asks: its own and its helpers' at any depth ---------------- */

/** A settled card from the root chat's journal (`client.sessionApprovals`) as the store's row, with how it ended. */
export interface StoredAsk { a: UiSwarmApproval; resolved: ResolvedAsk }
/** A journaled helper card as a {@link StoredAsk}; null for the root turn's own cards and for open ones (the store has those). Pure. */
export function storedAsk(c: StoredApproval): StoredAsk | null {
  const ap = c.approval;
  const h = ap.helper;
  if (!h?.memberId || !ap.requestId || (!c.answer && !c.expired)) return null;
  const a: UiSwarmApproval = {
    request_id: ap.requestId, member_id: h.memberId, goal: h.goal, node: h.node, swarm_run_id: h.runId || null,
    command: ap.command, description: ap.description, at: c.at,
    ...(ap.what ? { what: ap.what } : {}), ...(ap.hold ? { hold: true } : {}), ...(ap.sensitive ? { sensitive: true } : {}),
    ...(ap.choices?.length ? { choices: [...ap.choices] } : {}),
  };
  const resolved = (c.answer
    ? { state: "answered", choice: c.answer.choice || null, via: c.answer.via, at: c.at, ...(c.answer.afterS != null ? { after_s: c.answer.afterS } : {}) }
    : { state: "expired", at: c.at }) as ResolvedAsk;
  return { a, resolved };
}
/** How a stored card reads: as the chat that answered it read it (a reload of the root chat reads the same). */
export const storedOutcome = (s: StoredAsk): AskOutcome => askOutcome(false, s.resolved, null, null, true);

const NO_IDS: ReadonlySet<string> = new Set();
/**
 * The settled cards of a run's helpers from the root chat's journal (what a reload or another screen shows answered).
 * Read when the chat opens and again whenever its open asks change (one just ended). [] without a client or root chat.
 */
function useStoredAsks(client: HermesClient | null | undefined, rootSid: string | null, runId: string | null, openKey: string): StoredAsk[] {
  const [cards, setCards] = useState<StoredApproval[]>([]);
  useEffect(() => {
    if (!client || !rootSid) return;
    let off = false;
    void client.sessionApprovals(rootSid).then((c) => { if (!off) setCards(c); }, () => undefined);
    return () => { off = true; };
  }, [client, rootSid, openKey]);
  return useMemo(() => cards.flatMap((c) => {
    const x = storedAsk(c);
    return x && (!runId || !x.a.swarm_run_id || x.a.swarm_run_id === runId) ? [x] : [];
  }), [cards, runId]);
}

export type MemberAskRow = { kind: "live"; entry: AskEntry; at: number } | ({ kind: "stored"; at: number } & StoredAsk);
/**
 * The asks a helper's chat shows inline: its own and those of every helper under it, at any depth (an ask bubbles to
 * every screen above the asker, the main chat included), open ones answerable here. Each stays once it ends, reading
 * how it ended; after a reload the ended ones come back from the root chat's journal. Oldest first. `ids`: the subtree.
 */
export function useMemberAsks(key: MemberKey, client?: HermesClient | null): { run: UiSwarmRun | undefined; rows: MemberAskRow[]; ids: ReadonlySet<string> } {
  const { state } = useSwarm();
  const k = parseMemberKey(key);
  const run = k ? state.runs[k.runId] : undefined;
  const members = run?.members;
  const approvals = run?.approvals;
  const ids = useMemo(() => (members && k ? subtreeIds({ members }, k.memberId) : NO_IDS), [members, k?.memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = useMemo<AskRef[]>(
    () => (approvals && k ? approvals.filter((a) => inSubtree(ids, k.memberId, a)).map((a) => ({ a, runId: k.runId })) : []),
    [approvals, ids, k?.runId, k?.memberId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const live = useAskHistory(open);
  const stored = useStoredAsks(client, run?.rootSessionId ?? null, k?.runId ?? null, open.map((x) => x.a.request_id).join("|"));
  const rows = useMemo<MemberAskRow[]>(() => {
    const seen = new Set(live.map((x) => x.a.request_id));
    const mine = k ? stored.filter((x) => !seen.has(x.a.request_id) && inSubtree(ids, k.memberId, x.a)) : [];
    return [
      ...live.map((entry): MemberAskRow => ({ kind: "live", entry, at: entry.a.at ?? 0 })),
      ...mine.map((x): MemberAskRow => ({ kind: "stored", ...x, at: x.a.at ?? 0 })),
    ].sort((x, y) => x.at - y.at);
  }, [live, stored, ids, k?.memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { run, rows, ids };
}

/** One row of {@link useMemberAsks}: the live card (answerable while it waits), or a stored one reading how it ended. */
export function MemberAskCard({ row, run, onAnswer }: { row: MemberAskRow; run: UiSwarmRun; onAnswer?: AnswerAsk }) {
  return row.kind === "live"
    ? <HelperApprovalCard a={row.entry.a} run={run} onAnswer={onAnswer} />
    : <HelperApprovalView a={{ ...row.a, runId: run.id }} outcome={storedOutcome(row)} />;
}

/** A helper chat's asks (its own and its helpers'), inline at the bottom of its transcript; other helpers' asks are
 *  pinned above the composer. */
export function MemberAsks({ memberKey: key, onAnswer, client }: { memberKey: MemberKey; onAnswer?: AnswerAsk; client?: HermesClient | null }) {
  const { run, rows } = useMemberAsks(key, client);
  if (!run || !rows.length) return null;
  return <>{rows.map((r) => <MemberAskCard key={r.kind === "live" ? r.entry.a.request_id : r.a.request_id} row={r} run={run} onAnswer={onAnswer} />)}</>;
}
