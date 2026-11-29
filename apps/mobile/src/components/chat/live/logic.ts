// Mobile-only live card logic, pure (no React Native) so it is unit-tested. The shared contract (schema, fold,
// actions) lives in @hermes/protocol genui.ts; this file only adds what the phone renderer needs on top of it:
// the thread-level fold, splitting a turn's tool calls around cards, the waiting rule, diff hunk resolution and the
// commit graph layout.
import {
  cardIndex, connectAskOf, defaultValues, foldCards, parseUiAction, UI_TOOLS, uiChildren,
  type ConnectAsk, type UiCallLike, type UiCard, type UiCardState, type UiCommit, type UiHunk, type UiHunkChoice, type UiNode,
} from "@hermes/protocol";

export interface LiveThread {
  cards: Map<string, UiCardState>;
  /** ui_show call id -> its card's latest state (render the card there). */
  byCall: Map<string, UiCardState>;
  /** `${card_id}:${version}` pairs the user already acted on (a ui_action message is in the thread). */
  answered: Set<string>;
  /** Tool call id -> its Connect card (a result carrying `connect`; the first per app per turn). */
  connect: Map<string, ConnectInfo>;
}
export interface ConnectInfo {
  ask: ConnectAsk;
  /** The newest card for this app in the whole chat (only it may continue the task). */
  latest: boolean;
  turnIsLast: boolean;
  laterUserTurn: boolean;
  calledAt: number | null;
  /** Stable across reloads (the provider call id when known): the "send once" / "saw it off" marks use it. */
  key: string;
}
export const EMPTY_THREAD: LiveThread = { cards: new Map(), byCall: new Map(), answered: new Set(), connect: new Map() };

type StepLike = UiCallLike & { callId?: string; startedAt?: number | null; endedAt?: number | null };
type TurnLike = { role: string; text: string; steps: StepLike[]; startedAt?: number };

/** Every Connect card of the thread with what auto-continue needs (same rules as the web's connectIndex). */
export function connectThread(turns: readonly TurnLike[]): Map<string, ConnectInfo> {
  let lastAssistant = -1;
  let lastUser = -1;
  turns.forEach((t, i) => { if (t.role === "assistant") lastAssistant = i; else lastUser = i; });
  const out = new Map<string, ConnectInfo>();
  const newest = new Map<string, string>();
  turns.forEach((t, i) => {
    if (t.role !== "assistant") return;
    const seen = new Set<string>();
    for (const c of t.steps) {
      const ask = connectAskOf(c.result?.json);
      if (!ask || seen.has(ask.id)) continue;
      seen.add(ask.id);
      newest.set(ask.id, c.id);
      out.set(c.id, { ask, latest: false, turnIsLast: i === lastAssistant, laterUserTurn: lastUser > i,
        calledAt: c.startedAt ?? c.endedAt ?? t.startedAt ?? null, key: c.callId ?? c.id });
    }
  });
  for (const id of newest.values()) out.get(id)!.latest = true;
  return out;
}

/** Folds every card of the session (all turns, oldest first), so each card shows its latest state wherever it is. */
export function liveThread(turns: readonly TurnLike[]): LiveThread {
  const calls: UiCallLike[] = [];
  const answered = new Set<string>();
  const connect = connectThread(turns);
  for (const t of turns) {
    if (t.role === "user") {
      const a = t.text ? parseUiAction(t.text) : null;
      if (a) answered.add(`${a.card_id}:${a.version}`);
      continue;
    }
    for (const c of t.steps) if (c.name === UI_TOOLS.show || c.name === UI_TOOLS.update) calls.push(c);
  }
  if (!calls.length && !answered.size && !connect.size) return EMPTY_THREAD;
  const cards = foldCards(calls);
  return { cards, byCall: cardIndex(cards).byCall, answered, connect };
}

export const isUiCall = (name: string) => name === UI_TOOLS.show || name === UI_TOOLS.update;

export type CallSegment<C> =
  | { kind: "tools"; calls: C[]; key: string }
  | { kind: "card"; card: UiCardState; key: string }
  | { kind: "connect"; ask: ConnectAsk; callId: string; key: string };

/**
 * A turn's tool group split around its cards, in order: a ui_show call becomes its card; ui_update calls and ui_show
 * calls with no card (failed, or still without a spec) render nothing; every other call stays in its tool group.
 * A call in `connect` (its result asks for a connection) stays in its group and a Connect card follows that group.
 */
export function splitCalls<C extends { id: string; name: string }>(calls: C[], byCall: Map<string, UiCardState>, connect?: Map<string, ConnectInfo>): CallSegment<C>[] {
  const out: CallSegment<C>[] = [];
  let group: C[] = [];
  const flush = () => {
    if (!group.length) return;
    out.push({ kind: "tools", calls: group, key: `g${group[0]!.id}` });
    for (const c of group) { const k = connect?.get(c.id); if (k) out.push({ kind: "connect", ask: k.ask, callId: c.id, key: `k${c.id}` }); }
    group = [];
  };
  for (const c of calls) {
    if (!isUiCall(c.name)) { group.push(c); continue; }
    const card = c.name === UI_TOOLS.show ? byCall.get(c.id) : undefined;
    if (card) { flush(); out.push({ kind: "card", card, key: `c${c.id}` }); }
  }
  flush();
  return out;
}

/** Input values to send: the spec's values with the user's local edits on top. */
export const mergeValues = (spec: UiCard, edits: Record<string, unknown>): Record<string, unknown> => ({ ...defaultValues(spec), ...edits });

/**
 * Buttons wait (disabled, spinner) once this version was acted on, until the agent's next update bumps the version.
 * If the run ended without an update, they come back (`streaming` false and the local grace period over).
 */
export function isWaiting(o: { cardId: string; version: number; answered: Set<string>; sentVersion: number | null; sentAt: number; streaming: boolean; now: number }): boolean {
  const acted = o.answered.has(`${o.cardId}:${o.version}`) || o.sentVersion === o.version;
  if (!acted) return false;
  return o.streaming || (o.sentVersion === o.version && o.now - o.sentAt < WAIT_GRACE_MS);
}
export const WAIT_GRACE_MS = 6000;

/** Single-choice / compare nodes with an action send on tap; their action is not repeated in the footer. */
export function tapActions(spec: UiCard): Set<string> {
  const out = new Set<string>();
  const walk = (ns: UiNode[]) => {
    for (const n of ns) {
      for (const kids of uiChildren(n)) walk(kids);
      if (n.type === "compare") out.add(n.action);
      else if (n.type === "choice" && n.action && !n.multi) out.add(n.action);
      else if (n.type === "calendar_slots" && n.action) out.add(n.action);
    }
  };
  walk(spec.body);
  return out;
}

/** Segmented control for 2-3 short single-choice options, list rows otherwise. */
export const segmentedFor = (n: { multi?: boolean; options: { label: string }[] }) =>
  !n.multi && n.options.length <= 3 && n.options.every((o) => o.label.length <= 16);

// ── Diff ──────────────────────────────────────────────────────────────────────
export type HunkPick = Exclude<UiHunkChoice, "edit"> | { choice: "edit"; lines: string[] };
export type LineOrigin = "ours" | "theirs" | "edit" | "context";
export interface DiffLine { text: string; origin: LineOrigin }

/** The user's pick for a hunk: local edit first, else what the card says. */
export function hunkPick(values: Record<string, unknown>, diffId: string, h: UiHunk): HunkPick | null {
  const v = (values[diffId] as Record<string, unknown> | undefined)?.[h.id];
  if (v === "ours" || v === "theirs" || v === "both") return v;
  if (v && typeof v === "object" && (v as { choice?: unknown }).choice === "edit") {
    const lines = (v as { lines?: unknown }).lines;
    return { choice: "edit", lines: Array.isArray(lines) ? lines.map(String) : [] };
  }
  if (h.choice === "edit") return { choice: "edit", lines: h.lines ?? [] };
  return h.choice ?? null;
}

/** The resolved lines of a hunk, each tinted by where it came from. */
export function resolvedLines(h: UiHunk, pick: HunkPick): DiffLine[] {
  const o = (l: string[], origin: LineOrigin) => l.map((text) => ({ text, origin }));
  if (pick === "ours") return o(h.ours, "ours");
  if (pick === "theirs") return o(h.theirs, "theirs");
  if (pick === "both") return [...o(h.ours, "ours"), ...o(h.theirs, "theirs")];
  // Edited lines keep their origin when they match a side's line exactly.
  return pick.lines.map((text) => ({ text, origin: h.ours.includes(text) ? "ours" : h.theirs.includes(text) ? "theirs" : "edit" }));
}

/** Starting text of the inline editor: the current resolution, or both sides. */
export const editSeed = (h: UiHunk, pick: HunkPick | null) => (pick ? resolvedLines(h, pick).map((l) => l.text) : [...h.ours, ...h.theirs]).join("\n");

export function diffProgress(node: { id: string; hunks: UiHunk[]; resolved?: boolean }, values: Record<string, unknown>): { done: number; total: number } {
  const total = node.hunks.length;
  if (node.resolved) return { done: total, total };
  return { done: node.hunks.filter((h) => hunkPick(values, node.id, h)).length, total };
}

/** Sets one hunk's pick in the values (immutably). */
export function withHunk(values: Record<string, unknown>, diffId: string, hunkId: string, pick: HunkPick): Record<string, unknown> {
  const prev = (values[diffId] && typeof values[diffId] === "object" ? values[diffId] : {}) as Record<string, unknown>;
  return { ...values, [diffId]: { ...prev, [hunkId]: pick } };
}

// ── Commit graph ──────────────────────────────────────────────────────────────
export interface GraphDot { id: string; x: number; y: number; lane: number; pending: boolean; message: string }
export interface GraphEdge { d: string; lane: number; dashed: boolean }

/**
 * Lanes per branch, one row per commit (oldest at the top, as the spec lists them). Straight lines inside a lane;
 * a curve only where a branch forks off (it leaves the parent's lane right after the parent) or merges in (it joins
 * the child's lane right before the child). Edges into a pending commit are dashed.
 */
export function commitLayout(commits: UiCommit[], o: { rowH: number; laneW: number; pad: number }): { dots: GraphDot[]; edges: GraphEdge[]; width: number; height: number; lanes: number } {
  const lanes = Math.max(1, ...commits.map((c) => c.branch + 1));
  const x = (lane: number) => o.pad + lane * o.laneW;
  const y = (row: number) => row * o.rowH + o.rowH / 2;
  const row = new Map<string, number>();
  const dots: GraphDot[] = commits.map((c, i) => { row.set(c.id, i); return { id: c.id, x: x(c.branch), y: y(i), lane: c.branch, pending: !!c.pending, message: c.message }; });
  const edges: GraphEdge[] = [];
  commits.forEach((c, i) => {
    (c.parents ?? []).forEach((p, k) => {
      const pr = row.get(p);
      if (pr === undefined) return;
      const parent = commits[pr]!;
      const px = x(parent.branch), py = y(pr), cx = x(c.branch), cy = y(i);
      const dashed = !!c.pending;
      const r = (n: number) => Math.round(n * 10) / 10;
      if (px === cx) { edges.push({ d: `M${r(px)} ${r(py)}V${r(cy)}`, lane: c.branch, dashed }); return; }
      const h = o.rowH;
      if (k === 0) {
        // Fork: bend out of the parent's lane within one row, then run down the child's lane.
        edges.push({ d: `M${r(px)} ${r(py)}C${r(px)} ${r(py + h / 2)} ${r(cx)} ${r(py + h / 2)} ${r(cx)} ${r(py + h)}V${r(cy)}`, lane: c.branch, dashed });
      } else {
        // Merge: run down the parent's lane, bend into the child within its last row.
        edges.push({ d: `M${r(px)} ${r(py)}V${r(cy - h)}C${r(px)} ${r(cy - h / 2)} ${r(cx)} ${r(cy - h / 2)} ${r(cx)} ${r(cy)}`, lane: parent.branch, dashed });
      }
    });
  });
  return { dots, edges, width: x(lanes - 1) + o.pad, height: commits.length * o.rowH, lanes };
}

// ── Table ─────────────────────────────────────────────────────────────────────
export const TABLE_PREVIEW = { cols: 3, rows: 5 } as const;
/** What fits in the bubble; anything more opens the sheet. */
export function tablePreview(columns: string[], rows: string[][]): { cols: number; rows: string[][]; overflow: boolean } {
  const cols = Math.min(columns.length, TABLE_PREVIEW.cols);
  return { cols, rows: rows.slice(0, TABLE_PREVIEW.rows), overflow: columns.length > cols || rows.length > TABLE_PREVIEW.rows };
}

/** Collapsed cards show this many list-like items before "+N more". */
export const COMPACT_ITEMS = 4;
export const clampItems = <T,>(items: T[], compact: boolean): { shown: T[]; rest: number } =>
  compact && items.length > COMPACT_ITEMS + 1 ? { shown: items.slice(0, COMPACT_ITEMS), rest: items.length - COMPACT_ITEMS } : { shown: items, rest: 0 };

/** Number fields are typed as text; send them as numbers when they parse (formErrors already checked them). */
export function coerceValues(spec: UiCard, values: Record<string, unknown>): Record<string, unknown> {
  const out = { ...values };
  const walk = (ns: UiNode[]) => {
    for (const n of ns) {
      for (const kids of uiChildren(n)) walk(kids);
      if (n.type === "form") for (const f of n.fields) {
        const v = out[f.id];
        if ((f.kind === "number" || f.kind === "slider" || f.kind === "stepper" || f.kind === "rating") && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) out[f.id] = Number(v);
        else if ((f.kind === "text" || f.kind === "longtext") && typeof v === "string") out[f.id] = v.trim();
      }
    }
  };
  walk(spec.body);
  return out;
}

/** Whether anything in the card is clamped when collapsed (so the header offers "Show more"). */
export function hasMore(spec: UiCard): boolean {
  const walk = (ns: UiNode[]): boolean => ns.some((n) => {
    switch (n.type) {
      case "section": case "tabs": case "accordion": case "columns": return uiChildren(n).some(walk);
      case "keyvalue": case "list": case "timeline": return n.items.length > COMPACT_ITEMS + 1;
      case "progress": return n.steps.length > COMPACT_ITEMS + 1;
      case "commit_graph": return n.commits.length > COMPACT_ITEMS + 2;
      default: return false;
    }
  });
  return walk(spec.body);
}
