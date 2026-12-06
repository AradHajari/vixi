// The chat's helper tree (docs/SWARM.md §14, docs/handoffs/subagent-tree/ui.md §3.1): every run of a chat under one
// "Vixi" root, any depth, with what each helper does now and what it waits for. Pure and shared by every app. Built
// with structural sharing: a node object is reused from the previous tree when nothing about it changed, so memoised
// rows re-render only for their own updates.
import type { SwarmWaitingOn } from "@hermes/protocol";
import {
  currentStep, isMemberActive, openQuestions, stepLabel, swarmMs,
  type SwarmState, type UiSwarmMember, type UiSwarmRun,
} from "./swarm";

/** `${runId}:${memberId}`; the root (Vixi, the chat itself) is ROOT_KEY. */
export type MemberKey = string;
export const ROOT_KEY: MemberKey = "root";
/** The folded "N finished helpers" row (runs that ended before the person's last message). */
export const EARLIER_KEY: MemberKey = "earlier";
export const memberKey = (runId: string, memberId: string): MemberKey => `${runId}:${memberId}`;
/** Splits on the first ":" (member ids may contain ":", e.g. `session:<id>`). Null for the root, the fold row or junk. */
export function parseMemberKey(k: string | null | undefined): { runId: string; memberId: string } | null {
  if (!k) return null;
  const i = k.indexOf(":");
  if (i <= 0 || i === k.length - 1) return null;
  return { runId: k.slice(0, i), memberId: k.slice(i + 1) };
}

export type TreeStatus = "idle" | "queued" | "running" | "waiting" | "done" | "failed" | "stopped" | "interrupted";
export type Need =
  | { kind: "approval"; runId: string; requestId: string; at: number }
  | { kind: "question"; runId: string; messageId: number; at: number };

export interface TreeNode {
  key: MemberKey;
  /** null for the root and the fold row. */
  runId: string | null;
  memberId: string;
  kind: "root" | "child" | "session" | "teammate" | "earlier";
  parentKey: MemberKey | null;
  /** Root 0, its helpers 1, theirs 2, … (unbounded). */
  depth: number;
  /** A short title (the goal's first sentence); the root: `rootName`; the fold row: "". */
  name: string;
  goal: string;
  status: TreeStatus;
  /** What it does now while active ("Searching the web · flights"), the result's first line once finished, else null. */
  activity: string | null;
  /** The step behind `activity` while it works, in describeTool's English parts (apps show them in the person's
   *  language); null when `activity` is not a step (a result, the root's words). */
  step: { label: string; target?: string } | null;
  waitingOn: SwarmWaitingOn | null;
  node: string | null;
  tier: string | null;
  sessionId: string | null;
  /** This node's own open asks, oldest first. */
  needs: Need[];
  /** Open asks in its whole subtree, its own included (the root: every ask of the chat). */
  needsBelow: number;
  children: MemberKey[];
  order: number;
  startedAt: number | null;
  finishedAt: number | null;
}
export interface Tree {
  root: TreeNode;
  nodes: Readonly<Record<MemberKey, TreeNode>>;
  /** Helpers (the root and the fold row are not counted). */
  size: number;
  /** Helpers still queued, running or waiting. */
  active: number;
}

export interface BuildTreeOptions {
  /** The root row's name (localised "Vixi"). */
  rootName?: string;
  /** A helper's short title from its goal (the UI passes goalTitle). */
  title?: (goal: string) => string;
  /** A finished helper's one line from its summary (the UI passes resultText). */
  result?: (summary: string) => string;
  /** Runs that finished before this time (ms) fold into one EARLIER_KEY row. */
  foldBefore?: number | null;
}

const firstLine = (s: string) => (s.trim().split(/\n+/)[0] ?? "").trim();

/**
 * `memberId` and every helper under it in `run`, at any depth (by parent links): the helpers whose approval cards and
 * steers its own chat shows too (an ask bubbles to every screen above the asker, not only the main chat).
 */
export function subtreeIds(run: { members: Record<string, { id: string; parentId: string | null }> }, memberId: string): Set<string> {
  const out = new Set([memberId]);
  const ms = Object.values(run.members);
  for (let grew = true; grew;) {
    grew = false;
    for (const m of ms) if (m.parentId && out.has(m.parentId) && !out.has(m.id)) { out.add(m.id); grew = true; }
  }
  return out;
}
/** An ask raised by `memberId` or by a helper under it: by the run's parent links, else the ask's own tree path. */
export function inSubtree(ids: ReadonlySet<string>, memberId: string, a: { member_id: string; path?: readonly { member_id: string }[] | null }): boolean {
  return ids.has(a.member_id) || !!a.path?.some((p) => p.member_id === memberId);
}

/* ---------------- a helper's name ---------------- */

const TITLE_MAX = 64;
// Models often write a helper's goal as a role prompt (`You are the helper named "Lead the cleanup". Do NOT ...`): its
// name is then the quoted name, else the task after the role sentence, never "You are …". Twin of the instance's
// delegation_ext.goal_title (its approval notices and card labels): keep the two in step.
const ROLE = /^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b/i;
const ROLE_NAME = /^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b[^"“”«»「」.!?\n]{0,60}?["“«「]([^"“”«»「」\n]{2,80})["”»」]/i;
// S12 F1 (prod, Fast): `You are 'Tidy scratch folders'.` A single-quoted name opens after a space (never an apostrophe
// inside a word: "the user's helper") and closes before a space or punctuation; no sentence end inside it.
const ROLE_NAME_SQ = /^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b[^"“”«»「」'‘’.!?\n]{0,60}?\s['‘]([^'‘’"“”.!?\n]{2,80})['’](?=$|[\s.,:;!?)])/i;
const ROLE_END = /[.!?;](?:\s|$)/;
const ROLE_LEAD = /^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\s+(?:(?:a|an|the)\s+)?/i;
const TASK_LEAD = /^(?:(?:your\s+(?:only\s+|main\s+|one\s+)?(?:job|task|goal|mission|assignment)(?:\s+here)?(?:\s+is|\s*:)|task|goal|title|name)\s*[:\-–—]?\s*(?:to\s+)?)/i;
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
/** Model-written text on one line: control and format characters (escapes, bidi overrides) become spaces. */
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim();
/** Plain text: only markup is removed (a leading heading or quote mark, code ticks, paired emphasis that opens after a
 *  space or punctuation), so "17*23" or "snake_case" keep their characters (QA #38). */
const cleanLine = (s: string) => oneLine(oneLine(s).replace(/^\s*(?:#{1,6}\s+|>\s*)+/, "").replace(/`+/g, "")
  .replace(/(^|[\s([{"'])(\*{1,3}|_{1,3}|~~)(?=\S)(.*?\S)\2(?=$|[\s,;:!?.)\]}"'])/g, "$1$3"));
/** `s` without its leading role sentences ("You are a careful QA helper. ..."); "" when it is all role. */
function pastRoles(s: string): string {
  while (s && ROLE.test(s)) {
    const end = ROLE_END.exec(s);
    s = end ? s.slice(end.index + end[0].length).trim() : "";
  }
  return s;
}
/** `s` without a "Your only job is to" / "Task:" lead, capitalised when one was removed. */
function taskLead(s: string): string {
  const t = s.replace(TASK_LEAD, "").trim();
  return t !== s ? cap(t) : s;
}
/** The line a helper's name comes from: the goal's first line, past a role prompt. */
function taskLine(goal: string): string {
  const lines = goal.trim().split(/\n+/).map(cleanLine).filter(Boolean);
  const first = lines[0];
  if (!first) return "";
  if (!ROLE.test(first)) return taskLead(first);
  const named = (ROLE_NAME.exec(first) ?? ROLE_NAME_SQ.exec(first))?.[1];
  if (named && named.replace(/^[\s.,:;]+|[\s.,:;]+$/g, "")) return named.trim().replace(/[.,:;]+$/, "");
  // The role took the whole line: the task is on a later one.
  for (const line of lines) {
    const task = taskLead(pastRoles(line));
    if (task) return task;
  }
  // Only a role: its first sentence without "You are (a|an|the)".
  const end = ROLE_END.exec(first);
  return cap((end ? first.slice(0, end.index) : first).replace(ROLE_LEAD, "").replace(/[.!?;:\s]+$/, ""));
}

/**
 * A helper's name as every screen shows it (tree rows, crumbs, its chat's header, cards, the composer): the first line or
 * sentence of its task (a role prompt's quoted name, else the task after "You are …"), markup stripped, cut at a word
 * with an ellipsis. Derived when shown, so helpers stored with a role-prompt goal read right too.
 */
export function helperTitle(goal: string | null | undefined): string {
  let t = taskLine(String(goal ?? ""));
  const cut = /^(.{12,}?[.!?:;])(\s|$)/.exec(t);
  if (cut) t = cut[1]!.replace(/[.:;]$/, "");
  if (t.length > TITLE_MAX) {
    const at = t.lastIndexOf(" ", TITLE_MAX - 1);
    t = `${t.slice(0, at > 24 ? at : TITLE_MAX - 1).replace(/[\s,;:.-]+$/, "")}…`;
  }
  return t;
}
/** JSON string literal text, also when the JSON was cut off mid-string (a clipped summary row). */
function jsonString(body: string): string {
  try { return JSON.parse(`"${body}"`) as string; } catch {
    return body.replace(/\\$/, "").replace(/\\n/g, "\n").replace(/\\t/g, " ").replace(/\\(["\\/])/g, "$1")
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
}
const REPORT_KEYS = ["summary", "result", "error"] as const;
/**
 * A helper's report as people read it (S12 F2): its final message is often the run contract's JSON
 * ({"status":"done","summary":"…"}), maybe in a ```json fence, after a line of prose, or cut off where the stored row
 * was clipped. Returns its summary (else result, else error); "" when the report is JSON with none of them; any
 * other text unchanged. Never the raw fence or JSON.
 */
export function reportText(raw: string | null | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)(?:\n?```|$)/.exec(text);
  const body = (fence && /^\s*\{/.test(fence[1]!) ? fence[1]! : text).trim();
  if (!body.startsWith("{")) return text;
  try {
    const o = JSON.parse(body) as Record<string, unknown>;
    if (o && typeof o === "object") {
      for (const k of REPORT_KEYS) { const v = o[k]; if (typeof v === "string" && v.trim()) return v.trim(); }
      return fence && fence.index > 0 ? text.slice(0, fence.index).trim() : "";
    }
  } catch { /* cut off, or not JSON after all */ }
  for (const k of REPORT_KEYS) {
    const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(body);
    if (m && m[1]!.trim()) return jsonString(m[1]!).trim();
  }
  if (fence && fence.index > 0) return text.slice(0, fence.index).trim();
  return /"status"\s*:/.test(body) ? "" : text;
}
/** The member row's stored `result` ({status, summary, …} or {ref, preview}) as report text: a done helper whose summary
 *  row says nothing readable still shows what it reported (S12 F2: an empty depth-2 row). */
function resultField(r: unknown, result: (summary: string) => string): string {
  if (!r || typeof r !== "object") return typeof r === "string" ? result(r) : "";
  const o = r as Record<string, unknown>;
  for (const k of ["summary", "preview", "result", "error"]) { const v = o[k]; if (typeof v === "string" && v.trim()) return result(v); }
  return "";
}
function defaultResult(summary: string): string {
  return firstLine(reportText(summary));
}
/**
 * A finished helper's one line as people read it (S12 F2), for screens that draw member rows themselves (the mobile run
 * card): the summary sentence of its report, else its stored result's, "" when it said nothing readable.
 */
export function memberReport(m: { summary?: string | null; result?: unknown }, result: (summary: string) => string = defaultResult): string {
  return (m.summary ? result(m.summary) : "") || resultField(m.result, result);
}

const runStart = (r: UiSwarmRun): number => {
  const starts = Object.values(r.members).map((m) => m.startedAt).filter((x): x is number => x !== null);
  return r.createdAt ?? (starts.length ? Math.min(...starts) : Number.MAX_SAFE_INTEGER);
};
const runEnded = (r: UiSwarmRun): number | null => {
  if (Object.values(r.members).some((m) => m.kind !== "root" && isMemberActive(m.status))) return null;
  if (r.status === "running" || r.status === "waiting") return null;
  return r.finishedAt ?? r.updatedAt ?? runStart(r);
};
const byOrder = (a: UiSwarmMember, b: UiSwarmMember) => a.order - b.order || (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id);

function sameNeeds(a: Need[], b: Need[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x.kind !== y.kind || x.runId !== y.runId || x.at !== y.at) return false;
    if (x.kind === "approval" && x.requestId !== (y as typeof x).requestId) return false;
    if (x.kind === "question" && x.messageId !== (y as typeof x).messageId) return false;
  }
  return true;
}
const sameKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);
const sameWait = (a: SwarmWaitingOn | null, b: SwarmWaitingOn | null) =>
  a === b || (!!a && !!b && a.kind === b.kind && (a.detail ?? null) === (b.detail ?? null) && (a.until ?? null) === (b.until ?? null));
function sameNode(a: TreeNode, b: TreeNode): boolean {
  return a.key === b.key && a.runId === b.runId && a.memberId === b.memberId && a.kind === b.kind && a.parentKey === b.parentKey
    && a.depth === b.depth && a.name === b.name && a.goal === b.goal && a.status === b.status && a.activity === b.activity
    && (a.step?.label ?? null) === (b.step?.label ?? null) && (a.step?.target ?? null) === (b.step?.target ?? null)
    && sameWait(a.waitingOn, b.waitingOn) && a.node === b.node && a.tier === b.tier && a.sessionId === b.sessionId
    && a.needsBelow === b.needsBelow && a.order === b.order && a.startedAt === b.startedAt && a.finishedAt === b.finishedAt
    && sameNeeds(a.needs, b.needs) && sameKeys(a.children, b.children);
}

/** Every open ask of the chat (helpers' approvals and questions to the person), oldest first, keyed to who asks. */
export function allNeeds(s: SwarmState): Array<Need & { key: MemberKey }> {
  const out: Array<Need & { key: MemberKey }> = [];
  for (const run of Object.values(s.runs)) {
    for (const a of run.approvals) {
      const known = !!a.member_id && !!run.members[a.member_id];
      out.push({ kind: "approval", runId: run.id, requestId: a.request_id, at: a.at ?? 0, key: known ? memberKey(run.id, a.member_id) : ROOT_KEY });
    }
    for (const q of openQuestions(run)) {
      const known = !!q.from_id && !!run.members[q.from_id] && run.members[q.from_id]!.kind !== "root";
      out.push({ kind: "question", runId: run.id, messageId: q.id, at: swarmMs(q.created_at) ?? 0, key: known ? memberKey(run.id, q.from_id) : ROOT_KEY });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const STATUS: Record<UiSwarmMember["status"], TreeStatus> = {
  queued: "queued", running: "running", waiting: "waiting", done: "done", failed: "failed", stopped: "stopped", interrupted: "interrupted",
};

/**
 * Builds the tree from the chat's swarm state. `root` = the main chat's own state (the page knows it: streaming, a
 * pending root approval, the live step). Unknown parents and parent loops attach to the root; order is stable (run
 * start, then member order) and never follows status, so rows don't jump.
 */
export function buildTree(
  s: SwarmState,
  root: { status: "idle" | "running" | "waiting"; activity: string | null },
  prev?: Tree | null,
  opts: BuildTreeOptions = {},
): Tree {
  const title = opts.title ?? helperTitle;
  const result = opts.result ?? defaultResult;
  const runs = Object.values(s.runs).sort((a, b) => runStart(a) - runStart(b) || a.id.localeCompare(b.id));
  const needs = allNeeds(s);
  const needsOf = new Map<MemberKey, Need[]>();
  for (const { key, ...n } of needs) needsOf.set(key, [...(needsOf.get(key) ?? []), n]);

  const fold = opts.foldBefore ?? null;
  const folded = new Set<string>();
  if (fold !== null) for (const r of runs) { const end = runEnded(r); if (end !== null && end < fold) folded.add(r.id); }
  // Never fold everything away: the newest run always shows (the person just saw it work).
  if (folded.size && folded.size === runs.length) folded.delete(runs[runs.length - 1]!.id);

  // Parent of each member (within its run), loops and unknown parents → the top of the run.
  const draft = new Map<MemberKey, { m: UiSwarmMember; run: UiSwarmRun; parent: MemberKey; order: number }>();
  let order = 0;
  for (const run of runs) {
    const ms = Object.values(run.members).filter((m) => m.kind !== "root").sort(byOrder);
    const top = folded.has(run.id) ? EARLIER_KEY : ROOT_KEY;
    for (const m of ms) {
      const p = m.parentId && m.parentId !== "root" && m.parentId !== m.id && run.members[m.parentId] && run.members[m.parentId]!.kind !== "root"
        ? memberKey(run.id, m.parentId) : top;
      draft.set(memberKey(run.id, m.id), { m, run, parent: p, order: order++ });
    }
  }
  for (const [key, d] of draft) {
    const seen = new Set<MemberKey>([key]);
    let p = d.parent;
    while (p !== ROOT_KEY && p !== EARLIER_KEY) {
      if (seen.has(p)) { d.parent = folded.has(d.run.id) ? EARLIER_KEY : ROOT_KEY; break; }
      seen.add(p);
      p = draft.get(p)?.parent ?? ROOT_KEY;
    }
  }
  const kids = new Map<MemberKey, MemberKey[]>();
  for (const [key, d] of draft) kids.set(d.parent, [...(kids.get(d.parent) ?? []), key]);
  for (const list of kids.values()) list.sort((a, b) => draft.get(a)!.order - draft.get(b)!.order);
  const rootKids = kids.get(ROOT_KEY) ?? [];
  if (kids.get(EARLIER_KEY)?.length) rootKids.unshift(EARLIER_KEY);
  kids.set(ROOT_KEY, rootKids);

  const nodes: Record<MemberKey, TreeNode> = {};
  let size = 0, active = 0;
  const reuse = (n: TreeNode): TreeNode => {
    const old = prev?.nodes[n.key];
    return old && sameNode(old, n) ? old : n;
  };
  // Post-order so needsBelow is known before a node is finalised.
  const visit = (key: MemberKey, parentKey: MemberKey | null, depth: number): TreeNode => {
    const children = kids.get(key) ?? [];
    const built = children.map((c) => visit(c, key, depth + 1));
    const below = built.reduce((a, c) => a + c.needsBelow, 0);
    // A helper that ended (done, failed, stopped) asks nothing any more: its leftover asks never paint its row.
    const ended = draft.get(key);
    const own = ended && !isMemberActive(ended.m.status) ? [] : needsOf.get(key) ?? [];
    let n: TreeNode;
    if (key === ROOT_KEY) {
      n = {
        key, runId: null, memberId: "root", kind: "root", parentKey: null, depth: 0, name: opts.rootName ?? "Vixi", goal: "",
        status: own.length && root.status === "idle" ? "waiting" : root.status, activity: root.activity, step: null, waitingOn: null, node: null, tier: null,
        sessionId: null, needs: own, needsBelow: own.length + below, children, order: -1, startedAt: null, finishedAt: null,
      };
    } else if (key === EARLIER_KEY) {
      const ends = [...folded].map((id) => s.runs[id]!).map(runEnded).filter((x): x is number => x !== null);
      n = {
        key, runId: null, memberId: EARLIER_KEY, kind: "earlier", parentKey, depth, name: "", goal: "", status: "done", activity: null, step: null,
        waitingOn: null, node: null, tier: null, sessionId: null, needs: [], needsBelow: below, children, order: -1,
        startedAt: null, finishedAt: ends.length ? Math.max(...ends) : null,
      };
    } else {
      const { m } = draft.get(key)!;
      size++;
      if (isMemberActive(m.status)) active++;
      const step = currentStep(m);
      let activity: string | null = null;
      const label = step ? stepLabel(step) : null;
      if (label) activity = label.target ? `${label.label} · ${label.target}` : label.label;
      else if (!isMemberActive(m.status)) activity = (m.summary ? result(m.summary) : "") || resultField(m.result, result) || null;
      n = {
        key, runId: m.runId, memberId: m.id, kind: m.kind === "root" ? "child" : m.kind, parentKey, depth,
        name: title(m.goal) || m.goal || m.id, goal: m.goal,
        // It waits for the person: an open ask of its own, or the instance says so (§14.3 waiting_on) before the ask lands.
        status: (own.length || m.waitingOn?.kind === "approval" || m.waitingOn?.kind === "answer") && isMemberActive(m.status) ? "waiting" : STATUS[m.status] ?? "running",
        activity, step: label, waitingOn: isMemberActive(m.status) ? m.waitingOn : null, node: m.node, tier: m.tier, sessionId: m.sessionId,
        needs: own, needsBelow: own.length + below, children, order: draft.get(key)!.order, startedAt: m.startedAt, finishedAt: m.finishedAt,
      };
    }
    n = reuse(n);
    nodes[key] = n;
    return n;
  };
  const rootNode = visit(ROOT_KEY, null, 0);
  if (prev && prev.root === rootNode && prev.size === size && prev.active === active && Object.keys(prev.nodes).length === Object.keys(nodes).length
    && Object.keys(nodes).every((k) => prev.nodes[k] === nodes[k])) return prev;
  return { root: rootNode, nodes, size, active };
}

export interface TreeRow { key: MemberKey; depth: number; hasChildren: boolean }

/** Visible rows in render (= keyboard) order. `rootKey`'s own row comes first; a collapsed node hides its subtree. */
export function flattenTree(t: Tree, expanded: ReadonlySet<MemberKey>, rootKey: MemberKey = ROOT_KEY): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (key: MemberKey) => {
    const n = t.nodes[key];
    if (!n) return;
    out.push({ key, depth: n.depth, hasChildren: n.children.length > 0 });
    if (n.children.length && expanded.has(key)) for (const c of n.children) walk(c);
  };
  walk(rootKey);
  return out;
}

/** Root first … `key` last (breadcrumbs, an ask's path). Empty when the key is unknown. */
export function treePath(t: Tree, key: MemberKey): TreeNode[] {
  const out: TreeNode[] = [];
  const seen = new Set<MemberKey>();
  let n: TreeNode | undefined = t.nodes[key];
  while (n && !seen.has(n.key)) { seen.add(n.key); out.unshift(n); n = n.parentKey ? t.nodes[n.parentKey] : undefined; }
  return out;
}

/** Nodes to expand so every node with an open ask is visible (its ancestors, not itself). */
export function needsPathKeys(t: Tree): Set<MemberKey> {
  const out = new Set<MemberKey>();
  for (const n of Object.values(t.nodes)) {
    if (!n.needs.length) continue;
    let p = n.parentKey;
    while (p && !out.has(p)) { out.add(p); p = t.nodes[p]?.parentKey ?? null; }
  }
  return out;
}

/**
 * Keyboard on the tree (WAI-ARIA tree pattern): the next focus, an expand/collapse, an open, or `exitUp` (↑ on the first
 * row hands focus back to the composer). Null = not a tree key. In RTL → and ← swap.
 */
export function treeKey(
  rows: readonly TreeRow[], t: Tree, at: MemberKey, key: string, expanded: ReadonlySet<MemberKey>, rtl = false,
): { focus?: MemberKey; toggle?: MemberKey; open?: MemberKey; exitUp?: true } | null {
  const i = rows.findIndex((r) => r.key === at);
  if (i < 0) return rows.length ? { focus: rows[0]!.key } : null;
  const row = rows[i]!;
  const fwd = rtl ? "ArrowLeft" : "ArrowRight";
  const back = rtl ? "ArrowRight" : "ArrowLeft";
  switch (key) {
    case "ArrowDown": return i < rows.length - 1 ? { focus: rows[i + 1]!.key } : {};
    case "ArrowUp": return i > 0 ? { focus: rows[i - 1]!.key } : { exitUp: true };
    case "Home": return { focus: rows[0]!.key };
    case "End": return { focus: rows[rows.length - 1]!.key };
    case "Enter": case " ": return { open: at };
    case fwd:
      if (!row.hasChildren) return {};
      return expanded.has(at) ? { focus: rows[i + 1]?.key ?? at } : { toggle: at };
    case back: {
      if (row.hasChildren && expanded.has(at)) return { toggle: at };
      const p = t.nodes[at]?.parentKey;
      return p && rows.some((r) => r.key === p) ? { focus: p } : {};
    }
    default: return null;
  }
}
