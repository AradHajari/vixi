"use client";
// One helper's chat as the same UiMessages the main chat renders (docs/handoffs/subagent-tree/ui.md §7.4, SWARM §14.3).
// The stored transcript is read with the `after` cursor (only newer rows) and re-read every 2.5 s only as a fallback
// while the helper works and no live text flows. Between reads the store fills the gap: steps (`subagent.tool`, paired
// with `subagent.tool_done` by tool_call_id) and the text it is writing right now (`subagent.text` while watched, spliced
// with the read's `live_text` by generation and position, so opening a chat mid-reply neither drops nor repeats). The
// person's own steers show as their bubbles ("To this helper"), deduped against the transcript by their words.
// Everything that decides what shows is pure (exported, unit tested); the hook only fetches, watches and caches.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isInstanceAsleep, isInternalTool, isMemberActive, joinRuns, parseToolResult, swarmMs,
  type HermesClient, type LiveRun, type SessionMessage, type SwarmLiveEvents, type SwarmLivePos, type SwarmMemberStatus, type SwarmMessage, type SwarmStep,
  type SwarmTranscriptReply, type ToolCall, type UiSwarmMember,
} from "@hermes/client";
import { fromHistory, type UiMessage } from "../../../../lib/chat";
import { contractReply, liveReply } from "../../../../lib/swarm-ui";
import { useSwarm } from "../swarm/context";
import { keepWatching, transcriptAfter } from "./wire";

/** A message of a helper's chat. `toHelper`: the person's own steer: "sent" once the transcript has it, "pending" until then. */
export type MemberMessage = UiMessage & { toHelper?: "sent" | "pending" };
export type TranscriptState = "loading" | "ready" | "error" | "unavailable";

/** What one read of the transcript left us with (also the LRU cache entry). */
export interface TranscriptEntry {
  rows: SessionMessage[];
  /** Pass back as `after` for only newer rows; null = the instance has no cursor (every read is a full read). */
  cursor: string | null;
  /** `live_text` of the reply: what the helper was writing when it was read. */
  liveText: string;
  /** Its position (§14.3): the chars `[liveEnd - liveText.length, liveEnd)` of generation `liveGen` (null: an older instance). */
  liveGen?: number | null;
  liveEnd?: number | null;
  status: SwarmMemberStatus | null;
  source: SwarmTranscriptReply["source"] | null;
  truncated: boolean;
  /** When the reply landed (this device's clock, ms). */
  at: number;
}

/* ---------------- pure: transcript reads ---------------- */

const rowId = (r: SessionMessage) => (r.id === undefined || r.id === null ? null : String(r.id));

/**
 * Folds one reply into what we had. `after`: the cursor the request sent (null = a full read). A cursor read appends
 * only rows we do not hold yet; anything else replaces. Rows without an id get their position as one (a transcript only
 * grows), so turn and row keys stay stable from read to read and nothing re-mounts.
 */
export function mergeReply(prev: TranscriptEntry | null, reply: SwarmTranscriptReply, after: string | null, now = Date.now()): TranscriptEntry {
  const incoming = (Array.isArray(reply?.messages) ? reply.messages : []) as SessionMessage[];
  const appending = !!after && !!prev && prev.cursor === after && reply.cursor !== undefined;
  let rows: SessionMessage[];
  if (appending) {
    const seen = new Set(prev!.rows.map(rowId).filter((x): x is string => x !== null));
    const fresh = incoming.filter((r) => { const id = rowId(r); return id === null || !seen.has(id); });
    rows = fresh.length ? [...prev!.rows, ...fresh] : prev!.rows;
  } else rows = incoming;
  if (rows.some((r) => rowId(r) === null)) rows = rows.map((r, i) => (rowId(r) === null ? { ...r, id: `r${i}` } : r));
  return {
    rows,
    cursor: typeof reply.cursor === "string" && reply.cursor ? reply.cursor : appending ? prev!.cursor : null,
    liveText: typeof reply.live_text === "string" ? reply.live_text : "",
    liveGen: typeof reply.live_gen === "number" ? reply.live_gen : null,
    liveEnd: typeof reply.live_end === "number" ? reply.live_end : null,
    status: reply.status ?? prev?.status ?? null,
    source: reply.source ?? prev?.source ?? null,
    truncated: reply.truncated === true || (appending && !!prev?.truncated),
    at: now,
  };
}

/**
 * The text being written right now from two views of it: `read` (the reply's `live_text`, a snapshot at read time) and
 * `live` (the store's `subagent.text` deltas since the watch began). They overlap when the watch began before the read.
 */
export function joinLive(read: string, live: string): string {
  if (!read) return live;
  if (!live) return read;
  if (read.endsWith(live)) return read;
  if (live.startsWith(read)) return live;
  for (let k = Math.min(read.length, live.length) - 1; k > 0; k--) if (read.endsWith(live.slice(0, k))) return read + live.slice(k);
  return read + live;
}

/** The read's live text with its position (`live_gen` / `live_end`, absent on an older instance). */
export interface LiveRead { text: string; gen?: number | null; end?: number | null }
/** The store's live text (`member.liveText`) with its position (`member.livePos`, absent on an older instance). */
export interface LiveStore { text: string; pos?: SwarmLivePos | null }
/** What the chat shows as being written now: the text, its generation (null: unknown), and whether a gap waits for a re-read. */
export interface LiveShown { text: string; gen: number | null; gap: boolean }
const NO_LIVE: LiveShown = { text: "", gen: null, gap: false };

/**
 * The text being written right now from the read (`live_text`, a snapshot when read) and the store's `subagent.text`
 * deltas, by position (§14.3): the newest generation wins (a read of one the store saw end is persisted: it is in the
 * rows), and its runs join where they touch or overlap (read `[s1,e1)` + store `[s2,e2)` with s1 <= s2 <= e1 = the read's
 * text + the store's from e1): nothing doubled, nothing dropped. A gap shows what is contiguous and says `gap` (re-read
 * the transcript), except a gap the read proves lost (the server keeps nothing before its live text): then from there.
 * Without positions (an older instance): joinLive, as before.
 */
export function spliceLive(read: LiveRead | null, store: LiveStore): LiveShown {
  const pos = store.pos ?? null;
  const rText = read?.text ?? "";
  const rGen = read && typeof read.gen === "number" && typeof read.end === "number" ? read.gen : null;
  if (!pos || (pos.gen === null && !pos.tail && store.text)) {
    // The store has no positions: the read alone when the store has nothing, else the overlap join.
    return store.text || rGen === null ? { text: joinLive(rText, store.text), gen: null, gap: false } : { text: rText, gen: rGen, gap: false };
  }
  if (rGen === null && rText) return { text: joinLive(rText, store.text), gen: null, gap: false };   // a mixed pair: no positions to go by
  const readOk = rGen !== null && !(pos.closed !== null && rGen <= pos.closed);
  const gen = Math.max(readOk ? rGen! : -Infinity, pos.gen ?? -Infinity);
  if (!Number.isFinite(gen)) return NO_LIVE;
  const readRun: LiveRun | null = readOk && rGen === gen && rText ? { at: read!.end! - rText.length, text: rText } : null;
  const runs = pos.gen === gen ? [readRun, { at: pos.start, text: store.text }, pos.tail] : [readRun];
  const chains = joinRuns(runs);
  if (!chains.length) return { text: "", gen, gap: false };
  // The chain holding the read starts where the server's live text did: anything before it that does not touch it is lost.
  const k = readRun ? chains.findIndex((c) => c.at <= readRun.at && c.at + c.text.length >= readRun.at + readRun.text.length) : -1;
  const from = chains.slice(Math.max(0, k));
  return { text: from[0]!.text, gen, gap: from.length > 1 };
}

/**
 * The live text was committed (the hook holds what was shown until a read has it): it ended (a step started, or it
 * finished), or the next reply began without a step between (the store moved to a newer generation while what was shown
 * was the old one; a read that showed the newer one already has the old text in its rows).
 */
export function liveCommitted(prev: { text: string; gen: number | null }, next: { text: string; gen: number | null }, shownGen: number | null): boolean {
  if (!prev.text) return false;
  if (!next.text) return true;
  return prev.gen !== null && next.gen !== null && next.gen > prev.gen && shownGen === prev.gen;
}

/** A gap in the live text is re-read at most this often (and not sooner than this after the chat's first read). */
export const LIVE_GAP_REREAD_MS = 2000;

/**
 * Re-reads for gaps in the live text (a plain class: unit tested without React). One no-wake re-read when the store's
 * gap count grows (a gap, `dropped`, a generation whose start never came) or the splice opens a gap, at most every
 * LIVE_GAP_REREAD_MS; a gap that stays open after its re-read is not read again (the next one is). Nothing is read once
 * nothing asks any more. `update` with the member on screen (null: none, or it does not work any more).
 */
export class LiveGapReads {
  private key: string | null = null;
  private gaps = 0;
  private gap = false;
  private bumped = false;
  private open = false;
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private read: () => void, private now: () => number = Date.now) {}

  update(key: string | null, gaps: number, gap: boolean): void {
    if (key !== this.key) {
      this.stop();
      this.key = key; this.gaps = gaps; this.gap = false; this.bumped = false; this.open = false; this.last = this.now();
    }
    if (gaps > this.gaps) this.bumped = true;
    if (gap && !this.gap) this.open = true;
    if (!gap) this.open = false;
    this.gaps = gaps; this.gap = gap;
    if (!key || !(this.bumped || this.open)) { this.stop(); return; }
    if (this.timer) return;
    const go = () => { this.timer = null; this.bumped = false; this.open = false; this.last = this.now(); this.read(); };
    const wait = this.last + LIVE_GAP_REREAD_MS - this.now();
    if (wait <= 0) go(); else this.timer = setTimeout(go, wait);
  }
  stop(): void { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
}

/* ---------------- pure: what the chat shows ---------------- */

const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
/** Local echoes (negative ids) sort after real messages, in the order they were sent (the store's own rule). */
const msgOrder = (m: SwarmMessage) => (m.id < 0 ? 1e13 - m.id : m.id);
const LIVE_ID = "live";
export const isLiveId = (id: string) => id === LIVE_ID;

/** The person's steers to this member, oldest first (`run.messages` from "user", kind steer, local echoes included). */
export function steersTo(messages: readonly SwarmMessage[], memberId: string): SwarmMessage[] {
  return messages.filter((m) => m.from_id === "user" && m.kind === "steer" && m.to_id === memberId && m.body.trim()).sort((a, b) => msgOrder(a) - msgOrder(b));
}

/** Stable tool ids (fromHistory makes fresh ones per call): the provider call id, else the turn and position. */
function stableTools(m: UiMessage): UiMessage {
  if (m.role !== "assistant" || !m.tools.length) return m;
  const seen = new Set<string>();
  return {
    ...m,
    tools: m.tools.map((t, i) => {
      let id = t.callId ? `c:${t.callId}` : `${m.id}:t${i}`;
      if (seen.has(id)) id = `${id}:${i}`;
      seen.add(id);
      return id === t.id ? t : { ...t, id };
    }),
  };
}

function stepCall(s: SwarmStep, offset: number, running: boolean): ToolCall {
  const status = s.done ? (s.isError ? "failed" : "done") : running ? "running" : "done";
  return {
    id: s.callId ? `c:${s.callId}` : `s:${s.name}:${s.at}`, name: s.name, args: s.args, preview: s.preview, status,
    startedAt: s.at, endedAt: s.done ? s.at + Math.max(0, s.durationMs ?? 0) : running ? null : s.at, textOffset: offset,
    ...(s.callId ? { callId: s.callId } : {}), ...(s.done && s.result ? { result: parseToolResult(s.result) } : {}),
  };
}

const appendText = (content: string, text: string) => (!text ? content : !content ? text : content + (/\s$/.test(content) ? "" : "\n\n") + text);

/** A model reply's steps start within this long after the text written right before them (they arrive back to back). */
const REPLY_GAP_MS = 1500;
/** When the person sent steer k (ms): `steerAt[k]` (when this device saw it), else a local echo's id, else its created_at. */
function steerTime(inp: BuildInput, k: number): number {
  const at = inp.steerAt?.[k];
  if (typeof at === "number" && Number.isFinite(at)) return at;
  const s = inp.steers[k]!;
  if (s.id < 0) return -s.id;
  const c = swarmMs(s.created_at);
  return c ?? 0;
}

/** A coding agent (`coder:` id) writes its real tool rows to the transcript; the step line the instance seeds ("Writing", "Waiting for
 *  you: ...", plain words, no tool behind it) is the team row's label, so it must not also appear as a second row in its chat. */
export function coderSteps(member: { id?: string; steps?: readonly SwarmStep[] } | null | undefined): readonly SwarmStep[] {
  const steps = member?.steps ?? [];
  return member?.id?.startsWith("coder:") ? steps.filter((s) => s.args || s.callId) : steps;
}

export interface BuildInput {
  rows: SessionMessage[];
  /** The member still works (queued, running or waiting): its last turn may still be going. */
  active: boolean;
  /** It waits on something (an answer, an OK, its helpers, mail, a slot, a time): its turn shows no live line. */
  waiting: boolean;
  /** Store steps (newest last). */
  steps: readonly SwarmStep[];
  /** The text it is writing right now (after every step). */
  live: string;
  /** Text it wrote before a step started, not in the transcript yet: shown before the steps that began at or after `at`.
   * `since`: when it began writing it (ms, this device). */
  held: { text: string; at: number; since?: number } | null;
  /** When the live text began (ms, this device); unknown = now. */
  liveSince?: number;
  /** The person's steers to it (steersTo). */
  steers: readonly SwarmMessage[];
  /** When the person sent each of `steers` (ms, this device's clock; same order). Missing: a local echo's id, else created_at. */
  steerAt?: readonly number[];
  /** When the transcript was read (ms, this device), so steps after it are known not to be in it. */
  readAt: number;
  truncated?: boolean;
}

/**
 * The helper's chat: transcript turns (fromHistory, helper mode) with the store's newer steps and live text on the last
 * turn, the task split off (it is the parent's words, never the person's bubble), and the person's steers as their
 * bubbles. An active, not waiting member's last turn streams, exactly like Vixi's own live turn; a member that just got a
 * task or a note gets an empty live turn ("Thinking…") so the view always says it works.
 */
/**
 * The task as the person should read it: a helper's first message can be the run's context pack ("RUN CONTEXT (run …;
 * you are member …) Others in this run: … YOUR TASK: <task>"), which is for the helper, not for people. Keeps what
 * follows the last "YOUR TASK:" (nothing when there is none) and drops `[VIXI …]` markers. Null when nothing is left.
 */
export function cleanTask(text: string | null | undefined): string | null {
  let s = (text ?? "").trim();
  if (/^RUN CONTEXT\b/i.test(s)) {
    const i = s.toUpperCase().lastIndexOf("YOUR TASK:");
    s = i >= 0 ? s.slice(i + "YOUR TASK:".length) : "";
  }
  s = s.replace(/\[VIXI[^\]\n]*\]/gi, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return s || null;
}

// (fromHistory reads an empty last row as a turn that broke off: the helper's end line says how it ended instead.)
const isBlankTurn = (m: MemberMessage) =>
  m.role === "assistant" && (m.status === "done" || m.status === "error") && !m.content.trim() && !m.tools.length && !m.thinking?.trim()
  && !m.error && !m.notice && !m.plan?.length && !m.approvals?.length && !m.attachments?.length;

export function buildMemberMessages(inp: BuildInput): { messages: MemberMessage[]; taskText: string | null } {
  // Its contract reply ({"status":"done","summary":…}) reads as the summary (each row: turns join several rows).
  const rows = inp.rows.map((r) => {
    if (r.role !== "assistant" || typeof r.content !== "string") return r;
    const said = contractReply(r.content);
    return said === r.content ? r : { ...r, content: said };
  });
  const ui = fromHistory(rows, [], { running: inp.active, transcript: "helper" }).map(stableTools) as MemberMessage[];
  // The first plain user row is the task from the parent; later plain rows are the lead's words too (a team note).
  let taskText: string | null = null;
  const list: MemberMessage[] = [];
  for (const m of ui) {
    if (m.role === "user" && !m.teamNote) {
      if (taskText === null && !list.some((x) => x.role === "assistant")) { taskText = cleanTask(m.content) ?? ""; continue; }
      list.push({ ...m, teamNote: true });
    } else list.push(m);
  }

  // The person's steers that reached it: the team-note row with the same words becomes their bubble.
  const steerKey = (i: number) => `steer:${i}`;
  const matched = new Set<number>();
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!;
    if (m.role !== "user" || !m.teamNote) continue;
    const k = inp.steers.findIndex((s, j) => !matched.has(j) && sameWords(s.body, m.content));
    if (k < 0) continue;
    matched.add(k);
    list[i] = { ...m, id: steerKey(k), teamNote: false, toHelper: "sent" };
  }

  // Store steps the transcript does not have yet; for its calls without a result (paired by tool_call_id) the store
  // says how they stand: ended (with the result) or still running (the transcript alone reads them as done).
  const steps = inp.steps.filter((s) => !isInternalTool(s.name));
  const known = new Set<string>();
  let anyTool = false, anyId = false;
  for (const m of list) for (const t of m.tools) { anyTool = true; if (t.callId) { anyId = true; known.add(t.callId); } }
  const byCall = new Map(steps.filter((s) => s.callId).map((s) => [s.callId!, s]));
  if (byCall.size) {
    const settle = (t: ToolCall): ToolCall => {
      const s = t.callId && !t.result && !t.stopped ? byCall.get(t.callId) : undefined;
      if (!s) return t;
      if (s.done) {
        return {
          ...t, status: s.isError || t.status === "failed" ? "failed" : "done", endedAt: t.endedAt ?? s.at + Math.max(0, s.durationMs ?? 0),
          ...(s.result ? { result: parseToolResult(s.result) } : {}),
        };
      }
      return inp.active && t.status !== "running" ? { ...t, status: "running", endedAt: null } : t;
    };
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      if (m.role !== "assistant") continue;
      const tools = m.tools.map(settle);
      if (tools.some((t, j) => t !== m.tools[j])) list[i] = { ...m, tools };
    }
  }
  // Pairing works by id when the transcript carries call ids (or has no calls yet); otherwise only steps that began
  // after the read can be new. A truncated transcript never pulls in steps older than the read.
  const pairable = !anyTool || anyId;
  const fresh = steps.filter((s) => (s.callId && pairable ? !known.has(s.callId) && (!inp.truncated || s.at >= inp.readAt - 60_000) : s.at > inp.readAt));

  const live = inp.active ? liveReply(inp.live) : "";
  const held = inp.held?.text ? inp.held : null;
  const streaming = inp.active && !inp.waiting;

  // Steers the transcript does not have yet (oldest first), with when the person sent them. What the helper did after
  // it picked one up sits under that bubble, exactly where the transcript will put it once it has the steer: live order
  // is the final order, nothing jumps when it settles.
  const pending = inp.steers.map((s, k) => ({ s, k, at: steerTime(inp, k) })).filter((p) => !matched.has(p.k));
  const segOf = (start: number) => { let n = 0; for (const p of pending) if (p.at <= start) n++; return n; };

  // What it did since the read, in order (steps before the held text, the held text, steps after, the live text), each
  // with the start of the model reply it belongs to: a reply's steps go with the text written right before them and with
  // the steps started while an earlier one still ran (one batch); a step started after the others ended is a new reply.
  type Piece = { step: SwarmStep; text?: undefined } | { text: string; step?: undefined };
  const pieces: { p: Piece; seg: number }[] = [];
  let reply = -Infinity, prevStep: SwarmStep | null = null, prevText: { end: number; start: number } | null = null, seg = 0;
  const put = (p: Piece, start: number) => { seg = Math.max(seg, segOf(start)); pieces.push({ p, seg }); };
  const stepIn = (s: SwarmStep) => {
    // One batch: it started while the step before still ran. Both times are when this screen got the events (one
    // ordered stream); the server's duration added to a late start would glue the next reply onto this one.
    const batch = prevStep && (!prevStep.done || (prevStep.endAt ?? prevStep.at + Math.max(0, prevStep.durationMs ?? 0)) > s.at);
    if (prevText && s.at - prevText.end <= REPLY_GAP_MS) reply = prevText.start;
    else if (!batch) reply = s.at;
    prevStep = s; prevText = null;
    put({ step: s }, reply);
  };
  const before = held ? fresh.filter((s) => s.at < held.at) : fresh;
  const after = held ? fresh.filter((s) => s.at >= held.at) : [];
  before.forEach(stepIn);
  if (held) {
    reply = held.since ?? held.at;
    prevText = { end: held.at, start: reply }; prevStep = null;
    put({ text: held.text }, reply);
  }
  after.forEach(stepIn);
  if (live) put({ text: live }, inp.liveSince ?? Number.MAX_SAFE_INTEGER);
  const newestOpen = streaming ? [...fresh].reverse().find((s) => !s.done) : undefined;
  const fill = (turn: MemberMessage, ps: Piece[]) => {
    for (const p of ps) {
      if (p.step) turn.tools = [...turn.tools, stepCall(p.step, turn.content.length, p.step === newestOpen)];
      else turn.content = appendText(turn.content, p.text);
    }
  };
  const top = pieces.length ? pieces[pieces.length - 1]!.seg : 0;

  const tail = list.length - 1;
  const last = list[tail];
  const first = pieces.filter((x) => x.seg === 0).map((x) => x.p);
  if (first.length || (streaming && top === 0)) {
    let turn: MemberMessage;
    if (last && last.role === "assistant") turn = { ...last };
    else turn = { id: top === 0 ? LIVE_ID : `${LIVE_ID}:0`, role: "assistant", content: "", tools: [], status: "done", startedAt: inp.readAt || undefined };
    fill(turn, first);
    if (streaming && top === 0) turn.status = "streaming";
    else if (top > 0 && turn.status === "streaming") turn.status = "done";
    if (last && last.role === "assistant") list[tail] = turn;
    else if (turn.content || turn.tools.length || turn.status === "streaming") list.push(turn);
  } else if (top > 0 && last?.role === "assistant" && last.status === "streaming") {
    // Its reply goes on under a steer: the turn above it ended.
    list[tail] = { ...last, status: "done" };
  }

  // A finished turn with nothing to read (no words, steps, thinking or notes) would show only its copy button.
  for (let i = list.length - 1; i >= 0; i--) if (isBlankTurn(list[i]!)) list.splice(i, 1);

  // The pending steers as the person's bubbles, each followed by what the helper did after it picked it up.
  pending.forEach((p, i) => {
    list.push({ id: steerKey(p.k), role: "user", content: p.s.body, tools: [], status: "done", toHelper: "pending" });
    const ps = pieces.filter((x) => x.seg === i + 1).map((x) => x.p);
    if (!ps.length) return;
    const turn: MemberMessage = { id: i + 1 === top ? LIVE_ID : `${LIVE_ID}:${i + 1}`, role: "assistant", content: "", tools: [], status: "done", startedAt: p.at };
    fill(turn, ps);
    if (streaming && i + 1 === top) turn.status = "streaming";
    list.push(turn);
  });
  return { messages: list, taskText: taskText || null };
}

/**
 * Keeps the live turn's key when the transcript catches up with it: the empty live turn ("live") and the real turn that
 * replaces it share one key, so AssistantTurn is not re-mounted (no rise animation replay, no text typed again).
 */
export interface TailIds { seq: number; alias: Record<string, string>; ids: string[]; tail: string | null }
export const NO_TAIL: TailIds = { seq: 0, alias: {}, ids: [], tail: null };
export function stableTail(s: TailIds, msgs: MemberMessage[]): { messages: MemberMessage[]; state: TailIds } {
  const alias = { ...s.alias };
  let seq = s.seq;
  const realIds = msgs.filter((m) => !isLiveId(m.id)).map((m) => m.id);
  const hasLive = msgs.some((m) => isLiveId(m.id));
  if (s.tail && !hasLive) {
    // The live turn is gone: the first assistant turn we had not seen before is what it became.
    const had = new Set(s.ids);
    const next = msgs.find((m) => m.role === "assistant" && !had.has(m.id) && !alias[m.id]);
    if (next) alias[next.id] = s.tail;
    seq++;
  }
  const tail = hasLive ? s.tail ?? `live${seq}` : null;
  const out = msgs.map((m) => (isLiveId(m.id) ? { ...m, id: tail! } : alias[m.id] ? { ...m, id: alias[m.id]! } : m));
  return { messages: out, state: { seq, alias, ids: realIds, tail } };
}

/* ---------------- the cache (back and forth between helpers is instant) ---------------- */

const CACHE_MAX = 10;
const caches = new WeakMap<object, Map<string, TranscriptEntry>>();
function cacheOf(client: object): Map<string, TranscriptEntry> {
  let c = caches.get(client);
  if (!c) { c = new Map(); caches.set(client, c); }
  return c;
}
export function cacheGet(client: object | null, key: string | null): TranscriptEntry | null {
  if (!client || !key) return null;
  const c = cacheOf(client);
  const e = c.get(key);
  if (e) { c.delete(key); c.set(key, e); }
  return e ?? null;
}
export function cachePut(client: object, key: string, e: TranscriptEntry): void {
  const c = cacheOf(client);
  c.delete(key);
  c.set(key, e);
  while (c.size > CACHE_MAX) c.delete(c.keys().next().value!);
}

/* ---------------- reads: when, and one at a time ---------------- */

/**
 * Whether the fallback poll runs: only while the helper really works (running, waiting on nothing). A queued or waiting
 * helper writes nothing (wake_me, mail, its children, a slot): its change comes as a `swarm.run` event. `ended`: a read
 * newer than the store's status said it ended (its `subagent.complete` frame was lost).
 */
export function transcriptPolls(member: Pick<UiSwarmMember, "status" | "waitingOn"> | undefined, ended: boolean): boolean {
  return !!member && member.status === "running" && !member.waitingOn && !ended;
}

/** An asleep instance is tried again this often only when no signal will say it runs (no events, or no tunnel yet). */
export const TRANSCRIPT_ASLEEP_RETRY_MS = 60_000;

/**
 * The hook's transcript reads (a plain class: unit tested without React).
 * - One read in flight per member. A read asked for meanwhile (the final read after `subagent.complete`, the held text)
 *   runs right after it: never dropped.
 * - A member's first read may wake the instance (the person opened its chat); every later one (poll, held text, the
 *   final read) is passive (no-wake, §14.2). An `asleep` answer pauses reads until the account socket reopens or the
 *   instance reports running (without `events`, or while it is reported running with no tunnel yet: a minute).
 * `exec` does one read and rejects with its error; `key` is the member on screen now.
 */
export class TranscriptReads {
  private inflight: string | null = null;
  private again: string | null = null;
  private woke: string | null = null;
  private paused: string | null = null;
  private offResume: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private exec: (key: string, noWake: boolean) => Promise<unknown> | null,
    private key: () => string | null,
    private events: () => SwarmLiveEvents | null | undefined = () => null,
  ) {}

  /** Reads member `k` now (or right after the read in flight). `wake`: the person asked (Retry): may wake, ends a pause. */
  read(k: string | null, opts: { wake?: boolean } = {}): void {
    if (!k) return;
    if (this.inflight === k) { this.again = k; return; }
    if (this.paused && (this.paused !== k || opts.wake)) this.resumeOff();
    if (this.paused === k) return;   // asleep: the resume reads
    const noWake = this.woke === k && !opts.wake;
    const p = this.exec(k, noWake);
    if (!p) return;
    this.woke = k;
    this.inflight = k;
    void p.then(() => undefined, (e: unknown) => { if (isInstanceAsleep(e) && this.key() === k) this.pause(k); })
      .finally(() => {
        if (this.inflight === k) this.inflight = null;
        if (this.again !== k) return;
        this.again = null;
        if (this.key() === k) this.read(k);
      });
  }
  /** Reads are paused (the instance sleeps) for this member. */
  isPaused(k: string | null): boolean { return !!k && this.paused === k; }
  /** The hook unmounted: no resume listener or timer is left behind. */
  stop(): void { this.resumeOff(); this.again = null; }

  private pause(k: string) {
    this.resumeOff();
    this.paused = k;
    const resume = () => {
      if (this.paused !== k) return;
      this.resumeOff();
      if (this.key() === k) this.read(k);
    };
    const ev = this.events();
    if (!ev) { this.timer = setTimeout(resume, TRANSCRIPT_ASLEEP_RETRY_MS); return; }
    const offs = [ev.onSocket("open", resume), ev.onSocket("instance", ({ status }) => { if (status === "running") resume(); })];
    this.offResume = () => { for (const off of offs) off(); };
    if (ev.instanceStatus === "running") this.timer = setTimeout(resume, TRANSCRIPT_ASLEEP_RETRY_MS);
  }
  private resumeOff() {
    this.paused = null;
    this.offResume?.();
    this.offResume = null;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
}

/* ---------------- the hook ---------------- */

export const TRANSCRIPT_FALLBACK_MS = 2500;
/** Live text that has not changed for this long no longer counts as flowing (a dropped socket): the poll resumes. */
const LIVE_STALE_MS = 5000;

export interface MemberTranscript {
  messages: MemberMessage[];
  state: TranscriptState;
  retry: () => void;
  /** The text it is writing right now ("" when none). Already on the last turn of `messages`. */
  liveText: string;
  /** The task from its parent (the transcript's first row), else null (not read yet, or cut off by a long transcript). */
  taskText: string | null;
}

/** One transcript read: `after` = the cursor of the copy in hand; `noWake` for every read after the first (§14.2). */
type Load = (after: string | null, opts?: { noWake?: boolean }) => Promise<SwarmTranscriptReply>;

/** How long a hidden page keeps its helper watch (a quick tab or app switch keeps the live text going). */
export const WATCH_HIDDEN_GRACE_MS = 10_000;
/**
 * Calls `onChange(shown)` as the page is shown or hidden: shown at once, hidden only after it stayed hidden `graceMs`.
 * "prerender" (and no document) counts as shown. Returns the unsubscribe (pure enough to test with a fake document).
 */
export function watchPageShown(doc: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> | undefined,
  onChange: (shown: boolean) => void, graceMs = WATCH_HIDDEN_GRACE_MS): () => void {
  if (!doc) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    if (doc.visibilityState !== "hidden") { onChange(true); return; }
    timer = setTimeout(() => onChange(false), graceMs);
  };
  doc.addEventListener("visibilitychange", check);
  check();
  return () => { clearTimeout(timer); doc.removeEventListener("visibilitychange", check); };
}
function usePageShown(): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => watchPageShown(typeof document === "undefined" ? undefined : document, setShown), []);
  return shown;
}

/**
 * `active`: the helper still works (polls, watches). `watch`: starts live text for it and returns the stop function
 * (defaults to useSwarm().actions.watch, else keepWatching). `load`: overrides the transcript read (fixtures, tests).
 */
export function useMemberTranscript({ client, runId, memberId, active, watch, load }: {
  client: HermesClient | null; runId: string | null; memberId: string | null; active: boolean;
  watch?: ((runId: string, memberId: string) => () => void) | null; load?: Load;
}): MemberTranscript {
  const { state: swarm, actions } = useSwarm();
  const key = runId && memberId ? `${runId}:${memberId}` : null;
  const run = runId ? swarm.runs[runId] : undefined;
  const member = run && memberId ? run.members[memberId] : undefined;
  const status = member?.status;
  const storeLive = member && isMemberActive(member.status) ? member.liveText ?? "" : "";
  const storePos = member && isMemberActive(member.status) ? member.livePos ?? null : null;
  const storeGen = storePos?.gen ?? null;

  // Per member: the last read, the view state, the text held between "a step started" and the next read.
  const [slot, setSlot] = useState<{ key: string | null; entry: TranscriptEntry | null; state: TranscriptState }>(() => {
    const e = cacheGet(client, key);
    return { key, entry: e, state: e ? "ready" : key ? "loading" : "unavailable" };
  });
  const cur = slot.key === key ? slot : (() => { const e = cacheGet(client, key); return { key, entry: e, state: (e ? "ready" : key ? "loading" : "unavailable") as TranscriptState }; })();
  if (cur !== slot) setSlot(cur);
  const entryRef = useRef(cur.entry);
  entryRef.current = cur.entry;
  const keyRef = useRef(key);
  keyRef.current = key;
  const [held, setHeld] = useState<{ key: string | null; text: string; at: number; since: number } | null>(null);
  const heldRef = useRef(held);
  heldRef.current = held;

  const loader = useRef<Load | null>(null);
  loader.current = load ?? (client && runId && memberId ? (after, o) => transcriptAfter(client, runId, memberId, after, o) : null);

  const clientRef = useRef(client);
  clientRef.current = client;
  const [reads] = useState(() => new TranscriptReads((k, noWake) => {
    const f = loader.current;
    if (!f) return null;
    const c = clientRef.current;
    const prev = entryRef.current;
    const after = prev?.cursor ?? null;
    const started = Date.now();
    return f(after, noWake ? { noWake: true } : undefined).then((reply) => {
      // A reply for another member, or for a copy that changed meanwhile (switched away and back): drop it.
      if (keyRef.current !== k || entryRef.current !== prev) return;
      const next = mergeReply(prev, reply, after);
      if (c) cachePut(c, k, next);
      entryRef.current = next;
      setSlot({ key: k, entry: next, state: "ready" });
      // The text held since a step started is in this read now.
      const h = heldRef.current;
      if (h && h.key === k && started >= h.at) setHeld(null);
    }, (e: unknown) => {
      if (isInstanceAsleep(e)) throw e;   // the reads pause until the instance runs (what is shown stays)
      if (keyRef.current !== k) return;
      const code = (e as { status?: number } | null)?.status;
      if (code === 404) setSlot({ key: k, entry: entryRef.current, state: "unavailable" });
      else if (!entryRef.current) setSlot({ key: k, entry: null, state: "error" });
    });
  }, () => keyRef.current, () => clientRef.current?.events));
  useEffect(() => () => reads.stop(), [reads]);
  const read = useCallback(() => reads.read(keyRef.current), [reads]);

  // First read (and a fresh one over the cached copy) whenever the member changes.
  useEffect(() => { if (key) read(); }, [key, read]);
  // A read newer than the store's last status change that says it ended (its subagent.complete frame was lost) wins.
  const statusAt = useRef({ key, status, at: Date.now() });
  if (statusAt.current.key !== key || statusAt.current.status !== status) statusAt.current = { key, status, at: Date.now() };
  const ended = !!cur.entry?.status && !isMemberActive(cur.entry.status) && cur.entry.at >= statusAt.current.at;
  // A helper the server no longer has (404) is never watched or polled, whatever the caller thinks.
  const on = active && !ended && cur.state !== "unavailable";
  // The fallback poll: only while it really works (running, waiting on nothing).
  const polls = on && transcriptPolls(member, ended);

  // Live text: watch while the chat is open, the page is shown and the helper works. A hidden tab or a backgrounded app
  // releases this screen's lease (after a short grace, so a quick tab switch keeps it): the instance stops relaying text
  // nobody sees; showing it again watches again and the generation splice fills what was missed.
  const pageShown = usePageShown();
  const watchFn = watch ?? actions?.watch ?? (client ? (r: string, m: string) => keepWatching(client, r, m) : null);
  const watchRef = useRef(watchFn);
  watchRef.current = watchFn;
  useEffect(() => {
    if (!on || !pageShown || !runId || !memberId || !watchRef.current) return;
    return watchRef.current(runId, memberId);
  }, [on, pageShown, runId, memberId]);

  // A step started (or it finished, or the next reply began): what it was writing is committed. Hold it on screen until
  // the next read has it.
  const lastLive = useRef({ key, text: storeLive, gen: storeGen, at: Date.now() });
  const shownLive = useRef<{ text: string; gen: number | null }>({ text: "", gen: null });
  // When the store's live text began (`since`; 0 = none now) and when the text before it began (`prev`, for `held`).
  const liveSince = useRef<{ key: string | null; since: number; prev: number; gen: number | null }>({ key, since: 0, prev: 0, gen: storeGen });
  {
    const ls = liveSince.current;
    const now = Date.now();
    if (ls.key !== key) liveSince.current = { key, since: storeLive ? now : 0, prev: 0, gen: storeGen };
    else if (storeLive && ls.since && storeGen !== null && ls.gen !== null && storeGen > ls.gen) liveSince.current = { key, since: now, prev: ls.since, gen: storeGen };
    else if (storeLive && !ls.since) liveSince.current = { key, since: now, prev: ls.prev, gen: storeGen };
    else if (!storeLive && ls.since) liveSince.current = { key, since: 0, prev: ls.since, gen: storeGen };
    else if (ls.gen !== storeGen) liveSince.current = { ...ls, gen: storeGen };
  }
  const sentAt = useRef(new Map<string, number>());
  useEffect(() => {
    const l = lastLive.current;
    if (l.key !== key) { lastLive.current = { key, text: storeLive, gen: storeGen, at: Date.now() }; return; }
    if (storeLive === l.text && storeGen === l.gen) return;
    if (liveCommitted(l, { text: storeLive, gen: storeGen }, shownLive.current.gen)) {
      setHeld({ key, text: shownLive.current.text || l.text, at: Date.now(), since: liveSince.current.prev || Date.now() });
      read();
    }
    lastLive.current = { key, text: storeLive, gen: storeGen, at: Date.now() };
  }, [storeLive, storeGen, key, read]);

  // Finished (or stopped): one last read for the final turn and result.
  const lastStatus = useRef(status);
  useEffect(() => {
    if (lastStatus.current && status && lastStatus.current !== status && !isMemberActive(status)) read();
    lastStatus.current = status;
  }, [status, read]);

  // Fallback poll: only while it runs and no live text flows (the store's steps fill the gap between reads), never while
  // the instance sleeps (reads are paused until it runs again).
  useEffect(() => {
    if (!polls || !key) return;
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const l = lastLive.current;
      if (l.text && Date.now() - l.at < LIVE_STALE_MS) return;
      if (reads.isPaused(key)) return;
      read();
    }, TRANSCRIPT_FALLBACK_MS);
    return () => clearInterval(t);
  }, [polls, key, read, reads]);

  const retry = useCallback(() => { setSlot((s) => (s.key === keyRef.current ? { ...s, state: s.entry ? "ready" : "loading" } : s)); reads.read(keyRef.current, { wake: true }); }, [reads]);

  const entry = cur.entry;
  const waiting = status === "waiting" || !!member?.waitingOn;
  const readLive = entry && entry.at >= (held?.at ?? 0) ? { text: entry.liveText, gen: entry.liveGen, end: entry.liveEnd } : null;
  const shown = active ? spliceLive(readLive, { text: storeLive, pos: storePos }) : NO_LIVE;
  const live = shown.text;
  shownLive.current = shown;
  // A gap in it (a lapsed watch, `dropped`, a generation whose start never came): one no-wake re-read, rate-limited.
  const [gapReads] = useState(() => new LiveGapReads(() => reads.read(keyRef.current)));
  useEffect(() => () => gapReads.stop(), [gapReads]);
  const gaps = storePos?.gaps ?? 0;
  useEffect(() => { gapReads.update(on ? key : null, gaps, shown.gap); }, [gapReads, on, key, gaps, shown.gap]);
  const steers = useMemo(() => (run && memberId ? steersTo(run.messages, memberId) : []), [run?.messages, memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  // When each steer was sent, on this device's clock (the steps' clock): its local echo's time, kept when the real
  // message replaces the echo; a steer from another screen counts from when it arrived here (or its created_at if older).
  const steerAt = useMemo(() => {
    const n = new Map<string, number>();
    return steers.map((s) => {
      const i = n.get(s.body) ?? 0;
      n.set(s.body, i + 1);
      const id = `${key}|${i}|${s.body}`;
      let at = sentAt.current.get(id);
      if (at === undefined) {
        const c = swarmMs(s.created_at);
        at = s.id < 0 ? -s.id : Math.min(Date.now(), c ?? Date.now());
        sentAt.current.set(id, at);
      }
      return at;
    });
  }, [steers, key]);
  const tailRef = useRef<{ key: string | null; ids: TailIds }>({ key, ids: NO_TAIL });
  const built = useMemo(() => {
    if (!entry) return { messages: [] as MemberMessage[], taskText: null };
    return buildMemberMessages({
      rows: entry.rows, active, waiting, steps: coderSteps(member), live, held: held && held.key === key ? held : null,
      steers, steerAt, readAt: entry.at, truncated: entry.truncated, liveSince: liveSince.current.since || undefined,
    });
  }, [entry, active, waiting, member?.steps, live, held, key, steers, steerAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const messages = useMemo(() => {
    const t = tailRef.current.key === key ? tailRef.current.ids : NO_TAIL;
    const r = stableTail(t, built.messages);
    tailRef.current = { key, ids: r.state };
    return r.messages;
  }, [built, key]);

  return { messages, state: cur.state, retry, liveText: live, taskText: built.taskText };
}
