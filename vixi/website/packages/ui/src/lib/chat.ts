// Pure chat state logic (unit tested). Turns ChatEvents and stored messages into UI messages.
import {
  applyOutcome, applyToolProgress, approvalOf, attachResults, callsOf, currentTurn, describeTool, expandCall, isEmptyReply, isInterruptStandIn, isInternalPrompt, isInternalTool,
  endedWithAnswer, injectedUserRows, isFailedResult, isFalseFailure, isResumePrompt, markStopped, pairOutcomes, parseAttachments, parseToolResult, replyNotice, replyText, settleCall, settleStored,
  stopReasonOf, thinkingFrom, turnNoticeOf, CONTEXT_FULL, continuedFrom, isContextFull,
  type AttachmentRef, type ApprovalAnswerResult, type ApprovalChoice, type ApprovalRequest, type ChatEvent, type RunOutcome, type SessionMessage, type SessionState, type StopReason, type StoredApproval, type ToolCall, type TurnNotice,
  recoverBrowserSteps, compactionSummaryOf, splitCompaction, COMPACTION_KIND,
} from "@hermes/client";
import type { PlanId } from "@hermes/protocol";
import { uiText } from "./ui-text";

export type { ToolCall } from "@hermes/client";
/** @deprecated use ToolCall */
export type ToolStep = ToolCall;
/** An approval card: pending until the user answers, the turn ends, or it expires. `auto` = allowed because the chat
 *  switched to Auto while the card was open. */
export interface UiApproval extends ApprovalRequest {
  state: "pending" | "sending" | "approved" | "always" | "denied" | "expired" | "auto" | "timer";
  /** `timer`: nobody answered, so the answer timer allowed it once after this many seconds (journaled `via: "timer"`). */
  timerAfter?: number;
  /** How far an "approved" answer reaches: this chat ("session"), or Auto from now on ("auto"); absent = this once. */
  scope?: "session" | "auto";
  /** Where in the turn it was raised (the turn's text length and tool count then): the card stays there for good, also
   *  once the answer's words and later steps arrive under it (`approvalSlots`). Absent: after the last step group. */
  after?: { text: number; tools: number };
}
/** A file sent with a user message (chip under the bubble). `local` = object URL preview while it is fresh. */
export interface UiAttachment { id: string; name: string; summary?: string; mime?: string; size?: number; local?: string }
export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools: ToolCall[];
  status: "streaming" | "done" | "stopped" | "error";
  error?: string;
  /** Why it failed, when it is a known case with its own action: `plan_limit` (the plan's daily AI allowance is used up). */
  errorCode?: string;
  /** `plan_limit`: the plan to upgrade to (null on the top plan; absent when unknown). */
  upgradeTo?: PlanId | null;
  /** `node_offline`: the computer that went offline, when the chat page could tell which (the card names it and offers
   *  "Try again" once it is back). */
  offlineDevice?: { id: string; name: string };
  /** User messages sent from this tab: the idempotency key of the send (a retry with an unknown outcome reuses it). */
  idemKey?: string;
  /** A failed turn whose send has an unknown outcome (the connection broke; no word from the instance): Retry asks the
   *  instance what happened before it sends anything again. */
  unconfirmed?: boolean;
  approvals?: UiApproval[];
  attachments?: UiAttachment[];
  /** When the turn started / ended (ms), for "Worked for 12s". */
  startedAt?: number;
  /** Followed run: how many characters of `content` came from the journal replay on attach (shown at once, not typed again). */
  replayed?: number;
  /** User messages: when it was stored (ms), so a followed run never claims an earlier message with similar text. */
  sentAt?: number;
  endedAt?: number;
  /** Everything the model thought during the turn, joined (streamed live, or read from the stored messages). */
  thinking?: string;
  /** Set once thinking streams live: true while the model is thinking, false right after it stops. */
  thinkingLive?: boolean;
  /** The agent's todo list (plan.updated, or the last todo tool call). */
  plan?: PlanItem[];
  /** The instance closed this turn (a restart, nothing ran, ...): shown as a Vixi notice, never the raw copy. */
  notice?: TurnNotice;
  /** A restart cut this turn off and Vixi picked it up again (the answer follows as its own turn). */
  resumed?: boolean;
  /** Why the turn stopped when it was the person's own sign-out, quitting the app or an update (not a crash): the card says
   *  so in plain words (`error`) and offers Continue. */
  stopCause?: StopCause;
  /** User turns: the device id that sent it (`vixi_origin` on history, `origin_device` on run.started, or this device). */
  fromDevice?: string;
  /** A helper's transcript only: an update the lead (or the run's budget) sent this helper, shown as a small muted note,
   *  never as the person's words (`content` holds it without the protocol marker). */
  teamNote?: boolean;
  /** Stopped turns: why ("Stopped: <reason>"), when the record or the killed steps say. */
  stopReason?: StopReason;
  /** Stored before a compaction (context DESIGN UX-1): still shown, but Vixi now knows it through the summary. Read-only
   *  (no edit or branch: the instance no longer holds it as a live message). */
  compacted?: boolean;
  /** The divider above this message: Vixi summarized the messages before it (`summary`: what it kept, when known), or
   *  this chat continues a full one (`continued`, its first message carried the summary). */
  contextBefore?: ContextMark;
  /** A blocking compaction is running in this turn ("Summarizing earlier messages…", `context.compacting`). */
  compacting?: boolean;
  /** A compaction ran and finished inside this live turn: its block stays (done) where it ran until the chat reloads. */
  compactedLive?: boolean;
  /** Compactions that happened during this live turn, anchored to the text/tool position where each occurred so later text and steps appear below it in chronological order. */
  compactions?: LiveCompaction[];
  /** Narration the stream sent only as `assistant.commentary` (held back from the deltas) was added to `content`: the
   *  final `assistant.completed` text must not replace it. */
  narrated?: boolean;
}
/** `run.failed` codes (and `stop_reason` of a restart cancel) for a stop the person caused; packages/client contract, see
 *  python hermes_cloud/stop_reason.py. Each is resumable: Continue picks the turn up, nothing is re-sent. */
export type StopCause = "signed_out" | "app_quit" | "app_restarted";
const STOP_CAUSES: ReadonlySet<string> = new Set<StopCause>(["signed_out", "app_quit", "app_restarted"]);
export const stopCauseOf = (v: unknown): StopCause | undefined => (typeof v === "string" && STOP_CAUSES.has(v) ? (v as StopCause) : undefined);
/** A turn the process going away ended: Continue (resume), never "Try again", whatever the cause. */
const RESUMABLE_CODES: ReadonlySet<string> = new Set(["instance_restarted", "interrupted", ...STOP_CAUSES]);
export interface ContextMark { summary: string | null; fallback?: boolean; continued?: boolean }
export interface LiveCompaction { id: string; running: boolean; after: { text: number; tools: number } }
/** `errorCode` of a turn that ended because the chat is full: the card offers "Continue in a new chat". */
export const CONTEXT_FULL_CODE = CONTEXT_FULL;
export interface PlanItem { id?: string; content: string; status: "pending" | "in_progress" | "completed" | "cancelled" }

/** The turn's plan: the live plan.updated snapshot, else the newest todo call (args or result). */
export function planOf(m: Pick<UiMessage, "plan" | "tools">): PlanItem[] {
  if (m.plan?.length) return m.plan;
  for (let i = m.tools.length - 1; i >= 0; i--) {
    const t = m.tools[i]!;
    if (t.name !== "todo" && t.name !== "todo_list") continue;
    const j = t.result?.json as { todos?: unknown } | undefined;
    const list = normalizePlan(j?.todos ?? t.args?.todos);
    if (list.length) return list;
  }
  return [];
}
/** The plan as it reads once the turn is over: a finished turn completes the item it was working on; a stopped one leaves nothing live. */
export function settlePlan(items: PlanItem[], turn: UiMessage["status"]): PlanItem[] {
  if (turn === "streaming") return items;
  const to = turn === "done" ? "completed" : "pending";
  return items.map((i) => (i.status === "in_progress" ? { ...i, status: to } : i));
}
export function normalizePlan(v: unknown): PlanItem[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): PlanItem[] => {
    if (!x || typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    const content = typeof o.content === "string" ? o.content : typeof o.title === "string" ? o.title : "";
    const st = String(o.status ?? "pending");
    return content ? [{ id: o.id == null ? undefined : String(o.id), content, status: st === "in_progress" || st === "completed" || st === "cancelled" ? st : "pending" }] : [];
  });
}

/** Sets the state of one approval card (matched by run + request id). */
export function setApprovalState(m: UiMessage, a: Pick<ApprovalRequest, "runId" | "requestId">, state: UiApproval["state"], scope?: UiApproval["scope"],
  extra?: Pick<UiApproval, "timerAfter">): UiMessage {
  if (!m.approvals) return m;
  return { ...m, approvals: m.approvals.map((x) => (x.runId === a.runId && x.requestId === a.requestId ? { ...x, state, ...(scope ? { scope } : {}), ...extra } : x)) };
}

/** How an answer reads on the card: who answered (`via`), and what. */
function answerState(choice: unknown, via: unknown): UiApproval["state"] {
  return choice === "deny" ? "denied" : via === "auto" ? "auto" : via === "timer" ? "timer" : choice === "always" ? "always" : "approved";
}

/**
 * The card after the person answered it (`setApprovalState` arguments). `how: "auto"` = they also allowed it in Auto from now
 * on. A card that was no longer waiting shows what really happened (QA-012): the answer timer's, Auto's or another device's
 * answer; "expired" only when nothing answered it.
 */
export function answeredCard(picked: ApprovalChoice, how: "auto" | undefined, r: ApprovalAnswerResult): [UiApproval["state"], UiApproval["scope"]?, Pick<UiApproval, "timerAfter">?] {
  if (r.ok) return [answerState(picked, undefined), how === "auto" ? "auto" : picked === "session" ? "session" : undefined];
  if (!r.answered) return ["expired"];
  const state = answerState(r.answered.choice, r.answered.via);
  return [state, r.answered.choice === "session" ? "session" : undefined, state === "timer" ? { timerAfter: r.answered.afterS ?? 20 } : undefined];
}

/** Pending/sending approvals can't be answered once the turn ended. A helper's open card is not the turn's: it still waits on
 *  the helper, and the Run card shows it (live) from here on, so it leaves this bubble. */
function expireApprovals(m: UiMessage): UiMessage {
  const open = (a: UiApproval) => a.state === "pending" || a.state === "sending";
  return m.approvals?.some(open)
    ? { ...m, approvals: m.approvals.filter((a) => !(a.helper && open(a))).map((a) => (open(a) ? { ...a, state: "expired" } : a)) }
    : m;
}

let seq = 0;
export const uid = (p = "m") => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function applyChatEvent(m: UiMessage, e: ChatEvent, now = Date.now()): UiMessage {
  // `run.backgrounded` (an instance older than the 2026-11-22 safety change moved a Send-now turn to the background): there is
  // no background turn any more, so it ends this bubble like a stop (the instance's own end follows in the stored history).
  const ended = e.type === "run.completed" || e.type === "run.failed" || e.type === "run.cancelled" || e.type === "run.backgrounded";
  // Thinking is over as soon as the model says or does anything else; so is a compaction (upstream sends no done edge
  // when it gives one up, e.g. a summary that would not be shorter), and the turn ends either way.
  let cur = m.thinkingLive && THINKING_ENDS.has(e.type) ? { ...m, thinkingLive: false } : m;
  if (cur.compacting && (THINKING_ENDS.has(e.type) || e.type === "reasoning.delta" || e.type === "tool.progress")) {
    const cs = cur.compactions?.filter((c) => !c.running);
    cur = { ...cur, compacting: false, ...(cur.compactions ? { compactions: cs } : {}) };
  }
  const next = reduce(cur, e, now);
  if (!ended) return next;
  return expireApprovals({ ...next, endedAt: next.endedAt ?? now });
}

const THINKING_ENDS = new Set(["assistant.delta", "assistant.commentary", "assistant.completed", "tool.started", "run.completed", "run.failed", "run.cancelled"]);
/** The bridge (python hermes_plugin/reasoning.py) forwards every thinking delta as tool.progress with this name. */
const REASONING_TOOL = "_reasoning";

const rawOf = (e: ChatEvent) => ((e.raw && typeof e.raw === "object" ? e.raw : {}) as Record<string, unknown>);

function reduce(m: UiMessage, e: ChatEvent, now: number): UiMessage {
  switch (e.type) {
    case "approval.request": {
      const a = approvalOf(e);
      if (!a) return m;
      const list = m.approvals ?? [];
      const after = { text: m.content.length, tools: m.tools.length };
      const have = list.find((x) => x.runId === a.runId && x.requestId === a.requestId);
      // A card seeded before the journal replay reached it (unplaceApprovals): the replay puts it where it was raised.
      if (have) return have.after ? m : { ...m, approvals: list.map((x) => (x === have ? { ...x, after } : x)) };
      return { ...m, approvals: [...list, { ...a, state: "pending", after }] };
    }
    case "approval.responded": {
      // Answered on this or another device: the card shows the outcome everywhere (no request id = the oldest open one).
      const r = rawOf(e);
      const runId = String(r.run_id ?? ""), rid = typeof r.request_id === "string" && r.request_id ? r.request_id : null;
      const open = (x: UiApproval) => x.runId === runId && (x.state === "pending" || x.state === "sending");
      const hit = m.approvals?.find((x) => open(x) && (rid === null || x.requestId === rid));
      if (!hit) return m;
      const state = answerState(r.choice, r.via);
      const after = state === "timer" && typeof r.after_s === "number" ? { timerAfter: r.after_s } : {};
      return { ...m, approvals: m.approvals!.map((x) => (x === hit ? { ...x, state, ...after, ...(r.choice === "session" ? { scope: "session" as const } : {}) } : x)) };
    }
    case "approval.expired": {
      // A helper stopped waiting with nobody answering (timeout, its turn ended): the card says so on every device.
      const r = rawOf(e);
      const runId = String(r.run_id ?? ""), rid = typeof r.request_id === "string" ? r.request_id : "";
      const hit = rid ? m.approvals?.find((x) => x.runId === runId && x.requestId === rid && (x.state === "pending" || x.state === "sending")) : undefined;
      return hit ? { ...m, approvals: m.approvals!.map((x) => (x === hit ? { ...x, state: "expired" as const } : x)) } : m;
    }
    case "plan.updated": {
      const plan = normalizePlan(rawOf(e).todos);
      return plan.length ? { ...m, plan } : m;
    }
    case "reasoning.delta":
    case "tool.progress": {
      const r = rawOf(e);
      if (e.type === "tool.progress" && r.tool_name !== REASONING_TOOL) {
        // Live progress of a running call (percent + message, gateway patch p01).
        const tools = applyToolProgress(m.tools, r);
        return tools ? { ...m, tools } : m;
      }
      if (typeof r.delta !== "string" || !r.delta) return m;
      // A new thinking step after tools or text starts a new paragraph in the same panel.
      const gap = m.thinking && m.thinkingLive === false ? "\n\n" : "";
      return { ...m, thinking: (m.thinking ?? "") + gap + r.delta, thinkingLive: true };
    }
    case "assistant.delta":
      return { ...m, content: m.content + (e as { delta: string }).delta };
    case "assistant.commentary": {
      // Between-tool narration (gateway patch vixi_narration): text already streamed as deltas is in `content`; text held
      // back is added here, so the tools after it start below it (textOffset), the same as the stored transcript.
      const r = rawOf(e);
      const text = String((e as { text?: string }).text ?? r.text ?? "").trim();
      if (r.already_streamed === true || !text || m.content.includes(text)) return m;
      const sep = !m.content ? "" : m.content.endsWith("\n\n") ? "" : m.content.endsWith("\n") ? "\n" : "\n\n";
      return { ...m, content: m.content + sep + text + "\n\n", narrated: true };
    }
    case "context.compacting": {
      // A blocking compaction started / ended inside this turn (image patch p35): anchored where it occurred so later text/tools land below it.
      const compacting = rawOf(e).phase === "start";
      if (m.compacting === compacting) return m;
      const list = m.compactions ?? [];
      if (compacting) {
        const entry: LiveCompaction = { id: uid("cmp"), running: true, after: { text: m.content.length, tools: m.tools.length } };
        return { ...m, compacting: true, compactions: [...list, entry] };
      }
      const hasOpen = list.some((c) => c.running);
      const nextList = hasOpen
        ? list.map((c) => (c.running ? { ...c, running: false } : c))
        : [...list, { id: uid("cmp"), running: false, after: { text: m.content.length, tools: m.tools.length } }];
      return { ...m, compacting: false, compactedLive: true, compactions: nextList };
    }
    case "context.compacted": {
      const list = m.compactions ?? [];
      const hasOpen = list.some((c) => c.running);
      if (m.compacting || hasOpen) {
        return {
          ...m,
          compacting: false,
          compactedLive: true,
          compactions: list.map((c) => (c.running ? { ...c, running: false } : c)),
        };
      }
      // A compaction event that arrived without an earlier start edge: still anchor it where it happened.
      return {
        ...m,
        compactedLive: true,
        compactions: [...list, { id: uid("cmp"), running: false, after: { text: m.content.length, tools: m.tools.length } }],
      };
    }
    case "assistant.completed": {
      // Authoritative final text for this assistant message (real Hermes sends it after the deltas).
      // Not Vixi's words: no answer, upstream's "Operation interrupted" stand-in on an interrupted/restarted event, or the
      // instance's own fallback copy (that one becomes the notice a reload shows).
      const raw = rawOf(e);
      // The chat is full: the words are the failure's (run.failed follows with the card), never an answer.
      if (isContextFull(raw.code, raw.content)) return m;
      const c = replyText(raw.content, raw);
      const notice = !m.notice && !m.content ? replyNotice(raw.content) : null;
      const next = notice ? { ...m, notice } : m;
      // With narration in `content`, only a final text that extends it may replace it (else the narration would vanish live).
      if (m.narrated) return c && c.startsWith(m.content) ? { ...next, content: c } : next;
      return c && c.length >= m.content.length ? { ...next, content: c } : next;
    }
    case "tool.started": {
      const name = (e as { name: string }).name;
      if (isInternalTool(name)) return m;
      const r = rawOf(e);
      const args = r.args && typeof r.args === "object" ? (r.args as Record<string, unknown>) : null;
      const callId = typeof r.tool_call_id === "string" && r.tool_call_id ? r.tool_call_id : undefined;
      if (callId && m.tools.some((t) => t.callId === callId)) return m;   // a replayed start
      // A tool_call wrapper becomes one row per real call, all sharing the provider call id.
      const inner = expandCall(name, args);
      const preview = inner.length === 1 && typeof r.preview === "string" ? r.preview : null;
      const calls = inner.map((c): ToolCall => ({
        id: uid("t"), name: c.name, args: c.args, preview, status: "running",
        startedAt: now, endedAt: null, textOffset: m.content.length, ...(callId ? { callId } : {}),
      }));
      return { ...m, tools: [...m.tools, ...calls] };
    }
    case "tool.completed":
    case "tool.failed": {
      const name = (e as { name: string }).name;
      if (isInternalTool(name)) return m;
      const rec = (tools: ToolCall[]) => recoverBrowserSteps(tools);
      let status: "done" | "failed" = e.type === "tool.completed" ? "done" : "failed";
      const r = rawOf(e);
      const error = status === "failed" ? (typeof r.error === "string" ? r.error : undefined) : undefined;
      const result = r.result !== undefined && r.result !== null ? parseToolResult(r.result) : undefined;
      // A completed call whose result says it failed (a refused write) is a failure, not a green check.
      if (status === "done" && result && isFailedResult(result)) status = "failed";
      // Pair by the provider call id when the stream carries it (parallel calls of one tool; every call of a wrapped
      // tool_call), else by name; a tool_call without an id closes the earliest running group.
      const callId = typeof r.tool_call_id === "string" && r.tool_call_id ? r.tool_call_id : undefined;
      const patch: Partial<ToolCall> = { status, endedAt: now, ...(error ? { error } : {}), ...(result ? { result } : {}) };
      if (callId && m.tools.some((t) => t.callId === callId)) return { ...m, tools: rec(settleCall(m.tools, callId, patch) ?? m.tools) };
      if (name === "tool_call") {
        const first = m.tools.find((t) => t.status === "running" && !t.callId);
        if (first) return { ...m, tools: rec(m.tools.map((t) => (t.status === "running" && !t.callId && t.startedAt === first.startedAt ? { ...t, ...patch } : t))) };
      }
      const idx = m.tools.findIndex((t) => t.name === name && t.status === "running" && !(callId && t.callId));
      if (idx < 0) {
        const call: ToolCall = { id: uid("t"), name, args: null, preview: null, status, startedAt: now, endedAt: now, textOffset: m.content.length, error, result, ...(callId ? { callId } : {}) };
        return { ...m, tools: rec([...m.tools, call]) };
      }
      return { ...m, tools: rec(m.tools.map((t, i) => (i === idx ? { ...t, ...patch } : t))) };
    }
    case "run.completed": {
      const raw = rawOf(e);
      const text = m.content || (typeof raw.final_response === "string" ? raw.final_response : "");
      // No answer ("" or upstream's "(empty)" sentinel), an interrupt stand-in or an instance fallback copy is not something Vixi said.
      const content = replyText(text, raw);
      const notice = m.notice ?? (content ? null : replyNotice(text));
      // Only this turn's part (some servers send the whole conversation here).
      const transcript = Array.isArray(raw.messages) ? currentTurn(raw.messages as SessionMessage[]) : null;
      const tools = settle(transcript ? attachResults(m.tools, transcript) : m.tools, "done", now);
      // Stored reasoning only when nothing streamed live (older instances).
      const stored = m.thinkingLive === undefined && transcript ? thinkingFrom(transcript) : "";
      // A turn that ends with nothing to show (no answer, no visible step, no approval) didn't finish: the error card with Retry.
      // Exception: a turn the person cut with Send now before it said or did anything (the instance ends it with
      // `interrupted`) is not a failure; their next message answers it (live iPhone 2026-11-24: red "Something went wrong").
      const cutEmpty = !notice && !content && raw.interrupted === true && !hasVisibleWork({ ...m, tools });
      const status = cutEmpty || (!notice && (content || hasVisibleWork({ ...m, tools }))) ? "done" : "error";
      return { ...m, content, status, tools, ...(notice ? { notice } : {}), ...(stored ? { thinking: stored } : {}) };
    }
    case "run.failed": {
      const msg = runError(e.raw);
      // The plan's daily AI allowance ran out mid-turn (the instance stopped the whole chat): the server's words say why.
      const limit = (e.raw as { code?: unknown } | null)?.code === "plan_limit";
      const code = (e.raw as { code?: unknown } | null)?.code;
      // The chat no longer fits the model, even summarized: the card offers to continue in a new chat (UX-2).
      const full = isContextFull(code, msg);
      // The process went away (a crash, or the person's own sign-out / quit / update): the turn is resumable, so the card
      // offers Continue (the same notice a reload shows), and names the cause when it was the person's own doing.
      const cause = stopCauseOf(code);
      const resumable = RESUMABLE_CODES.has(typeof code === "string" ? code : "") || (e.raw as { resumable?: unknown } | null)?.resumable === true;
      // The instance may also stream the failure's words as the answer: the error card says it once, not twice.
      const echoed = !!msg && m.content.trim() === msg.trim();
      return { ...m, status: "error", error: msg, ...(echoed ? { content: "" } : {}), tools: settle(m.tools, "failed", now),
        ...(resumable ? { notice: "interrupted" as const } : {}), ...(cause ? { stopCause: cause } : {}),
        ...(limit ? { errorCode: "plan_limit" } : full ? { errorCode: CONTEXT_FULL } : code === "node_offline" ? { errorCode: "node_offline" } : {}) };
    }
    case "run.backgrounded":
      if (m.status !== "streaming") return m;   // a turn that already ended ignores a late event of the old kind
      return stopTurn(m, now);
    case "run.cancelled":
      // A restart of Vixi (not a Stop) ended it: the same notice a reload shows (the stored boundary row), with Continue.
      if (cutByRestart(e.raw)) {
        const cause = stopCauseOf((e.raw as { stop_reason?: unknown }).stop_reason);
        return { ...m, status: "error", notice: "interrupted", tools: settle(m.tools, "failed", now), endedAt: m.endedAt ?? now,
          ...(cause ? { stopCause: cause, error: uiText(`runFailed.${cause}`, RUN_FAILED_TEXT[cause]!) } : {}) };
      }
      return stopTurn(m, now);
    default:
      return m;
  }
}

/** English text of the stable failure codes (the server's `code` on run.failed); the same keys live in app.lib.runFailed. */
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

/** Best human-readable reason from a run.failed payload (Hermes puts it in messages[].content). A known `code` is
 *  shown in the user's language; `agent_error` and unknown codes keep the server's own text. */
export function runError(raw: unknown): string {
  const r = (raw ?? {}) as { code?: unknown; error?: unknown; message?: unknown; messages?: Array<{ content?: unknown }> };
  const server = serverError(r);
  const code = typeof r.code === "string" ? r.code : "";
  if (code in RUN_FAILED_TEXT && (code !== "agent_error" || !server)) return uiText(`runFailed.${code}`, RUN_FAILED_TEXT[code]!);
  // Last line of defence: a raw provider error (CLI hints, "Provider said: HTTP ...") never reaches a person, whatever the server sent.
  if (server && RAW_PROVIDER_TEXT.test(server)) return uiText("runFailed.agent_error", "Something went wrong.");
  return server ?? uiText("runFailed.agent_error", "The run failed.");
}

/** Words of upstream's developer-facing provider error copy (the server maps the known cases to plain words first). */
export const RAW_PROVIDER_TEXT = /rejected this request|hermes doctor|provider said:|start a clean session with \/new|switch models with \/model|litellm\./i;

function serverError(r: { error?: unknown; message?: unknown; messages?: Array<{ content?: unknown }> }): string | null {
  if (typeof r.error === "string" && r.error) return r.error;
  if (r.error && typeof r.error === "object" && typeof (r.error as { message?: unknown }).message === "string") return (r.error as { message: string }).message;
  if (typeof r.message === "string" && r.message) return r.message;
  const last = Array.isArray(r.messages) ? [...r.messages].reverse().find((m) => typeof m?.content === "string" && m.content) : undefined;
  return (last?.content as string | undefined) ?? null;
}

export { isInternalTool };

/** A terminal event of a run that a restart of the instance cut off (gateway patch p05 stamps `restarted`). */
export const cutByRestart = (raw: unknown): boolean => !!raw && typeof raw === "object" && (raw as { restarted?: unknown }).restarted === true;

/**
 * The instance holds a turn a restart cut off with no boundary row (the process was killed, so nothing settled): the
 * session state says `interrupted`. The open last turn then shows the restart notice with Continue, as a reload of a
 * settled one does. A turn that already has its notice, or was picked up again, stays as it is.
 */
export function markInterrupted(ms: UiMessage[], reason?: unknown): UiMessage[] {
  const last = ms[ms.length - 1];
  if (!last) return ms;
  const cause = stopCauseOf(reason);   // the state says so when it was the person's own sign-out / quit / update
  const why = cause ? { stopCause: cause, error: uiText(`runFailed.${cause}`, RUN_FAILED_TEXT[cause]!) } : {};
  if (last.role === "user") return [...ms, { id: uid("a"), role: "assistant", content: "", tools: [], status: "error", notice: "interrupted", ...why }];
  if (last.notice || last.resumed || last.status === "streaming") return ms;
  return [...ms.slice(0, -1), { ...last, status: "error", notice: "interrupted", tools: settle(last.tools, "failed"), ...why }];
}

/** Something the turn did that the user sees besides text: a non-quiet step, an approval card (payments are a step). */
export function hasVisibleWork(m: Pick<UiMessage, "tools" | "approvals">): boolean {
  return !!m.approvals?.length || m.tools.some((t) => !describeTool(t.name, t.args, t.preview).quiet);
}

/**
 * The run was stopped (its run.cancelled, or this tab's own Stop closing the stream before that arrives): open calls
 * and the call killed just before (its tool.failed lands right ahead of the cancel) read Stopped, not Failed.
 */
export function stopTurn(m: UiMessage, now = Date.now(), forSend = false): UiMessage {
  // `forSend`: Send now ended the turn for the person's next message. Its steps stay marked stopped, but the turn is not a "Stop".
  return { ...m, status: forSend ? "done" : "stopped", tools: markStopped(settle(m.tools, "failed", now), now), endedAt: m.endedAt ?? now };
}

/** Running steps become done/failed when the run ends. */
export function settle(tools: ToolCall[], to: "done" | "failed", now = Date.now()): ToolCall[] {
  return recoverBrowserSteps(tools.some((t) => t.status === "running") ? tools.map((t) => (t.status === "running" ? { ...t, status: to, endedAt: t.endedAt ?? now } : t)) : tools);
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === "string" ? p : p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : "")).join("");
  }
  if (content && typeof content === "object" && "text" in content) return String((content as { text: unknown }).text);
  return "";
}

const tsMs = (t: unknown) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : typeof t === "string" && t ? Date.parse(t) || null : null);

/** Banners the instance writes into a session as `user` messages (@hermes/client); never shown as the person's own words. */
const isInternalContent = (content: unknown): boolean => isInternalPrompt(contentText(content));

/** User text with the sidecar's <attachments> block removed, plus the files it listed (docs/FILES.md §3). */
export function userParts(content: unknown): { text: string; files: AttachmentRef[] } {
  return parseAttachments(contentText(content));
}

/**
 * Stored session messages → UI messages. Consecutive assistant/tool messages fold into one assistant turn: tool calls
 * (with results) in order, text joined, each call remembering where in the text it happened. A boundary row the
 * instance wrote (`turnNoticeOf`) ends the turn as a notice; the sidecar's resume prompt marks the turn before it resumed.
 * A turn whose only reply was empty ("(empty)") is an error turn, as it was live.
 */
export function fromHistory(msgs: SessionMessage[], runs: RunOutcome[] = [], opts: { running?: boolean; transcript?: "chat" | "helper" } = {}): UiMessage[] {
  const out: UiMessage[] = [];
  // How turns that did not complete normally ended (the transcript can't say): keyed by their user message.
  const owner = pairOutcomes(msgs, runs);
  // Steers and out-of-band injections: the person's words without the marker, a team note, or nothing (QA-017).
  const injected = injectedUserRows(msgs, opts.transcript ?? "chat");
  // A boundary row right after an injection the person never sent (a wrap-up re-sent as a turn) belongs to that turn.
  let skipNotice = false;
  let turn: UiMessage | null = null;
  // The turn starts when you sent its message (as live does), not when the first stored reply was written (QA-035).
  let sentAtMs: number | null = null;
  let transcript: SessionMessage[] = [];
  let pending: RunOutcome | null = null;
  let isLast = false;
  let emptyReply = false;
  const open = (m: SessionMessage): UiMessage => (turn ??= { id: String(m.id ?? uid()), role: "assistant", content: "", tools: [], status: "done", startedAt: sentAtMs ?? tsMs(m.timestamp) ?? undefined });
  // `continues`: the turn goes on after this boundary (a team note in a helper's transcript), so it was not cut off here.
  const close = (continues = false) => {
    // A "failed" record whose error is the answer the turn stored: the turn finished (QA-016), render it as it was.
    if (pending && turn && isFalseFailure(pending, turn.content) && endedWithAnswer(transcript)) pending = null;
    const results = () => transcript.filter((x) => x.role === "tool").map((x) => contentText(x.content));
    if (turn) {
      turn.tools = attachResults(turn.tools, transcript);
      if (!pending) {
        // No recorded outcome: the transcript itself says whether a Stop cut the turn off (unanswered / cancelled calls).
        const settled = settleStored(turn.tools, { running: continues || (opts.running && isLast), endedAt: turn.endedAt, textLength: turn.content.length, transcript });
        turn.tools = settled.calls;
        if (settled.interrupted && !turn.notice) {   // a boundary the instance wrote says how it ended
          turn.status = "stopped";
          const why = stopReasonOf(null, results());
          if (why) turn.stopReason = why;
        }
      }
      const thinking = thinkingFrom(transcript);
      if (thinking) turn.thinking = thinking;
      if (!turn.notice && emptyReply && !turn.content && !hasVisibleWork(turn)) turn.status = "error";
    }
    if (pending) {
      // Stopped before anything was stored: the turn still says so under the prompt, as it did live. Everything the
      // turn produced before the stop (text, steps, files) stays; only the killed steps are marked.
      const t: UiMessage = turn ?? { id: uid("a"), role: "assistant", content: "", tools: [], status: "done" };
      t.tools = applyOutcome(t.tools, pending, (s) => ({ id: uid("t"), name: s.name, args: s.args ?? null, preview: s.preview ?? null, status: "failed", stopped: true, startedAt: s.startedAt ?? pending!.startedAt, endedAt: pending!.endedAt, textOffset: t.content.length, callId: s.callId }));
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
    } else if (turn && (turn.content || turn.tools.length || turn.notice || turn.status === "error")) out.push(turn);
    turn = null; transcript = []; pending = null; emptyReply = false;
  };
  // The last row the person said (a Send-now shown as theirs counts): the turn after it may still be running.
  const lastUser = msgs.reduce((n, m, i) => (m.role === "user" && m.display_kind !== HIDDEN_KIND && (injected.get(i)?.show ?? "user") === "user" ? i : n), -1);
  msgs.forEach((m, i) => {
    // A row the instance projects as hidden (a compaction's standalone summary, a diagnostic): never a message, never a
    // turn boundary. Its summary is the divider's (markContext).
    if (m.display_kind === HIDDEN_KIND || m.display_kind === COMPACTION_KIND) return;
    const notice = turnNoticeOf(m);
    if (notice && skipNotice) { skipNotice = false; return; }
    if (m.role !== "user" || !injected.has(i)) skipNotice = false;
    // "Your request was not processed" right before the person's next message: Send now cut a turn that had done nothing and
    // the message came back as the next one. They moved on and it is answered below: no red "Didn't finish" card between.
    if (notice === "notRun" && !turn && msgs[i + 1]?.role === "user" && msgs[i + 1]!.display_kind !== HIDDEN_KIND) return;
    if (notice) {
      const t = open(m);
      // "This turn did not complete" right after the person's own Send-now text (an out-of-band row the turn read, then was
      // cancelled for): they ended it on purpose, so it reads Stopped, not the red "Didn't finish" card (staging b2af2d8:
      // 7 of 15 Send-now turns showed the error).
      const sentNowCut = notice === "partial" && i > 0 && msgs[i - 1]!.role === "user" && injected.get(i - 1)?.show === "user";
      // The person's own message follows the boundary at once (they steered, sent now or stopped, then wrote again): they moved on
      // on purpose, so it reads Stopped, never the red "Didn't finish" (owner 2026-11-25).
      const movedOn = notice === "partial" && msgs[i + 1]?.role === "user" && msgs[i + 1]!.display_kind !== HIDDEN_KIND && (injected.get(i + 1)?.show ?? "user") === "user";
      if (!sentNowCut && !movedOn) { t.notice = notice; t.status = "error"; } else t.status = "stopped";
      t.endedAt = tsMs(m.timestamp) ?? t.endedAt;
      close();
      return;
    }
    if (m.role === "user") {
      const inj = injected.get(i);
      if (inj && inj.show !== "user") {
        if (inj.show === "team" && opts.transcript === "helper") {
          // The lead's (or the budget's) update to this helper: a turn boundary, shown as a muted note. When the helper
          // kept working after it, the part before the note was not cut off.
          isLast = false;
          close(msgs.slice(i + 1).some((x) => x.role === "assistant" && !turnNoticeOf(x)));
          out.push({ id: String(m.id ?? uid()), role: "user", content: inj.text, tools: [], status: "done", teamNote: true });
        } else if (inj.show === "team") {
          // In the chat itself: put there by the platform, not the person. Hidden, and so is the turn it opened.
          isLast = false;
          close();
          skipNotice = true;
        }
        return;   // "hidden": the person's Send-now text the next prompt repeats; the turn goes on around it
      }
      // A Send-now shown as the person's words is said mid-turn: the turn's run (and its outcome) goes on after it, so the
      // part before it was not cut off here and a Stop or failure belongs to the part after it.
      const carry = inj ? pending : null;
      if (inj) pending = null;
      isLast = false;
      close(!!inj);
      if (inj) pending = carry;
      const said = inj ? inj.text : contentText(m.content);
      if (isResumePrompt(said)) {
        // The sidecar resumed the turn a restart cut off: that turn reads "picked this up again", the answer follows.
        const prev = out[out.length - 1];
        if (prev?.role === "assistant") Object.assign(prev, { resumed: true, notice: "interrupted", status: "done" });
        else out.push({ id: String(m.id ?? uid()), role: "assistant", content: "", tools: [], status: "done", notice: "interrupted", resumed: true });
        return;
      }
      // Text the platform injected (finished subagents, the scheduled-job instructions) is not something the person wrote.
      if (isInternalContent(m.content)) return;
      const { text: own, files } = userParts(inj ? inj.text : m.content);
      // A compaction summary folded into the person's real request (upstream merges it into the first kept row): their words
      // stay a bubble, the summary is the compaction block's (markContext).
      const parsed = inj ? own : splitCompaction(own)?.rest ?? own;
      if (!inj && !parsed.trim() && !files.length && own.trim()) return;
      // The first message of a chat continued from a full one: its words, the summary it carried behind the divider.
      const cont = continuedFrom(parsed);
      const text = cont ? cont.text : parsed;
      const sentAt = tsMs(m.timestamp);
      sentAtMs = inj ? sentAtMs : sentAt;
      const from = originDevice(m.vixi_origin);
      out.push({
        id: String(m.id ?? uid()), role: "user", content: text, tools: [], status: "done", ...(sentAt ? { sentAt } : {}),
        ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}),
        ...(files.length ? { attachments: files.map((f) => ({ id: f.id, name: f.name, summary: f.summary })) } : {}),
        ...(from ? { fromDevice: from } : {}),
      });
      if (!inj) pending = owner.get(i) ?? null;   // a steer starts no run of its own
      isLast = i === lastUser;
    } else if (m.role === "assistant" || m.role === "tool") {
      const t = open(m);
      // (rows a Send-now background turn left in chats from before 2026-11-22 are ordinary rows now: nothing runs on; its
      // empty placeholder has nothing to show)
      if (m.vixi_background_turn && m.role === "assistant" && !contentText(m.content).trim() && !callsOf(m).length) return;
      if (m.vixi_running === true) return;   // a step still running in the background turn: no result yet
      transcript.push(m);
      if (m.role === "assistant") {
        const at = tsMs(m.timestamp);
        // The text of a message comes before its tool calls (it's what Vixi said before acting). "(empty)" is not text.
        const full = contentText(m.content);
        // Notes the platform wrote into the model's history ("[Background turn …]", "[This answer is still being written …]")
        // are never the person's chat: a row holding only those is no message at all.
        // A compaction summary upstream wrote as (or folded into) an assistant row is no words of Vixi's: the block shows it.
        const raw = stripBackgroundNotes(splitCompaction(full)?.rest ?? full);
        const text = isEmptyReply(raw) || isInterruptStandIn(raw) ? "" : raw;
        if (raw !== full && !raw.trim()) return;
        if (raw.trim() === "(empty)" || (!raw.trim() && !callsOf(m).length)) emptyReply = true;
        if (text) t.content += (t.content && !/\s$/.test(t.content) ? "\n\n" : "") + text;
        for (const c of callsOf(m)) {
          if (isInternalTool(c.name)) continue;
          t.tools.push({ id: uid("t"), callId: c.callId, name: c.name, args: c.args, preview: null, status: "running", startedAt: at, endedAt: null, textOffset: t.content.length });
        }
        if (at) t.endedAt = at;
      }
    }
  });
  close();
  return markContext(out, msgs);
}

const HIDDEN_KIND = "hidden";

/**
 * The bracketed notes a Send-now background turn leaves in the model's own transcript (image patch vixi_detach.py): a
 * placeholder for the still-running answer, and the summary of how the turn ended with its later steps. The instance
 * replaces them with the turn's real rows; when it could not, they must not show up as the answer's words.
 */
const BACKGROUND_NOTE = /\[Background turn bt_\w+:[\s\S]*?(?:Full record: [^\]\n]*\]|noted at its last step\.\]|$)|\[This answer is still being written in the background[^\]]*\]/g;
export function stripBackgroundNotes(text: string): string {
  return text.includes("[Background turn bt_") || text.includes("[This answer is still being written") ? text.replace(BACKGROUND_NOTE, "").replace(/\n{3,}/g, "\n\n").trim() : text;
}

/**
 * A quiet transcript read that lands right after a turn failed (the instance stores only the request; the failure is
 * recorded a moment later): the live failure card stays under that request instead of vanishing until the next read.
 */
export function keepLiveFailure(cur: UiMessage[], next: UiMessage[]): UiMessage[] {
  const failed = cur[cur.length - 1], asked = cur[cur.length - 2], last = next[next.length - 1];
  if (failed?.role !== "assistant" || failed.status !== "error" || asked?.role !== "user" || last?.role !== "user") return next;
  return last.content === asked.content ? [...next, failed] : next;
}

/**
 * UX-1: the messages a compaction archived (`vixi_compacted`, image patch p35) stay in the chat, read-only, and one
 * divider sits above the first message Vixi still holds as it is: the first of your messages at or after the live summary
 * carrier (`vixi_summary`, so a turn is never split from its answer), else the first message after the archived ones.
 */
function markContext(out: UiMessage[], msgs: SessionMessage[]): UiMessage[] {
  const rowAt = new Map<string, number>();
  let carrier = -1, archived = false;
  let summary: { text?: unknown; fallback?: unknown } | null = null;
  msgs.forEach((m, i) => {
    if (m.id != null) rowAt.set(String(m.id), i);
    if (m.vixi_summary && typeof m.vixi_summary === "object") { carrier = i; summary = m.vixi_summary; }
    else if ((m.role === "user" || m.role === "assistant" || m.display_kind === COMPACTION_KIND) && (carrier < 0 || summary === null)) {
      // A carrier row the instance did not stamp (either role, standalone or folded into a kept row): its text holds the summary.
      const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p) => (typeof p === "string" ? p : (p as { text?: string })?.text ?? "")).join("") : "";
      const kept = m.display_kind === COMPACTION_KIND ? (splitCompaction(text)?.summary ?? (text.trim() || null)) : compactionSummaryOf(text);
      if (kept) { carrier = i; summary = { text: kept }; archived = true; }
      else if (m.display_kind === COMPACTION_KIND) { carrier = i; archived = true; }
    }
    if (m.vixi_compacted === true) archived = true;
  });
  if (carrier < 0 && !archived) return out;
  const row = (u: UiMessage) => rowAt.get(u.id) ?? -1;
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

/** Text and tool groups in the order they happened (each group = consecutive calls at the same text offset). */
/**
 * Where each approval card of a turn goes: the index of the part it follows (-1 = before every part). A card follows the
 * text written before it was raised and the step group holding the steps it had then, so the answer's words and later
 * steps land under it and it never moves; a card without `after` follows the last step group (else the end: `parts.length`).
 * Parts: the turn's text and step pieces in order (text pieces join to the shown text; others name their tool ids).
 */
/** Slot index in `parts` for anchored items (approvals, live compactions): -1 = before part 0, i = right after part i. */
export function compactionSlots(
  compactions: readonly Pick<LiveCompaction, "after">[],
  parts: readonly ({ kind: "text"; text: string } | { kind: string; ids: readonly string[] })[],
  tools: readonly Pick<ToolCall, "id">[],
): number[] {
  return approvalSlots(compactions, parts, tools);
}

export function approvalSlots(
  approvals: readonly Pick<UiApproval, "after">[], parts: readonly ({ kind: "text"; text: string } | { kind: string; ids: readonly string[] })[], tools: readonly Pick<ToolCall, "id">[],
): number[] {
  let lastTools = -1;
  parts.forEach((p, i) => { if (p.kind !== "text") lastTools = i; });
  const index = new Map(tools.map((c, i) => [c.id, i]));
  return approvals.map((a) => {
    if (!a.after) return lastTools >= 0 ? lastTools : parts.length;
    let at = -1, pos = 0;
    parts.forEach((p, i) => {
      if ("text" in p) { if (pos < a.after!.text) at = i; pos += p.text.length; }
      else if (p.ids.some((id) => (index.get(id) ?? Infinity) < a.after!.tools)) at = i;
    });
    return at;
  });
}

export type TurnPart = { kind: "text"; text: string; key: string } | { kind: "tools"; calls: ToolCall[]; key: string };
export function turnParts(m: Pick<UiMessage, "content" | "tools" | "compactions">): TurnPart[] {
  const parts: TurnPart[] = [];
  let pos = 0;
  let group: ToolCall[] = [];
  // Text pieces are keyed by their order, not their offset: when the turn finishes the stored step offsets can shift, and an
  // offset key would remount the answer (and with it any open reader or code card, losing the first click).
  let texts = 0;
  const flushGroup = () => { if (group.length) { parts.push({ kind: "tools", calls: group, key: `g${group[0]!.id}` }); group = []; } };
  const cut = (offset: number) => {
    const off = Math.min(Math.max(offset, pos), m.content.length);
    if (off > pos && m.content.slice(pos, off).trim()) {
      flushGroup();
      parts.push({ kind: "text", text: m.content.slice(pos, off), key: `x${texts++}` });
      pos = off;
    }
  };
  // Compaction text boundaries also split consecutive text so the compaction indicator stays in place between earlier
  // text and text streamed after the compaction (even when no tool call runs in between).
  const breaks = (m.compactions ?? []).map((c) => c.after.text).filter((o) => o > 0).sort((a, b) => a - b);
  let bi = 0;
  const cutBreaksUpTo = (limit: number) => {
    while (bi < breaks.length && breaks[bi]! <= limit) {
      cut(breaks[bi]!);
      bi++;
    }
  };
  m.tools.forEach((c) => {
    cutBreaksUpTo(c.textOffset);
    cut(c.textOffset);
    group.push(c);
  });
  flushGroup();
  cutBreaksUpTo(m.content.length);
  if (pos < m.content.length) parts.push({ kind: "text", text: m.content.slice(pos), key: `x${texts++}` });
  return parts;
}

/**
 * Live results: the stored transcript of the running turn (messages after the last user message) can already hold
 * tool results (screenshots, stdout) before run.completed. Attaches the ones the turn doesn't have yet.
 */
export function mergeTranscript(m: UiMessage, history: SessionMessage[], sent?: string): UiMessage {
  let lastUser = -1;
  history.forEach((x, i) => { if (x.role === "user") lastUser = i; });
  // Until the instance has stored this turn's user message, the tail is the previous turn: don't merge it.
  if (sent !== undefined && (lastUser < 0 || userParts(history[lastUser]!.content).text.trim() !== sent.trim())) return m;
  const tail = history.slice(lastUser + 1);
  const thinking = m.thinkingLive === undefined ? thinkingFrom(tail) : "";       // stored reasoning shows while the turn runs, unless it streams live
  const withThoughts = thinking && thinking !== m.thinking ? { ...m, thinking } : m;
  if (!tail.some((x) => x.role === "tool")) return withThoughts;
  const had = m.tools.filter((t) => t.result).length;
  const tools = attachResults(m.tools, tail).map((t, i) => (m.tools[i]!.status === "running" && t.status !== "running" && !t.result ? m.tools[i]! : t));
  return tools.filter((t) => t.result).length > had ? { ...withThoughts, tools } : withThoughts;
}

/** @deprecated kept for older callers: the running label of a tool. */
export function toolLabel(name: string): string {
  return describeTool(name).running;
}

/**
 * Following a run that is already going: the journal is replayed from the session start and only that run's events count
 * (`run_id` is stamped on every journaled event; unstamped ones only when newer than the hydration cursor). Replayed
 * approval requests are skipped: the open ones come from the session state, answered ones must not reappear as pending.
 */
export function isFollowedEvent(e: { type: string; raw?: unknown; seq?: number }, runId: string, replayedTo: number, seeded?: ReadonlySet<string>): boolean {
  const raw = e.raw && typeof e.raw === "object" ? (e.raw as { run_id?: unknown; seq?: unknown; request_id?: unknown }) : null;
  const rid = typeof raw?.run_id === "string" && raw.run_id ? raw.run_id : null;
  const seq = typeof e.seq === "number" ? e.seq : typeof raw?.seq === "number" ? raw.seq : null;
  if (rid ? rid !== runId : seq !== null && seq <= replayedTo) return false;
  // An ask the replay covers is not raised again; one the turn was seeded with (open from `/state`, ended from the
  // journal: `seededAsks`) comes through only to put that card where it was raised.
  if (e.type === "approval.request" && seq !== null && seq <= replayedTo) return typeof raw?.request_id === "string" && !!seeded?.has(raw.request_id);
  return true;
}

/**
 * A followed run's journal replay (events up to `replayedTo`) held back and released in one batch, so a tab opened
 * mid-run shows the text that already exists in a single update (`settled` then marks it as replayed) instead of
 * typing it out again from empty. Later events go straight through. `release()` also ends the hold (stream end, timer).
 */
export function replayGate<E extends { seq?: number; raw?: unknown }>(replayedTo: number, apply: (e: E) => void, settled: () => void) {
  let held: E[] | null = [];
  const release = () => {
    if (!held) return;
    const batch = held;
    held = null;
    for (const e of batch) apply(e);
    settled();
  };
  const seqOf = (e: E): number | null => {
    const raw = e.raw && typeof e.raw === "object" ? (e.raw as { seq?: unknown }) : null;
    return typeof e.seq === "number" ? e.seq : typeof raw?.seq === "number" ? raw.seq : null;
  };
  return {
    push(e: E) {
      if (!held) { apply(e); return; }
      held.push(e);
      const seq = seqOf(e);
      if (seq !== null && seq >= replayedTo) release();
    },
    release,
  };
}

const sameText = (a: string, b: string) => { const x = a.trim(), y = b.trim(); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
/** Stored user text can carry injected notes, so text matches by inclusion; an attachments-only message by its files. */
const sameUser = (m: UiMessage, text: string, files: AttachmentRef[]) =>
  text ? sameText(m.content, text) : !!files.length && !m.content.trim() && files.every((f) => m.attachments?.some((a) => a.id === f.id));
/** Clock slack between a run's `run.started` stamp and its stored user message (same instance clock). */
const RUN_TS_SLACK_MS = 5_000;

/**
 * The followed run's `run.started` (journal replay, or the `/state` seed): the stored history after that run's user
 * message is the same turn, now rebuilt live in `liveId`, so it is dropped (each tool call shows once, with its live
 * status). When history does not hold the run's user message yet, it is added before the live turn. A stored message
 * older than the run never counts as its message. Internal prompts (cron, delegation) get no bubble, as in history.
 * Idempotent: running it again with the same `run.started` changes nothing.
 */
export function alignRunStart(ms: UiMessage[], liveId: string, startedRaw: unknown): UiMessage[] {
  const found = ms.find((m) => m.id === liveId);
  const started = startedRaw && typeof startedRaw === "object" ? (startedRaw as { user_message?: { content?: unknown }; ts?: unknown; origin_device?: unknown }) : null;
  const um = started?.user_message;
  if (!found || !um) return ms;
  const runTs = tsMs(started.ts);
  // The turn started when the server says (run.started `ts`), not when this device began following it.
  const live = runTs ? { ...found, startedAt: runTs } : found;
  const fresh = (at: number | undefined) => !at || !runTs || at >= runTs - RUN_TS_SLACK_MS;
  const rest = ms.filter((m) => m.id !== liveId);
  const { text: parsed, files } = userParts(um.content);
  const cont = continuedFrom(parsed);   // a continued chat's first message: its words (the block is the divider)
  const text = cont ? cont.text : parsed;
  if (isResumePrompt(text)) return [...keepThroughResumed(rest), live];
  if (isInternalPrompt(text)) {
    // History hides the prompt itself; drop the stored copy of this run's answer (it streams live now).
    let end = rest.length;
    while (runTs && end > 0 && rest[end - 1]!.role === "assistant" && rest[end - 1]!.startedAt && fresh(rest[end - 1]!.startedAt)) end--;
    return [...rest.slice(0, end), live];
  }
  if (!text && !files.length) return ms.map((m) => (m.id === liveId ? live : m));
  const from = typeof started.origin_device === "string" && started.origin_device ? started.origin_device : undefined;
  let last = -1;
  rest.forEach((m, i) => { if (m.role === "user") last = i; });
  const prev = last >= 0 ? rest[last]! : null;
  if (prev && sameUser(prev, text, files) && fresh(prev.sentAt)) {
    const kept = rest.slice(0, last + 1);
    if (from && !prev.fromDevice) kept[last] = { ...prev, fromDevice: from };
    return [...kept, live];
  }
  const user: UiMessage = {
    id: uid("u"), role: "user", content: text, tools: [], status: "done",
    ...(files.length ? { attachments: files.map((f) => ({ id: f.id, name: f.name, summary: f.summary })) } : {}),
    ...(from ? { fromDevice: from } : {}), ...(runTs ? { sentAt: runTs } : {}),
    ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}),
  };
  return [...rest, user, live];
}

/**
 * A followed resume run (Continue, or the sidecar's automatic resume): its prompt is hidden, so the turn it picks up is
 * the marker. Only the tail after the last user message can be that turn (an older restart further up the chat is a
 * different one): its last turn marked `resumed` / cut off, else its first assistant turn (killed with no boundary row,
 * so nothing marked it), else a new empty marker. Everything stored after the marker is this run, rebuilt live, so it
 * goes; the marker reads "picked this up again".
 */
function keepThroughResumed(rest: UiMessage[]): UiMessage[] {
  let from = 0;
  rest.forEach((m, i) => { if (m.role === "user") from = i + 1; });
  let at = -1;
  for (let i = from; i < rest.length; i++) if (rest[i]!.resumed || rest[i]!.notice === "interrupted") at = i;
  if (at < 0) at = rest.findIndex((m, i) => i >= from && m.role === "assistant");
  const base: UiMessage = at < 0 ? { id: uid("a"), role: "assistant", content: "", tools: [], status: "done" } : rest[at]!;
  const marker = { ...base, resumed: true, notice: "interrupted" as const, status: "done" as const };
  return [...rest.slice(0, at < 0 ? rest.length : at), marker];
}

/**
 * Seed a followed run from the instance's `/state` in one update: its user bubble (`userMessage`), then the live turn.
 * Without `userMessage` (older instance, run not journaled yet) only the live turn is added; the replayed `run.started`
 * adds the bubble later through the same `alignRunStart`.
 */
export function seedFollowedRun(ms: UiMessage[], live: UiMessage, st: Pick<SessionState, "userMessage"> | null | undefined): UiMessage[] {
  return alignRunStart([...ms.filter((m) => m.id !== live.id), live], live.id, st?.userMessage ? { user_message: st.userMessage, ts: st.userMessage.timestamp ?? undefined } : null);
}

/**
 * The open cards `/state` seeded into a followed turn before its journal replay (the turn is still empty then, so each
 * would sit before all of the turn's steps, above its Run card and, on a phone, out of view). Unplaced, the replay's own
 * `approval.request` puts each card back where it was raised; one the replay never reaches follows the last steps.
 */
export function unplaceApprovals(m: UiMessage): UiMessage {
  return m.approvals?.some((a) => a.after) ? { ...m, approvals: m.approvals.map(({ after: _after, ...a }) => a) } : m;
}

/**
 * The cards a stored transcript does not carry, put back from the instance's journal (`client.sessionApprovals`): each
 * answered or expired card goes into the turn that was running when it was asked, after the steps it had by then, and
 * reads how it ended, as it did live. Open cards are left out (a followed run seeds and replays its own; a helper's ask
 * that outlived its turn is the Run card's), and so is a card the list already shows.
 */
export function withStoredApprovals(ms: UiMessage[], cards: readonly StoredApproval[]): UiMessage[] {
  const settled = cards.filter((c) => c.answer || c.expired);
  if (!settled.length) return ms;
  const key = (a: Pick<ApprovalRequest, "runId" | "requestId">) => `${a.runId}:${a.requestId}`;
  const shown = new Set(ms.flatMap((m) => (m.approvals ?? []).map(key)));
  let out: UiMessage[] | null = null;
  for (const c of settled) {
    if (shown.has(key(c.approval))) continue;
    const list: UiMessage[] = out ?? [...ms];
    // The turn that ran when it was asked: the newest turn that had started by then.
    let at = -1;
    list.forEach((m, i) => { if (m.role === "assistant" && m.startedAt !== undefined && m.startedAt <= c.at) at = i; });
    if (at < 0) continue;
    const t = list[at]!;
    const later = t.tools.findIndex((x) => x.startedAt != null && x.startedAt > c.at);
    const n = later < 0 ? t.tools.length : later;
    list[at] = { ...t, approvals: [...(t.approvals ?? []), { ...endedCard(c), after: { text: n ? t.tools[n - 1]!.textOffset : 0, tools: n } }] };
    shown.add(key(c.approval));
    out = list;
  }
  return out ?? ms;
}

/** A journaled card that ended, reading how it ended (unplaced). */
function endedCard(c: StoredApproval): UiApproval {
  const state = c.answer ? answerState(c.answer.choice, c.answer.via) : "expired";
  return {
    ...c.approval, state,
    ...(state === "timer" ? { timerAfter: c.answer?.afterS ?? 20 } : {}), ...(c.answer?.choice === "session" ? { scope: "session" as const } : {}),
  };
}

/** A card of run `runId` in the journal that has ended (answered or expired). */
const endedIn = (c: StoredApproval, runId: string) => !!c.approval.requestId && c.approval.runId === runId && !!(c.answer || c.expired);

/**
 * A followed run's live turn (a reload or another screen mid-run) seeded with its cards that already ended, from the
 * instance's journal (`client.sessionApprovals`): `/state` seeds only the open ones and the replay does not raise an
 * ask again ({@link isFollowedEvent}), so every card answered in the running turn (a helper's at any depth) was gone
 * until the turn ended. Unplaced: the replayed ask puts each where it was raised. A card the turn holds stays as it is.
 */
export function seedEndedApprovals(m: UiMessage, runId: string, cards: readonly StoredApproval[]): UiMessage {
  const have = new Set((m.approvals ?? []).map((a) => a.requestId));
  const add: UiApproval[] = [];
  for (const c of cards) if (endedIn(c, runId) && !have.has(c.approval.requestId)) { have.add(c.approval.requestId); add.push(endedCard(c)); }
  return add.length ? { ...m, approvals: [...(m.approvals ?? []), ...add] } : m;
}

/** The asks a followed turn was seeded with (open from `/state`, ended from the journal): the replay places these. */
export function seededAsks(runId: string, pending: readonly unknown[], cards: readonly StoredApproval[]): Set<string> {
  const ids = pending.map((p) => (p && typeof p === "object" ? (p as { request_id?: unknown }).request_id : null));
  return new Set([...ids.filter((x): x is string => typeof x === "string" && !!x), ...cards.filter((c) => endedIn(c, runId)).map((c) => c.approval.requestId!)]);
}

/**
 * How many of the person's messages a stored transcript holds, as a reload shows them. Rows the platform wrote are not
 * theirs: a helper's result delivered into the chat (`async_delegation_complete`, image patch p37, appended at the end of
 * the very turn that just ran), a compaction's hidden summary, a resume prompt. When a turn ends this is compared with
 * what the tab shows: more means a message from another device (load the transcript); a platform row alone must not
 * replace the live turn, whose answered cards a stored transcript does not carry.
 */
export function storedUserMessages(rows: SessionMessage[]): number {
  return fromHistory(rows).filter((m) => m.role === "user").length;
}

/**
 * Another device steered the running turn (`session.steered`, QA-168): its text is a stored user message only after the
 * turn ends, so it shows now as a user bubble at the end of the chat. Not for the steer this tab sent itself (it is in
 * its own queue), and one bubble per run + text. The caller reloads the stored transcript after the turn for the true order.
 */
export function withSteeredBubble(ms: UiMessage[], steered: { runId: string; text: string }, own: readonly { text: string }[], now: number = Date.now()): UiMessage[] {
  const text = steered.text.trim();
  if (!text || own.some((x) => x.text === text)) return ms;
  const id = `sx:${steered.runId}:${text}`;
  if (ms.some((m) => m.id === id)) return ms;
  const bubble: UiMessage = { id, role: "user", content: text, tools: [], status: "done" };
  // The steer sits where it happened (sf2, owner 2026-11-27), as the stored transcript shows it after a reload: the live
  // turn splits there. What it said and did so far becomes a finished turn above the bubble (a new id); the live turn
  // keeps its id (every stream event targets it) and goes on below the bubble with only the steps still running.
  let at = -1;
  for (let i = ms.length - 1; i >= 0; i--) if (ms[i]!.role === "assistant" && ms[i]!.status === "streaming") { at = i; break; }
  if (at < 0) return [...ms, bubble];
  const cur = ms[at]!;
  const running = cur.tools.filter((c) => c.status === "running");
  const settled = cur.tools.filter((c) => c.status !== "running");
  const live: UiMessage = { ...cur, content: "", tools: running.map((c) => ({ ...c, textOffset: 0 })), thinking: undefined, thinkingLive: undefined, approvals: undefined, compacting: undefined, compactedLive: undefined, replayed: 0 };   // startedAt kept: a reload times both parts from the request too
  if (!cur.content.trim() && !settled.length && !cur.thinking && !cur.approvals?.length) return [...ms.slice(0, at), bubble, live, ...ms.slice(at + 1)];
  const before: UiMessage = { ...cur, id: `${cur.id}:pre:${id}`, tools: settled, status: "done", endedAt: now, thinkingLive: undefined, compacting: undefined };
  return [...ms.slice(0, at), before, bubble, live, ...ms.slice(at + 1)];
}

/** `vixi_origin` of a history row (set by the instance sidecar) -> the sending device id. */
function originDevice(v: unknown): string | undefined {
  const id = v && typeof v === "object" ? (v as { deviceId?: unknown }).deviceId : undefined;
  return typeof id === "string" && id ? id : undefined;
}

/**
 * Which user messages show "From <device>": only chats that more than one device wrote in. A chat written from one device
 * stays clean on every view (live or reloaded, whatever the stored device id is), so one browser reloading its own chat
 * never gets a "From Chrome on macOS" under every message. Returns the set of message ids to mark.
 */
export function deviceMarks(ms: Pick<UiMessage, "id" | "role" | "fromDevice">[], _thisDevice?: string | null): Set<string> {
  const devs = new Set<string>();
  for (const m of ms) if (m.role === "user" && m.fromDevice) devs.add(m.fromDevice);
  const out = new Set<string>();
  if (devs.size < 2) return out;
  for (const m of ms) if (m.role === "user" && m.fromDevice) out.add(m.id);
  return out;
}
