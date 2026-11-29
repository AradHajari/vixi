// Live cards (web): the small pure pieces the renderers need on top of the shared contract in @hermes/protocol/genui
// (validateCard, foldCards, defaultValues, uiActionText, ...). Unit tested in logic.test.ts.
import {
  UI_TOOLS, actionChipText, defaultValues, parseUiAction,
  type ConnectAsk, type UiCard, type UiCardState, type UiCommit, type UiHunk, type UiHunkChoice,
} from "@hermes/protocol";

const UI_NAMES = new Set<string>([UI_TOOLS.show, UI_TOOLS.update]);
export const isUiTool = (name: string) => UI_NAMES.has(name);

/** A turn part after cards are pulled out: text, a tool group, or a live card where its ui_show call was. */
export type LivePart<C extends { id: string; name: string }> =
  | { kind: "text"; text: string; key: string }
  | { kind: "tools"; calls: C[]; key: string }
  | { kind: "card"; callId: string; key: string }
  | { kind: "connect"; ask: ConnectAsk; callId: string; key: string };

/**
 * Splits tool groups around ui_show calls that have a card: the card renders in the call's place, the calls around it
 * stay tool groups. ui_show / ui_update calls never render as tool rows (failed ones included: the agent retries).
 * A call whose result asks for a connection (`connectOf`) stays in its group and a Connect card follows that group,
 * once per app per turn.
 */
export function withCards<C extends { id: string; name: string }>(
  parts: ({ kind: "text"; text: string; key: string } | { kind: "tools"; calls: C[]; key: string })[],
  byCall: ReadonlyMap<string, unknown>,
  connectOf?: (c: C) => ConnectAsk | null,
): LivePart<C>[] {
  const out: LivePart<C>[] = [];
  const asked = new Set<string>();
  const pushGroup = (calls: C[], key: string) => {
    out.push({ kind: "tools", calls, key });
    if (!connectOf) return;
    for (const c of calls) {
      const ask = connectOf(c);
      if (ask && !asked.has(ask.id)) { asked.add(ask.id); out.push({ kind: "connect", ask, callId: c.id, key: `k${c.id}` }); }
    }
  };
  for (const p of parts) {
    if (p.kind === "text") { out.push(p); continue; }
    if (!p.calls.some((c) => isUiTool(c.name))) { pushGroup(p.calls, p.key); continue; }
    let group: C[] = [];
    const flush = () => { if (group.length) { pushGroup(group, `g${group[0]!.id}`); group = []; } };
    for (const c of p.calls) {
      if (byCall.has(c.id)) { flush(); out.push({ kind: "card", callId: c.id, key: `c${c.id}` }); }
      else if (!isUiTool(c.name)) group.push(c);
    }
    flush();
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The values an action sends: the card's own values with the user's local edits on top (diff hunk maps merge per hunk). */
export function mergeValues(defaults: Record<string, unknown>, edits: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...defaults };
  for (const [k, v] of Object.entries(edits)) out[k] = isObj(v) && isObj(out[k]) ? { ...(out[k] as object), ...v } : v;
  return out;
}

/** Values for a click on this card: defaults + local edits (+ the option a compare/choice tap picked). */
export function actionValues(spec: UiCard, edits: Record<string, unknown>, extra?: Record<string, unknown>): Record<string, unknown> {
  return mergeValues(mergeValues(defaultValues(spec), edits), extra ?? {});
}

/** A user message that is a card click: the chip text ("Keep both · auth.ts"), else null (an ordinary message). */
export function chipFor(content: string, cards: ReadonlyMap<string, UiCardState>): string | null {
  const a = parseUiAction(content);
  if (!a) return null;
  return actionChipText(a, cards.get(a.card_id)?.spec);
}

// ── diff ──────────────────────────────────────────────────────────────────────
export type LineOrigin = "ours" | "theirs" | "edit";
export type HunkPick = Exclude<UiHunkChoice, "edit"> | { choice: "edit"; lines: string[] };

/** The hunk's current pick: the user's local value, else what the spec says. */
export function hunkPick(h: UiHunk, local: unknown): HunkPick | undefined {
  if (local === "ours" || local === "theirs" || local === "both") return local;
  if (isObj(local) && local.choice === "edit") return { choice: "edit", lines: Array.isArray(local.lines) ? local.lines.map(String) : [] };
  if (h.choice === "edit") return { choice: "edit", lines: h.lines ?? [] };
  return h.choice;
}

/** The resolved lines of a hunk, each tagged with where it came from (for the tint). */
export function resolvedLines(h: UiHunk, pick: HunkPick | undefined): { text: string; origin: LineOrigin }[] | null {
  if (!pick) return null;
  const tag = (ls: string[], origin: LineOrigin) => ls.map((text) => ({ text, origin }));
  if (pick === "ours") return tag(h.ours, "ours");
  if (pick === "theirs") return tag(h.theirs, "theirs");
  if (pick === "both") return [...tag(h.ours, "ours"), ...tag(h.theirs, "theirs")];
  return tag(pick.lines, "edit");
}

/** How many hunks of a diff have a pick (local edits included). */
export function resolvedCount(hunks: UiHunk[], local: unknown): number {
  const m = isObj(local) ? local : {};
  return hunks.filter((h) => hunkPick(h, m[h.id]) !== undefined).length;
}

// ── commit graph ──────────────────────────────────────────────────────────────
export interface GraphDot { id: string; col: number; lane: number; pending: boolean; message: string }
/** `bend`: a fork (first parent on another lane) bends right after its parent, a merge (second parent) right before
 *  the merge commit; `lane` is the branch the edge belongs to (its colour). */
export interface GraphEdge { from: string; to: string; x1: number; x2: number; l1: number; l2: number; curve: boolean; bend: "start" | "end" | null; lane: number; pending: boolean }

/**
 * Commit graph geometry in grid units: one column per commit (oldest left), one lane per branch. Edges between commits
 * on the same lane are straight; an edge that changes lane (a fork or a merge) bends over one column only and runs
 * straight otherwise. Edges into the pending merge commit are dashed.
 */
export function graphLayout(commits: UiCommit[]): { dots: GraphDot[]; edges: GraphEdge[]; cols: number } {
  const at = new Map<string, GraphDot>();
  const dots = commits.map((c, i) => {
    const d: GraphDot = { id: c.id, col: i, lane: c.branch, pending: !!c.pending, message: c.message };
    at.set(c.id, d);
    return d;
  });
  const edges: GraphEdge[] = [];
  for (const c of commits) {
    const to = at.get(c.id)!;
    (c.parents ?? []).forEach((p, i) => {
      const from = at.get(p);
      if (!from) return;
      const curve = from.lane !== to.lane;
      const bend = !curve ? null : i === 0 ? "start" : "end";
      edges.push({ from: from.id, to: to.id, x1: from.col, x2: to.col, l1: from.lane, l2: to.lane, curve, bend, lane: bend === "end" ? from.lane : to.lane, pending: to.pending });
    });
  }
  return { dots, edges, cols: commits.length };
}
