// Pure chat-turn model: maps streamed ChatEvents and stored messages to what the UI renders. Same logic as the web
// reducer (apps/website/lib/chat.ts): tool args/preview/timings/textOffset, run.completed transcript → results,
// history folding, and text ↔ tool-group parts in the order they happened. Tool semantics live in @hermes/client.
import type { PlanItem } from "../components/chat/PlanCard";
import {
  applyOutcome, applyToolProgress, approvalOf, attachResults, callsOf, currentTurn, describeTool, expandCall, isEmptyReply, isInternalPrompt, isInternalTool, stripRecoveryNote,
  endedWithAnswer, injectedUserRows, isFailedResult, isFalseFailure, isResumePrompt, markStopped, pairOutcomes, parseAttachments, parseToolResult, replyNotice, replyText, settleCall, settleStored,
  stopReasonOf, thinkingFrom, turnNoticeOf, CONTEXT_FULL, continuedFrom, isContextFull,
  type ApprovalAnswerResult, type ApprovalChoice, type ApprovalRequest, type AttachmentRef, type ChatEvent, type RunOutcome, type SessionMessage, type SessionState, type StopReason, type StoppedStep,
  type ToolCall, type TurnNotice,
  recoverBrowserSteps,
} from "@hermes/client";

export type { ToolCall } from "@hermes/client";
/** One tool call (kept as `Step` for older callers). */
export type Step = ToolCall;
export type StepStatus = ToolCall["status"];
export type TurnStatus = "streaming" | "done" | "stopped" | "error";
/** A file sent with a user message. `local`: a local preview URI while it is fresh. */
export interface TurnAttachment { id: string; name: string; summary?: string; mime?: string; size?: number; local?: string }
export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps: ToolCall[];
  status: TurnStatus;
  commentary?: string;
  error?: string;
  /** Flagged actions waiting for (or answered by) the user, from `approval.request`. */
  approvals?: TurnApproval[];
  attachments?: TurnAttachment[];
  /** A message typed with no signal: waiting to send, being sent, or refused by the server (offline queue). */
  delivery?: "queued" | "sending" | "failed" | "blocked";
  /** When the turn started / ended (ms), for "Worked for 12s". */
  startedAt?: number;
  /** User turns: when the message was stored (ms), so a followed run never claims an earlier message with similar text. */
  sentAt?: number;
  endedAt?: number;
  /** Everything the model thought during the turn, joined (streamed live, or read from the stored messages). */
  thinking?: string;
  /** Set once thinking streams live: true while the model is thinking, false right after it stops. */
  thinkingLive?: boolean;
  /** The instance closed this turn (a restart, nothing ran, ...): shown as a Vixi notice, never the raw copy. */
  notice?: TurnNotice;
  /** A restart cut this turn off and Vixi picked it up again (the answer follows as its own turn). */
  resumed?: boolean;
  /** Set when the stop was the person's own sign-out / quit / update (web lib/chat.ts StopCause): `error` says so. */
  stopCause?: StopCause;
  /** User turns: the device id that sent it (`vixi_origin` on history, `origin_device` on run.started, or this phone). */
  fromDevice?: string;
  /** Stopped turns: why ("Stopped: <reason>"), when the record or the killed steps say. */
  stopReason?: StopReason;
  /** A failure with its own card: `context_full` (the chat no longer fits, even summarized: "Continue in a new chat"). */
  errorCode?: typeof CONTEXT_FULL;
  /** Stored before a compaction (context DESIGN UX-1): still shown, but Vixi now knows it through the summary. Read-only. */
  compacted?: boolean;
  /** The divider above this message: Vixi summarized the messages before it (`summary`: what it kept, when known), or
   *  this chat continues a full one (`continued`: its first message carried the summary). Same as web lib/chat.ts. */
  contextBefore?: ContextMark;
  /** A blocking compaction is running in this turn ("Summarizing earlier messages…", `context.compacting`). */
  compacting?: boolean;
}
export interface ContextMark { summary: string | null; fallback?: boolean; continued?: boolean }
/** `errorCode` of a turn that ended because the chat is full. */
export const CONTEXT_FULL_CODE = CONTEXT_FULL;

/** "Stopped" plus why, when known (same words as the web). */
export function stoppedLabel(r: StopReason | undefined): string {
  if (!r) return "Stopped";
  const why = r.kind === "text" ? r.text : r.kind === "user" ? "you stopped it" : r.kind === "restart" ? "Vixi restarted" : "a step was interrupted";
  return `Stopped: ${why}`;
}
/** `auto` = allowed because the chat switched to Auto while the card was open; `timer` = nobody answered, so the answer
 *  timer allowed it once (journaled `via: "timer"`): the card says so instead of reading as the person's tap. */
export type ApprovalCardState = "pending" | "sending" | "approved" | "always" | "denied" | "expired" | "auto" | "timer";
export interface TurnApproval extends ApprovalRequest {
  state: ApprovalCardState;
  /** An "approved" answer that covers the whole chat ("Allow for this chat"). */
  scope?: "session";
  /** `timer` cards: after how many seconds the timer allowed it. */
  timerAfter?: number;
}

/** Sets one approval card's state (matched by run + request id). */
export function setApproval(t: Turn, a: Pick<ApprovalRequest, "runId" | "requestId">, state: ApprovalCardState, scope?: TurnApproval["scope"], timerAfter?: number): Turn {
  if (!t.approvals) return t;
  return { ...t, approvals: t.approvals.map((x) => (x.runId === a.runId && x.requestId === a.requestId ? { ...x, state, ...(scope ? { scope } : {}), ...(timerAfter ? { timerAfter } : {}) } : x)) };
}

/** State a card ends in after the user's choice (false = it was no longer pending: 409). */
export function approvalOutcome(choice: ApprovalChoice, ok: boolean): ApprovalCardState {
  if (!ok) return "expired";
  return choice === "deny" ? "denied" : choice === "always" ? "always" : "approved";
}

/** The card after a tap (QA-012): a card answered first by the timer, Auto or another device shows that answer, not
 *  "expired"; "expired" only when nothing answered it. */
export function tappedOutcome(choice: ApprovalChoice, r: ApprovalAnswerResult): { state: ApprovalCardState; scope?: "session"; timerAfter?: number } {
  const c = r.ok ? choice : r.answered?.choice;
  if (!c) return { state: "expired" };
  const via = r.ok ? undefined : r.answered?.via;
  if (via === "timer" && c !== "deny") return { state: "timer", timerAfter: (!r.ok && r.answered?.afterS) || 20 };
  const state = via === "auto" && c !== "deny" ? "auto" : approvalOutcome(c, true);
  return c === "session" ? { state, scope: "session" } : { state };
}

let seq = 0;
export const newId = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function userTurn(text: string, attachments?: TurnAttachment[]): Turn {
  return { id: newId("u"), role: "user", text, steps: [], status: "done", ...(attachments?.length ? { attachments } : {}) };
}
export function assistantTurn(now = Date.now()): Turn {
  return { id: newId("a"), role: "assistant", text: "", steps: [], status: "streaming", startedAt: now };
}

/** The provider call id a tool event carries (when the instance forwards it): pairs started/completed exactly, even for parallel same-name calls. */
const callIdOf = (r: Record<string, unknown>) => {
  const v = r.tool_call_id ?? r.call_id ?? r.tool_id ?? r.callId;
  return typeof v === "string" && v ? v : undefined;
};
const rawOf = (e: ChatEvent) => ((e.raw && typeof e.raw === "object" ? e.raw : {}) as Record<string, unknown>);

/** Applies one streamed event to the in-flight assistant turn (immutably). */
export function applyEvent(t: Turn, e: ChatEvent, now = Date.now()): Turn {
  // Thinking is over as soon as the model says or does anything else; so is a compaction (upstream sends no done edge
  // when it gives one up), and the turn ends either way (web lib/chat.ts applyChatEvent).
  let cur = t.thinkingLive && THINKING_ENDS.has(e.type) ? { ...t, thinkingLive: false } : t;
  if (cur.compacting && (THINKING_ENDS.has(e.type) || e.type === "reasoning.delta" || e.type === "tool.progress")) cur = { ...cur, compacting: false };
  return reduce(cur, e, now);
}

const THINKING_ENDS = new Set(["assistant.delta", "assistant.completed", "tool.started", "run.completed", "run.failed", "run.cancelled"]);
/** The instance's reasoning bridge forwards every thinking delta as tool.progress with this name. */
const REASONING_TOOL = "_reasoning";

function reduce(t: Turn, e: ChatEvent, now: number): Turn {
  switch (e.type as string) {
    case "reasoning.delta":
    case "tool.progress": {
      const r = rawOf(e);
      if (e.type === "tool.progress" && r.tool_name !== REASONING_TOOL) {
        // A running tool reporting how far along it is (percent and/or a status line).
        const steps = applyToolProgress(t.steps, r);
        return steps ? { ...t, steps } : t;
      }
      if (typeof r.delta !== "string" || !r.delta) return t;
      // A new thinking step after tools or text starts a new paragraph in the same panel.
      const gap = t.thinking && t.thinkingLive === false ? "\n\n" : "";
      return { ...t, thinking: (t.thinking ?? "") + gap + r.delta, thinkingLive: true };
    }
    case "approval.request": {
      const a = approvalOf(e);
      if (!a) return t;
      const list = t.approvals ?? [];
      if (list.some((x) => x.runId === a.runId && x.requestId === a.requestId)) return t;
      return { ...t, approvals: [...list, { ...a, state: "pending" }] };
    }
    case "approval.responded": {
      // Answered on this or another device (no request id = the run's oldest open card).
      const r = rawOf(e);
      const runId = String(r.run_id ?? ""), rid = typeof r.request_id === "string" && r.request_id ? r.request_id : null;
      const hit = t.approvals?.find((x) => x.runId === runId && (x.state === "pending" || x.state === "sending") && (rid === null || x.requestId === rid));
      if (!hit) return t;
      const c = r.choice;
      const state: ApprovalCardState = r.via === "auto" && c !== "deny" ? "auto"
        : r.via === "timer" && c !== "deny" ? "timer"
        : approvalOutcome(c === "deny" || c === "always" || c === "session" ? c : "once", true);
      const after = state === "timer" ? { timerAfter: typeof r.after_s === "number" ? r.after_s : 20 } : {};
      return { ...t, approvals: t.approvals!.map((x) => (x === hit ? { ...x, state, ...after, ...(c === "session" ? { scope: "session" as const } : {}) } : x)) };
    }
    case "approval.expired": {
      // A helper stopped waiting with nobody answering (timeout, its turn ended): the card says so (web lib/chat.ts).
      const r = rawOf(e);
      const runId = String(r.run_id ?? ""), rid = typeof r.request_id === "string" ? r.request_id : "";
      const hit = rid ? t.approvals?.find((x) => x.runId === runId && x.requestId === rid && (x.state === "pending" || x.state === "sending")) : undefined;
      return hit ? { ...t, approvals: t.approvals!.map((x) => (x === hit ? { ...x, state: "expired" as const } : x)) } : t;
    }
    case "assistant.delta":
      return { ...t, text: t.text + (e as { delta: string }).delta };
    case "context.compacting": {
      // A blocking compaction started / ended inside this turn (image patch p35): the status line says so meanwhile.
      const compacting = rawOf(e).phase === "start";
      return t.compacting === compacting ? t : { ...t, compacting };
    }
    case "context.compacted":
      return t.compacting ? { ...t, compacting: false } : t;
    case "assistant.completed": {
      // Authoritative final text for this assistant message (real Hermes sends it after the deltas).
      // Not Vixi's words: no answer, upstream's "Operation interrupted" stand-in on an interrupted/restarted event, or the
      // instance's own fallback copy (that one becomes the notice a reload shows).
      const raw = rawOf(e);
      // The chat is full: the words are the failure's (run.failed follows with the card), never an answer.
      if (isContextFull(raw.code, raw.content)) return t;
      const c = replyText(raw.content, raw);
      const notice = !t.notice && !t.text ? replyNotice(raw.content) : null;
      const next = notice ? { ...t, notice } : t;
      return c && c.length >= t.text.length ? { ...next, text: c } : next;
    }
    case "assistant.commentary":
      return { ...t, commentary: (e as { text: string }).text };
    case "tool.started": {
      const name = (e as { name: string }).name;
      if (isInternalTool(name)) return t;
      const r = rawOf(e);
      const args = r.args && typeof r.args === "object" ? (r.args as Record<string, unknown>) : null;
      const callId = callIdOf(r);
      if (callId && t.steps.some((s) => s.callId === callId)) return t;   // a replayed start
      // A tool_call wrapper becomes one step per real call, all sharing the provider call id (same as web lib/chat.ts).
      const inner = expandCall(name, args);
      const preview = inner.length === 1 && typeof r.preview === "string" ? r.preview : null;
      const calls = inner.map((c): ToolCall => ({
        id: newId("t"), name: c.name, args: c.args, preview, status: "running",
        startedAt: now, endedAt: null, textOffset: t.text.length, callId,
      }));
      return { ...t, steps: [...t.steps, ...calls] };
    }
    case "tool.completed":
    case "tool.failed": {
      const name = (e as { name: string }).name;
      if (isInternalTool(name)) return t;
      let status: "done" | "failed" = e.type === "tool.completed" ? "done" : "failed";
      const r = rawOf(e);
      const error = status === "failed" ? (typeof r.error === "string" ? r.error : undefined) : undefined;
      const result = r.result !== undefined && r.result !== null ? parseToolResult(r.result) : undefined;
      // A completed call whose result says it failed (a refused write) is a failure, not a green check.
      if (status === "done" && result && isFailedResult(result)) status = "failed";
      const cid = callIdOf(r);
      const patch: Partial<ToolCall> = { status, endedAt: now, ...(error ? { error } : {}), ...(result ? { result } : {}) };
      const byId = cid ? settleCall(t.steps, cid, patch) : null;
      if (byId) return { ...t, steps: byId };
      if (name === "tool_call" && !cid) {   // no id: the earliest running group
        const first = t.steps.find((s) => s.status === "running" && !s.callId);
        if (first) return { ...t, steps: t.steps.map((s) => (s.status === "running" && !s.callId && s.startedAt === first.startedAt ? { ...s, ...patch } : s)) };
      }
      const idx = t.steps.findIndex((s) => s.name === name && s.status === "running" && (!cid || !s.callId));
      if (idx < 0) {
        const call: ToolCall = { id: newId("t"), name, args: null, preview: null, status, startedAt: now, endedAt: now, textOffset: t.text.length, error, result, callId: cid };
        return { ...t, steps: [...t.steps, call] };
      }
      return { ...t, steps: t.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)) };
    }
    case "run.completed": {
      const raw = rawOf(e);
      const said = t.text || (typeof raw.final_response === "string" ? raw.final_response : "");
      const text = replyText(said, raw);   // "(empty)", an interrupt stand-in and the instance's fallback copies are not Vixi's words
      const notice = t.notice ?? (text ? null : replyNotice(said));
      // Only this turn's part (some servers send the whole conversation here).
      const transcript = Array.isArray(raw.messages) ? currentTurn(raw.messages as SessionMessage[]) : null;
      // Stored reasoning only when nothing streamed live (older instances).
      const stored = t.thinkingLive === undefined && transcript ? thinkingFrom(transcript) : "";
      const next = { ...t, text, steps: transcript ? attachResults(t.steps, transcript) : t.steps, ...(notice ? { notice } : {}), ...(stored ? { thinking: stored } : {}) };
      // Nothing to show (no answer, no visible step, no approval): it didn't finish (the error row with Retry).
      return finish(next, !notice && (text || hasVisibleWork(next)) ? "done" : "error", now);
    }
    case "run.failed": {
      // The chat no longer fits the model, even summarized: the card offers to continue in a new chat (UX-2).
      const r = rawOf(e);
      const error = runError(e.raw);
      const cause = stopCauseOf(r.code);
      const resumable = RESUMABLE_CODES.has(typeof r.code === "string" ? r.code : "") || r.resumable === true;
      return { ...finish(t, "error", now), error, ...(resumable ? { notice: "interrupted" as const } : {}), ...(cause ? { stopCause: cause } : {}),
        ...(isContextFull(r.code, error) ? { errorCode: CONTEXT_FULL } : {}) };
    }
    case "run.cancelled":
      // A restart of Vixi (not a Stop) ended it: the same notice a reload shows (the stored boundary row), with Continue.
      if (cutByRestart(e.raw)) {
        const cause = stopCauseOf((e.raw as { stop_reason?: unknown }).stop_reason);
        return { ...finish(t, "error", now), notice: "interrupted", ...(cause ? { stopCause: cause, error: RUN_FAILED_TEXT[cause]! } : {}) };
      }
      return finish(t, "stopped", now);
    default:
      return t;
  }
}

/** Best human-readable reason from a run.failed payload (Hermes puts it in messages[].content). */
/**
 * Live results: the stored transcript of the running turn (after the last user message) can already hold tool results
 * (screenshots, stdout) before run.completed. Attaches the ones the turn doesn't have yet (same as web lib/chat.ts).
 */
export function mergeTranscript(t: Turn, history: SessionMessage[], sent?: string): Turn {
  let lastUser = -1;
  history.forEach((x, i) => { if (x.role === "user" && x.display_kind !== HIDDEN_KIND) lastUser = i; });
  // Until the instance has stored this turn's user message, the tail is the previous turn: don't merge it.
  if (sent !== undefined && (lastUser < 0 || userParts(history[lastUser]!.content).text.trim() !== sent.trim())) return t;
  const tail = history.slice(lastUser + 1);
  if (!tail.some((x) => x.role === "tool")) return t;
  const had = t.steps.filter((s) => s.result).length;
  const steps = attachResults(t.steps, tail).map((s, i) => (t.steps[i]!.status === "running" && s.status !== "running" && !s.result ? t.steps[i]! : s));
  return steps.filter((s) => s.result).length > had ? { ...t, steps } : t;
}

export type StopCause = "signed_out" | "app_quit" | "app_restarted";
const STOP_CAUSES: ReadonlySet<string> = new Set<StopCause>(["signed_out", "app_quit", "app_restarted"]);
export const stopCauseOf = (v: unknown): StopCause | undefined => (typeof v === "string" && STOP_CAUSES.has(v) ? (v as StopCause) : undefined);
/** A turn the process going away ended: Continue (resume), never "Try again". */
const RESUMABLE_CODES: ReadonlySet<string> = new Set(["instance_restarted", "interrupted", ...STOP_CAUSES]);

/** English text of the stable failure codes (`code` on run.failed). The Expo app has no message catalog: English only. */
export const RUN_FAILED_TEXT: Record<string, string> = {
  node_offline: "Your computer went offline.",
  instance_restarted: "Vixi restarted while working. Press Continue to pick up where it left off.",
  interrupted: "Vixi was interrupted before it could finish. Press Continue to pick up where it left off.",
  signed_out: "Vixi stopped because you signed out. Nothing was lost. Press Continue to pick up where it left off.",
  app_quit: "Vixi AI was closed while working. Nothing was lost. Press Continue to pick up where it left off.",
  app_restarted: "Vixi AI was updated and restarted while working. Press Continue to pick up where it left off.",
  run_lost: "Vixi lost track of this run. Try again.",
  connection_lost: "Vixi didn’t answer. The connection closed before a reply came back.",
  agent_error: "Something went wrong.",
};

/** A known `code` shows its plain text; `agent_error` and unknown codes keep the server's own words. */
export function runError(raw: unknown): string {
  const r = (raw ?? {}) as { code?: unknown; error?: unknown; message?: unknown; messages?: Array<{ content?: unknown }> };
  const server = serverError(r);
  const code = typeof r.code === "string" ? r.code : "";
  if (code in RUN_FAILED_TEXT && (code !== "agent_error" || !server)) return RUN_FAILED_TEXT[code]!;
  return server ?? "The run failed.";
}

function serverError(r: { error?: unknown; message?: unknown; messages?: Array<{ content?: unknown }> }): string | null {
  if (typeof r.error === "string" && r.error) return r.error;
  if (r.error && typeof r.error === "object" && typeof (r.error as { message?: unknown }).message === "string") return (r.error as { message: string }).message;
  if (typeof r.message === "string" && r.message) return r.message;
  const last = Array.isArray(r.messages) ? [...r.messages].reverse().find((m) => typeof m?.content === "string" && m.content) : undefined;
  return (last?.content as string | undefined) ?? null;
}

/** A stream that ended without a terminal event is never "done": the turn fails with the connection_lost text (Retry shows). */
export function lostTurn(t: Turn, now = Date.now()): Turn {
  return t.status === "streaming" ? { ...finish(t, "error", now), error: runError({ code: "connection_lost" }) } : t;
}

/** Something the turn did that the user sees besides text: a non-quiet step, an approval card (payments are a step). */
export function hasVisibleWork(t: Pick<Turn, "steps" | "approvals">): boolean {
  return !!t.approvals?.length || t.steps.some((s) => !describeTool(s.name, s.args, s.preview).quiet);
}

/** Running steps become done/failed when the run ends. */
export function settle(steps: ToolCall[], to: "done" | "failed", now = Date.now()): ToolCall[] {
  return recoverBrowserSteps(steps.some((s) => s.status === "running") ? steps.map((s) => (s.status === "running" ? { ...s, status: to, endedAt: s.endedAt ?? now } : s)) : steps);
}

export function finish(t: Turn, status: Exclude<TurnStatus, "streaming">, now = Date.now()): Turn {
  if (t.status !== "streaming") return t;
  // A card nobody answered can't be answered once the turn is over. A helper's open card is not the turn's: it still waits
  // on the helper, so it leaves this turn and the Run card's helper approvals show it, live (web lib/chat.ts, QA-012).
  const open = (a: TurnApproval) => a.state === "pending" || a.state === "sending";
  const approvals = t.approvals?.filter((a) => !(a.helper && open(a))).map((a) => (open(a) ? { ...a, state: "expired" as const } : a));
  const settled = settle(t.steps, status === "done" ? "done" : "failed", now);
  return {
    // A Stop: the killed call (it usually reported tool.failed just before) reads Stopped, not Failed.
    ...t, status, steps: status === "stopped" ? markStopped(settled, now) : settled, endedAt: t.endedAt ?? now,
    ...(approvals ? { approvals } : {}),
  };
}

/** Message content may be a string, an array of parts, or an object with text. */
export function contentText(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => contentText(p)).filter(Boolean).join("\n");
  if (typeof content === "object") {
    const o = content as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (typeof o.content === "string") return o.content;
  }
  return "";
}

const tsMs = (t: unknown) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : typeof t === "string" && t ? Date.parse(t) || null : null);

/** User text with the sidecar's <attachments> block removed, plus the files it listed (docs/FILES.md §3). */
export function userParts(content: unknown): { text: string; files: AttachmentRef[] } {
  return parseAttachments(contentText(content));
}

/**
 * Stored transcript → turns. Consecutive assistant/tool messages fold into one assistant turn: tool calls (with
 * results) in order, text joined, each call remembering where in the text it happened. Same rules as web lib/chat.ts
 * fromHistory: `runs` (the instance's recorded outcomes) say which turns were stopped or failed, an instance boundary
 * row (`turnNoticeOf`) ends the turn as a notice, the sidecar's resume prompt marks the turn before it resumed, and a
 * turn whose only reply was empty is an error turn (as it was live).
 */
export function messagesToTurns(messages: SessionMessage[], runs: RunOutcome[] = [], opts: { running?: boolean } = {}): Turn[] {
  const out: Turn[] = [];
  const owner = pairOutcomes(messages, runs);
  // Steers and out-of-band injections (QA-017): the person's Send-now words without the marker, or nothing.
  const injected = injectedUserRows(messages, "chat");
  let skipNotice = false;
  let turn: Turn | null = null;
  let transcript: SessionMessage[] = [];
  let pending: RunOutcome | null = null;
  let isLast = false;
  let emptyReply = false;
  const open = (m: SessionMessage): Turn => (turn ??= { id: String(m.id ?? newId("a")), role: "assistant", text: "", steps: [], status: "done", startedAt: tsMs(m.timestamp) ?? undefined });
  // `continues`: the turn goes on after this boundary (a Send-now said mid-turn), so it was not cut off here.
  const close = (continues = false) => {
    // A "failed" record whose error is the answer the turn stored: the turn finished (QA-016), render it as it was.
    if (pending && turn && isFalseFailure(pending, turn.text) && endedWithAnswer(transcript)) pending = null;
    const results = () => transcript.filter((x) => x.role === "tool").map((x) => contentText(x.content));
    if (turn) {
      turn.steps = attachResults(turn.steps, transcript);
      if (!pending) {
        // No recorded outcome: the transcript itself says whether a Stop cut the turn off (unanswered / cancelled calls).
        const settled = settleStored(turn.steps, { running: continues || (opts.running && isLast), endedAt: turn.endedAt, textLength: turn.text.length, transcript });
        turn.steps = settled.calls;
        if (settled.interrupted && !turn.notice) {   // a boundary the instance wrote says how it ended
          turn.status = "stopped";
          const why = stopReasonOf(null, results());
          if (why) turn.stopReason = why;
        }
      }
      const thinking = thinkingFrom(transcript);
      if (thinking) turn.thinking = thinking;
      if (!turn.notice && emptyReply && !turn.text && !hasVisibleWork(turn)) turn.status = "error";
    }
    if (pending) {
      // Stopped before anything was stored: the turn still says so under the prompt, as it did live.
      const t: Turn = turn ?? { id: newId("a"), role: "assistant", text: "", steps: [], status: "done" };
      t.steps = applyOutcome(t.steps, pending, (s) => stoppedStep(s, pending!, t.text.length));
      t.status = pending.state === "cancelled" ? (pending.by === "send_now" ? "done" : "stopped") : "error";   // Send now ended it: the answer so far stays, no "Stopped"
      if (pending.state !== "cancelled" && pending.error) t.error = pending.error;
      // The chat was full (its recorded words): the card offers to continue in a new chat, as it did live (UX-2).
      if (pending.state === "failed" && isContextFull(null, pending.error)) t.errorCode = CONTEXT_FULL;
      if (t.status === "stopped") {
        const why = stopReasonOf(pending, results());
        if (why) t.stopReason = why;
      }
      t.endedAt = pending.endedAt;
      out.push(t);
    } else if (turn && (turn.text || turn.steps.length || turn.notice || turn.status === "error")) out.push(turn);
    turn = null; transcript = []; pending = null; emptyReply = false;
  };
  // The last row the person said (a Send-now shown as theirs counts): the turn after it may still be running.
  const lastUser = messages.reduce((n, m, i) => (m.role === "user" && m.display_kind !== HIDDEN_KIND && (injected.get(i)?.show ?? "user") === "user" ? i : n), -1);
  messages.forEach((m, i) => {
    // A row the instance projects as hidden (a compaction's standalone summary, a diagnostic): never a message, never a
    // turn boundary. Its summary is the divider's (markContext).
    if (m.display_kind === HIDDEN_KIND) return;
    const notice = turnNoticeOf(m);
    if (notice && skipNotice) { skipNotice = false; return; }
    if (m.role !== "user" || !injected.has(i)) skipNotice = false;
    if (notice) {
      const t = open(m);
      t.notice = notice;
      t.status = "error";
      t.endedAt = tsMs(m.timestamp) ?? t.endedAt;
      close();
      return;
    }
    if (m.role === "user") {
      const inj = injected.get(i);
      if (inj?.show === "team") {
        // Put there by the platform, not the person (a helper's wrap-up re-sent as a turn): hidden, and the turn it opened.
        isLast = false;
        close();
        skipNotice = true;
        return;
      }
      if (inj?.show === "hidden") return;   // the person's Send-now text the next prompt repeats: the turn goes on around it
      // A Send-now shown as the person's words is said mid-turn: the run (and its outcome) goes on after it.
      const carry = inj ? pending : null;
      if (inj) pending = null;
      isLast = false;
      close(!!inj);
      if (inj) pending = carry;
      const { text: parsed, files } = userParts(inj ? inj.text : m.content);
      // The first message of a chat continued from a full one: its words, the summary it carried behind the divider.
      const cont = continuedFrom(parsed);
      // Upstream's recovery note above the first message after a cut-off turn is for the model, not the person.
      const text = stripRecoveryNote(cont ? cont.text : parsed);
      if (isResumePrompt(text)) {
        // The sidecar resumed the turn a restart cut off: that turn reads "picked this up again", the answer follows.
        const prev = out[out.length - 1];
        if (prev?.role === "assistant") Object.assign(prev, { resumed: true, notice: "interrupted", status: "done" });
        else out.push({ id: String(m.id ?? newId("a")), role: "assistant", text: "", steps: [], status: "done", notice: "interrupted", resumed: true });
        return;
      }
      if (isInternalPrompt(text)) return; // scheduled-job / delegation instructions: the answer below is what the person sees
      const sentAt = tsMs(m.timestamp);
      const origin = (m as { vixi_origin?: { deviceId?: unknown } }).vixi_origin;
      const from = origin && typeof origin.deviceId === "string" && origin.deviceId ? origin.deviceId : undefined;
      out.push({
        id: String(m.id ?? newId("u")), role: "user", text, steps: [], status: "done", ...(sentAt ? { sentAt } : {}),
        ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}),
        ...(files.length ? { attachments: files.map((f) => ({ id: f.id, name: f.name, summary: f.summary })) } : {}),
        ...(from ? { fromDevice: from } : {}),
      });
      if (!inj) pending = owner.get(i) ?? null;   // a steer starts no run of its own
      isLast = i === lastUser;
    } else if (m.role === "assistant" || m.role === "tool") {
      const t = open(m);
      transcript.push(m);
      if (m.role === "assistant") {
        const at = tsMs(m.timestamp);
        // The text of a message comes before its tool calls (it's what Vixi said before acting). "(empty)" is not text.
        const said = contentText(m.content);
        const text = isEmptyReply(said) ? "" : said;
        if (said.trim() === "(empty)" || (!said.trim() && !callsOf(m).length)) emptyReply = true;
        if (text) t.text += (t.text && !/\s$/.test(t.text) ? "\n\n" : "") + text;
        for (const c of callsOf(m)) {
          if (isInternalTool(c.name)) continue;
          t.steps.push({ id: newId("t"), name: c.name, args: c.args, preview: null, status: "running", startedAt: at, endedAt: null, textOffset: t.text.length, callId: c.callId });
        }
        if (at) t.endedAt = at;
      }
    }
    // Tool results are not shown inline; the step pill already represents the call.
  });
  close();
  return markContext(out, messages);
}

const HIDDEN_KIND = "hidden";

/**
 * UX-1 (same rule as web lib/chat.ts markContext): the messages a compaction archived (`vixi_compacted`, image patch p35)
 * stay in the chat, read-only, and one divider sits above the first message Vixi still holds as it is: the first of your
 * messages at or after the live summary carrier (`vixi_summary`, so a turn is never split from its answer), else the
 * first message after the archived ones.
 */
function markContext(out: Turn[], msgs: SessionMessage[]): Turn[] {
  const rowAt = new Map<string, number>();
  let carrier = -1, archived = false;
  let summary: { text?: unknown; fallback?: unknown } | null = null;
  msgs.forEach((m, i) => {
    if (m.id != null) rowAt.set(String(m.id), i);
    if (m.vixi_summary && typeof m.vixi_summary === "object") { carrier = i; summary = m.vixi_summary; }
    if (m.vixi_compacted === true) archived = true;
  });
  if (carrier < 0 && !archived) return out;
  const row = (u: Turn) => rowAt.get(u.id) ?? -1;
  for (const u of out) if (msgs[row(u)]?.vixi_compacted === true) u.compacted = true;
  let at = carrier < 0 ? -1 : out.findIndex((u) => u.role === "user" && row(u) >= carrier);
  if (at < 0 && carrier >= 0) at = out.findIndex((u) => row(u) >= carrier);
  if (at < 0) {
    const last = out.map((u) => !!u.compacted).lastIndexOf(true);
    at = last >= 0 && last + 1 < out.length ? last + 1 : -1;
  }
  if (at < 0 || out[at]!.contextBefore) return out;
  const kept = summary as { text?: unknown; fallback?: unknown } | null;
  const text = typeof kept?.text === "string" && kept.text.trim() ? kept.text.trim() : null;
  out[at] = { ...out[at]!, contextBefore: { summary: text, ...(kept?.fallback === true ? { fallback: true } : {}) } };
  return out;
}

/**
 * "Continue in a new chat" (UX-2, web chat.tsx continueNew): the new chat's first message carries this chat's summary
 * (or, before any summary, its last messages) and the request that did not fit. `turnId`: the failed turn. Null when
 * there is no request before it.
 */
export function continueFrom(turns: Turn[], turnId: string): { ask: string; summary: string | null; recent: string[] } | null {
  const at = turns.findIndex((t) => t.id === turnId);
  const before = turns.slice(0, at < 0 ? turns.length : at);
  const asked = [...before].reverse().find((t) => t.role === "user");
  const ask = asked?.text.trim();
  if (!ask) return null;
  const summary = [...before].reverse().find((t) => t.contextBefore?.summary)?.contextBefore?.summary ?? null;
  const recent = before.filter((t) => t.role === "user" && t !== asked && t.text).map((t) => t.text);
  return { ask, summary, recent };
}

/** Text and tool groups in the order they happened (each group = consecutive calls at the same text offset). */
export type TurnPart = { kind: "text"; text: string; key: string } | { kind: "tools"; calls: ToolCall[]; key: string };
export function turnParts(t: Pick<Turn, "text" | "steps">): TurnPart[] {
  const parts: TurnPart[] = [];
  let pos = 0;
  let group: ToolCall[] = [];
  const flushGroup = () => { if (group.length) { parts.push({ kind: "tools", calls: group, key: `g${group[0]!.id}` }); group = []; } };
  for (const c of t.steps) {
    const off = Math.min(Math.max(c.textOffset ?? 0, pos), t.text.length);
    if (off > pos && t.text.slice(pos, off).trim()) {
      flushGroup();
      parts.push({ kind: "text", text: t.text.slice(pos, off), key: `x${pos}` });
      pos = off;
    }
    group.push(c);
  }
  flushGroup();
  if (pos < t.text.length) parts.push({ kind: "text", text: t.text.slice(pos), key: `x${pos}` });
  return parts;
}

/** What the status line says while Vixi works: "Thinking…", or the running tool ("Opening google.com"). */
export function statusLine(t: Pick<Turn, "steps" | "status" | "approvals" | "text">): string | null {
  if (t.status !== "streaming") return null;
  if (t.approvals?.some((a) => a.state === "pending")) return "Waiting for you";
  const running = [...t.steps].reverse().find((s) => s.status === "running");
  if (!running) return t.text.trim() && !t.text.endsWith("\n\n") ? "Writing…" : "Thinking…";
  const d = describeTool(running.name, running.args, running.preview);
  return d.target ? `${d.running} ${d.target}` : d.running;
}

/** "Worked for 12s" footer duration (ms), or null while streaming / unknown. */
export function workedMs(t: Pick<Turn, "startedAt" | "endedAt" | "status">): number | null {
  if (t.status === "streaming" || !t.startedAt || !t.endedAt) return null;
  const ms = t.endedAt - t.startedAt;
  return ms > 0 && ms < 6 * 3600_000 ? ms : null;
}

/** Every browser call of a chat, in order (for the Browser sheet). */
export function browserCalls(turns: Turn[], isBrowser: (name: string) => boolean): ToolCall[] {
  const out: ToolCall[] = [];
  for (const t of turns) if (t.role === "assistant") for (const s of t.steps) if (isBrowser(s.name)) out.push(s);
  return out;
}

/** Orb state derived from the live turn (Home + session view). */
export type OrbState = "idle" | "listening" | "thinking" | "speaking" | "done" | "error";
export function orbFor(t: Turn | null, opts: { listening?: boolean; speaking?: boolean } = {}): OrbState {
  if (opts.listening) return "listening";
  if (opts.speaking) return "speaking";
  if (!t) return "idle";
  if (t.status === "streaming") return t.text ? "speaking" : "thinking";
  if (t.status === "error") return "error";
  if (t.status === "done") return "done";
  return "idle";
}

const sameText = (a: string, b: string) => { const x = a.trim(), y = b.trim(); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
/** Stored user text can carry injected notes, so text matches by inclusion; an attachments-only message by its files. */
const sameUser = (t: Turn, text: string, files: AttachmentRef[]) =>
  text ? sameText(t.text, text) : !!files.length && !t.text.trim() && files.every((f) => t.attachments?.some((a) => a.id === f.id));
/** Clock slack between a run's `run.started` stamp and its stored user message (same instance clock). */
const RUN_TS_SLACK_MS = 5_000;

/**
 * A followed run's `run.started` (journal replay or the `/state` seed; same rule as web lib/chat.ts alignRunStart): the
 * stored turns after that run's user message are the same turn, now rebuilt live in `liveId`, so they go (each tool call
 * shows once, with its live status). When history does not hold the run's user message yet, it is added before the live
 * turn. A stored message older than the run never counts as its message. Internal prompts (cron, delegation) get no
 * bubble, as in history. Idempotent: running it again with the same `run.started` changes nothing.
 */
export function alignRunStart(turns: Turn[], liveId: string, startedRaw: unknown): Turn[] {
  const live = turns.find((t) => t.id === liveId);
  const started = startedRaw && typeof startedRaw === "object" ? (startedRaw as { user_message?: { content?: unknown }; ts?: unknown; origin_device?: unknown }) : null;
  const um = started?.user_message;
  if (!live || !um) return turns;
  const runTs = tsMs(started.ts);
  const fresh = (at: number | undefined) => !at || !runTs || at >= runTs - RUN_TS_SLACK_MS;
  const from = typeof started.origin_device === "string" && started.origin_device ? started.origin_device : undefined;
  const rest = turns.filter((t) => t.id !== liveId);
  const { text: parsed, files } = userParts(um.content);
  const cont = continuedFrom(parsed);   // a continued chat's first message: its words (the block is the divider)
  const text = stripRecoveryNote(cont ? cont.text : parsed);
  if (isResumePrompt(text)) return [...keepThroughResumed(rest), live];
  if (isInternalPrompt(text)) {
    // History hides the prompt itself; drop the stored copy of this run's answer (it streams live now).
    let end = rest.length;
    while (runTs && end > 0 && rest[end - 1]!.role === "assistant" && rest[end - 1]!.startedAt && fresh(rest[end - 1]!.startedAt)) end--;
    return [...rest.slice(0, end), live];
  }
  if (!text && !files.length) return turns;
  let last = -1;
  rest.forEach((t, i) => { if (t.role === "user") last = i; });
  const prev = last >= 0 ? rest[last]! : null;
  if (prev && sameUser(prev, text, files) && fresh(prev.sentAt)) {
    const kept = rest.slice(0, last + 1);
    if (from && !prev.fromDevice) kept[last] = { ...prev, fromDevice: from };
    return [...kept, live];
  }
  const user: Turn = { ...userTurn(text, files.map((f) => ({ id: f.id, name: f.name, summary: f.summary }))), ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}) };
  return [...rest, from ? { ...user, fromDevice: from } : user, live];
}

/**
 * A followed resume run (Continue, or the sidecar's automatic resume; web lib/chat.ts keepThroughResumed): its prompt is
 * hidden, so the turn it picks up is the marker. Only the tail after the last user message can be that turn (an older
 * restart further up the chat is a different one): its last turn marked `resumed` / cut off, else its first assistant
 * turn (killed with no boundary row), else a new empty marker. Everything stored after the marker is this run, rebuilt
 * live, so it goes.
 */
function keepThroughResumed(rest: Turn[]): Turn[] {
  let from = 0;
  rest.forEach((t, i) => { if (t.role === "user") from = i + 1; });
  let at = -1;
  for (let i = from; i < rest.length; i++) if (rest[i]!.resumed || rest[i]!.notice === "interrupted") at = i;
  if (at < 0) at = rest.findIndex((t, i) => i >= from && t.role === "assistant");
  const base: Turn = at < 0 ? { id: newId("a"), role: "assistant", text: "", steps: [], status: "done" } : rest[at]!;
  return [...rest.slice(0, at < 0 ? rest.length : at), { ...base, resumed: true, notice: "interrupted", status: "done" }];
}

/** A terminal event of a run that a restart of the instance cut off (gateway patch p05 stamps `restarted`). */
export const cutByRestart = (raw: unknown): boolean => !!raw && typeof raw === "object" && (raw as { restarted?: unknown }).restarted === true;

/**
 * The instance holds a turn a restart cut off with no boundary row (the process was killed, so nothing settled): the
 * session state says `interrupted`, and the open last turn shows the restart notice with Continue (web markInterrupted).
 */
export function markInterrupted(turns: Turn[], reason?: unknown): Turn[] {
  const last = turns[turns.length - 1];
  if (!last) return turns;
  const cause = stopCauseOf(reason);
  const why = cause ? { stopCause: cause, error: RUN_FAILED_TEXT[cause]! } : {};
  if (last.role === "user") return [...turns, { id: newId("a"), role: "assistant", text: "", steps: [], status: "error", notice: "interrupted", ...why }];
  if (last.notice || last.resumed || last.status === "streaming") return turns;
  return [...turns.slice(0, -1), { ...last, status: "error", notice: "interrupted", steps: settle(last.steps, "failed"), ...why }];
}

/**
 * Which user turns show "From <device>" (same rule as web lib/chat.ts deviceMarks): only chats more than one device
 * wrote in, or a turn from another device. Single-device chats stay clean.
 */
export function deviceMarks(turns: Pick<Turn, "id" | "role" | "fromDevice">[], thisDevice: string | null): Set<string> {
  const devs = new Set<string>();
  for (const t of turns) if (t.role === "user" && t.fromDevice) devs.add(t.fromDevice);
  const out = new Set<string>();
  for (const t of turns) if (t.role === "user" && t.fromDevice && (devs.size > 1 || t.fromDevice !== thisDevice)) out.add(t.id);
  return out;
}

/**
 * Seed a followed run from the instance's `/state` in one update: its user bubble (`userMessage`), then the live turn
 * (same as web seedFollowedRun). Without `userMessage` only the live turn is added; the replayed `run.started` adds the
 * bubble later through the same `alignRunStart`.
 */
export function seedFollowedRun(turns: Turn[], live: Turn, st: Pick<SessionState, "userMessage"> | null | undefined): Turn[] {
  return alignRunStart([...turns.filter((t) => t.id !== live.id), live], live.id, st?.userMessage ? { user_message: st.userMessage, ts: st.userMessage.timestamp ?? undefined } : null);
}

/**
 * The stored transcript replaces the live view once a followed run is over. The instance records the run's outcome
 * about a second after it ends (`messagesToTurns(.., runs)`); until then a turn that was Stopped (or failed) keeps
 * that status from the live view instead of reading "Done".
 */
/** A step the instance recorded as killed by a Stop, drawn when the stored transcript never held its call. */
function stoppedStep(s: StoppedStep, o: RunOutcome, textOffset: number): Step {
  return { id: newId("t"), name: s.name, args: s.args ?? null, preview: s.preview ?? null, status: "failed", stopped: true, startedAt: s.startedAt ?? o.startedAt, endedAt: o.endedAt, textOffset, callId: s.callId };
}

/** The live turn's Stopped/failed steps that a stored refresh lacks (matched by call id, else name + start). */
function mergeStopped(stored: Step[], live: Step[]): Step[] {
  const has = (l: Step) => stored.some((s) => (l.callId && s.callId ? s.callId === l.callId : s.name === l.name && s.startedAt === l.startedAt));
  const extra = live.filter((l) => (l.stopped || l.status === "failed") && !has(l));
  return extra.length ? [...stored, ...extra] : stored;
}

/**
 * The stored transcript has no approval cards, so replacing the view with it dropped the answered ones (iOS QA r2: a
 * card the timer allowed vanished, leaving no trace of who decided). Carries each answered card over to the same
 * assistant turn, counted from the end (only when both lists have the same assistant turns). A card still open is not
 * carried: the run may still wait on it (an interrupted stream), and the live attach re-adds it as answerable; carried
 * as "expired" it would block that.
 */
export function carryApprovals(cur: Turn[], next: Turn[]): Turn[] {
  const a = cur.filter((t) => t.role === "assistant" && t.status !== "streaming");
  const b = next.filter((t) => t.role === "assistant");
  if (!a.some((t) => t.approvals?.length) || a.length !== b.length) return next;
  const map = new Map<Turn, Turn>();
  b.forEach((t, i) => {
    const from = a[i]!.approvals?.filter((x) => x.state !== "pending" && x.state !== "sending");
    if (!from?.length || t.approvals?.length) return;
    map.set(t, { ...t, approvals: from });
  });
  return map.size ? next.map((t) => map.get(t) ?? t) : next;
}

export function keepOutcome(turns: Turn[], fin: Turn | null): Turn[] {
  if (!fin || (fin.status !== "stopped" && fin.status !== "error")) return turns;
  const i = turns.length - 1;
  const t = turns[i];
  if (!t) return turns;
  if (t.role !== "assistant") return [...turns, fin];   // stopped before anything was stored
  if (t.notice) return turns;   // the instance's own boundary (a restart) says how it ended
  return [...turns.slice(0, i), { ...t, steps: mergeStopped(t.steps, fin.steps), status: fin.status, ...(fin.error ? { error: fin.error } : {}), ...(fin.notice ? { notice: fin.notice } : {}), endedAt: fin.endedAt ?? t.endedAt }];
}

/** The plan as it reads once the turn is over: done completes the in-progress item; stopped/error leaves nothing live. */
export function settlePlan(items: PlanItem[], turn: "streaming" | "done" | "stopped" | "error"): PlanItem[] {
  if (turn === "streaming") return items;
  const to = turn === "done" ? "completed" : "pending";
  return items.map((i) => (i.status === "in_progress" ? { ...i, status: to } : i));
}
