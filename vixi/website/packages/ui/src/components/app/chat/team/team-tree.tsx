"use client";
// The live helper tree (docs/handoffs/subagent-tree/ui.md §7.1-§7.3, §8): Vixi and every helper at any depth, what
// each does now, and who needs the person. The row that is current is the chat on screen = who the composer talks to.
//   dock    under the composer (wider than 640 px): 32 px rows (44 on touch), at most ~22 % of the viewport's height
//           (3-4 helpers on a laptop, more on tall screens), then "{n} more"; asks and the chat on screen always show
//   inline  inside a helper's chat: that helper's own helpers (rootKey's subtree, without rootKey's row), 7 then "{n} more"
//   sheet   the phone bottom sheet (team-summary.tsx): 52 px two-line rows, all of them
// WAI-ARIA tree: roving tabindex, arrows from @hermes/client treeKey (mirrored in RTL), Enter/Space opens.
// Expansion is local: the root is always open; a helper's subtree is open while it works, while an ask waits under it
// and on the way to the chat on screen; finished subtrees and the "finished helpers" fold start closed. The person's
// own choice wins, except that a NEW ask re-opens its path unless that node was collapsed in the last 10 s.
// Children stay mounted, so collapsing animates as smoothly as opening (.vx-collapse groups, a spring on the rows).
import {
  useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref,
} from "react";
import {
  ROOT_KEY, effectiveRunStatus, flattenTree, isSwarmRunActive, needsPathKeys, treeKey, treePath,
  type MemberKey, type SwarmRunStatus, type Tree, type TreeNode, type TreeRow, type TreeStatus, type UiSwarmRun,
} from "@hermes/client";
import { toolLabelText } from "../../../../lib/tool-text";
import { useT } from "../../../i18n/provider";
import { cx } from "../../../ui";
import { useHeightTween } from "../live/motion";
import { TrayResume } from "./dock-detail";
import { useReducedMotion } from "../reveal";
import { rowClickIntent, useChatWindows } from "../../../../lib/chat-windows";
import { useSearchParams } from "../../../../platform/router";
import { ContextMenu, useContextMenuTrigger, type ContextMenuPoint } from "../../modals";
import { UiGlyph } from "../tool-icons";
import { useSwarm } from "../swarm/context";
import { TeamRow, type TeamVariant } from "./team-row";
import "./team.css";

export type { TeamVariant } from "./team-row";

export interface TeamTreeHandle {
  /** Moves keyboard focus to the current row (or the first one). False when the tree shows nothing. */
  focusCurrent(): boolean;
}

export interface TeamTreeProps {
  variant?: TeamVariant;
  tree: Tree;
  /** The chat on screen (ROOT_KEY = the main chat). */
  current: MemberKey;
  /** A row was chosen: open that chat. `el` = the row (the zoom starts from its rect). */
  onOpen: (key: MemberKey, el: HTMLElement | null) => void;
  /** Inline: the helper whose own helpers are shown. */
  rootKey?: MemberKey;
  /** ↑ on the first row (the dock hands focus back to the composer). */
  onExitUp?: () => void;
  /** Esc on a row (the dock focuses the composer). */
  onEscape?: () => void;
  ref?: Ref<TeamTreeHandle>;
  className?: string;
}

/** Inline: rows shown before "{n} more". */
export const TEAM_CAP = 7;
/** The dock's share of the viewport's height (the thread keeps the rest); it never drops below the root, 2 helpers
 *  and the "more" row. "Show less" / "{n} more" toggles the whole list (scrolling inside past half the height). */
const DOCK_SHARE = 0.22;
const DOCK_MIN_SLOTS = 4;

/** Row slots the dock may fill (the root, helpers and the "{n} more" row) at this viewport height. */
export function dockSlots(viewportHeight: number, coarse: boolean): number {
  return Math.max(DOCK_MIN_SLOTS, Math.floor((viewportHeight * DOCK_SHARE) / (coarse ? 44 : 32)));
}

/**
 * The rows a capped list shows: every pinned row (the root, the chat on screen, rows asking or hiding an ask) and its
 * ancestors, then the preferred rows (helpers that failed) while the budget lasts, then the first rows in order up to
 * `slots - 1` (the last slot is the "{n} more" row). Everything shows when that would hide fewer than 2 rows (a "1 more"
 * row saves no room).
 */
export function capRows(
  rows: readonly TreeRow[], t: Tree, slots: number, pinned: ReadonlySet<MemberKey>, prefer: Iterable<MemberKey> = [],
): readonly TreeRow[] {
  if (rows.length <= slots) return rows;
  const inRows = new Set(rows.map((r) => r.key));
  const keep = new Set<MemberKey>();
  const add = (k: MemberKey) => {
    for (let at: MemberKey | null | undefined = k; at && inRows.has(at) && !keep.has(at); at = t.nodes[at]?.parentKey) keep.add(at);
  };
  for (const k of pinned) add(k);
  for (const k of prefer) {
    if (keep.size >= slots - 1) break;
    add(k);
  }
  for (const r of rows) {
    if (keep.size >= slots - 1) break;
    keep.add(r.key);
  }
  const out = rows.filter((r) => keep.has(r.key));
  return rows.length - out.length < 2 ? rows : out;
}

/** The tree with every node's helpers newest first (owner, 2026-11-28: the latest helper on top, under Vixi). The cap,
 *  keyboard order and "{n} more" follow the shown order, so the oldest finished helpers are the ones that fold away. */
export function newestFirst(t: Tree): Tree {
  const nodes = Object.fromEntries(Object.entries(t.nodes).map(([k, n]) => [k, n.children.length > 1 ? { ...n, children: [...n.children].reverse() } : n]));
  return { ...t, nodes };
}

/** Rows whose amber tint asks for a click: an ask of its own, or one hidden under it while it is folded. */
function asking(t: Tree, rows: readonly TreeRow[], expanded: ReadonlySet<MemberKey>): MemberKey[] {
  return rows.filter((r) => {
    const n = t.nodes[r.key];
    return !!n && (n.needs.length > 0 || ((!r.hasChildren || !expanded.has(r.key)) && n.needsBelow > 0));
  }).map((r) => r.key);
}

/** Rows of helpers that failed: kept in view past the cap (while the budget lasts), so a failure never hides in "{n} more". */
function failing(t: Tree, rows: readonly TreeRow[]): MemberKey[] {
  return rows.filter((r) => t.nodes[r.key]?.status === "failed").map((r) => r.key);
}

const COARSE = "(pointer: coarse)";
function subscribeViewport(fn: () => void): () => void {
  window.addEventListener("resize", fn);
  const mq = window.matchMedia?.(COARSE);
  mq?.addEventListener?.("change", fn);
  return () => { window.removeEventListener("resize", fn); mq?.removeEventListener?.("change", fn); };
}
/** dockSlots for this window, re-rendering only when the number changes. */
function useDockSlots(): number {
  return useSyncExternalStore(
    subscribeViewport,
    () => dockSlots(window.innerHeight, !!window.matchMedia?.(COARSE).matches),
    () => DOCK_MIN_SLOTS + 1,
  );
}
const RECENT_COLLAPSE_MS = 10_000;
const ACTIVE: ReadonlySet<TreeStatus> = new Set<TreeStatus>(["queued", "running", "waiting"]);

/* ---------------- a run that ended reads as ended ---------------- */

const settled = new WeakMap<TreeNode, Map<string, TreeNode>>();
/** One stable object per (node, how it shows), so memoised rows only re-render when that changes. */
function settledNode(n: TreeNode, status: TreeStatus, activity: string | null): TreeNode {
  const sig = `${status}\n${activity ?? ""}`;
  let byNode = settled.get(n);
  if (!byNode) settled.set(n, (byNode = new Map()));
  let out = byNode.get(sig);
  if (!out) byNode.set(sig, (out = { ...n, status, activity, waitingOn: null, ...(n.kind === "root" ? {} : { step: null }) }));
  return out;
}

/**
 * The tree as it should read once runs have ended: a helper of a stopped, interrupted or finished run that the feed
 * still shows as queued or working (it never started, or its last event was lost in a restart) reads as stopped, and
 * Vixi's row stops saying "Working with helpers" (with the working dot) when every run it handed work to has stopped.
 * The Run card does the same (run-card.tsx), so the dock, the phone summary and the card agree. Same tree when nothing
 * changes (pure, tested).
 */
export function settleTree(t: Tree, runs: Readonly<Record<string, UiSwarmRun>>, rootLabel?: string, rootStatusText?: (s: SwarmRunStatus) => string): Tree {
  const ended = new Map<string, SwarmRunStatus>();
  let anyActive = false;
  let latest: UiSwarmRun | null = null;
  for (const r of Object.values(runs)) {
    const st = effectiveRunStatus(r);
    if (isSwarmRunActive(st)) anyActive = true;
    else ended.set(r.id, st);
    if (!latest || (r.createdAt ?? 0) >= (latest.createdAt ?? 0)) latest = r;
  }
  let nodes: Record<MemberKey, TreeNode> | null = null;
  let active = t.active;
  for (const n of Object.values(t.nodes)) {
    const st = n.runId ? ended.get(n.runId) : undefined;
    if (!st || n.kind === "root" || n.kind === "earlier" || !ACTIVE.has(n.status)) continue;
    nodes ??= { ...t.nodes };
    nodes[n.key] = settledNode(n, st === "interrupted" ? "interrupted" : "stopped", n.activity);
    active--;
  }
  // Vixi's own row: its live step is the hand-off to helpers, but no run is going any more and the last one stopped.
  const root = t.root;
  const last = latest ? ended.get(latest.id) : undefined;
  const handing = !!rootLabel && root.status === "running" && !!root.activity && (root.activity === rootLabel || root.activity.startsWith(`${rootLabel} · `));
  let newRoot = root;
  if (handing && !anyActive && (last === "stopped" || last === "interrupted" || last === "failed")) {
    newRoot = settledNode(root, last, rootStatusText?.(last) ?? null);
    nodes ??= { ...t.nodes };
    nodes[root.key] = newRoot;
  }
  // Every helper has ended and none finished (a coding agent that could not start): the hand-off row reads "Didn't finish", not "Working".
  if (newRoot === root && handing) {
    const members = Object.values(nodes ?? t.nodes).filter((n) => n.kind !== "root" && n.kind !== "earlier");
    if (members.length && members.every((n) => n.status === "failed")) {
      newRoot = settledNode(root, "failed", rootStatusText?.("failed") ?? null);
      nodes ??= { ...t.nodes };
      nodes[root.key] = newRoot;
    } else if (!anyActive && members.length && members.every((n) => n.status === "done")) {
      // Every helper finished and no run is going: the hand-off row reads "Done" (it kept "Working" after Claude Code had reported, seen 2026-11-23).
      newRoot = settledNode(root, "done", rootStatusText?.("done") ?? null);
      nodes ??= { ...t.nodes };
      nodes[root.key] = newRoot;
    }
  }
  if (!nodes) return t;
  return { ...t, root: newRoot, nodes, active: Math.max(0, active) };
}

/** settleTree for this chat's runs (memoised on the tree and the runs). */
export function useSettledTree(tree: Tree): Tree {
  const t = useT("app.chat.swarm");
  const { state } = useSwarm();
  return useMemo(
    () => settleTree(tree, state.runs, toolLabelText("Working with helpers"), (s) => t(`runStatus.${s}`)),
    [tree, state.runs, t],
  );
}

/** Helpers a person can see: every helper at any depth, not the fold row or what it holds. */
export function countHelpers(t: Tree): number {
  let n = 0;
  for (const x of Object.values(t.nodes)) {
    if (x.kind === "root" || x.kind === "earlier") continue;
    let folded = false;
    for (let at: TreeNode | undefined = t.nodes[x.parentKey ?? ""]; at && !folded; at = t.nodes[at.parentKey ?? ""]) folded = at.kind === "earlier";
    if (!folded) n++;
  }
  return n;
}

/** The tray never folds away by itself: it is how a chat's helpers are reached (their chats, results), also when the chat is
 *  reopened days later. (A 5-minute auto-hide made the helpers vanish on reopen: owner, 2026-11-25.) Kept as a hook so the callers stay. */
export function useStaleTray(_t: Tree, _on = true): boolean {
  return false;
}

/** Every open ask in the tree with a stable id, and who asks. */
export function treeAsks(t: Tree): Array<{ id: string; key: MemberKey; kind: "approval" | "question" }> {
  const out: Array<{ id: string; key: MemberKey; kind: "approval" | "question" }> = [];
  for (const n of Object.values(t.nodes)) {
    for (const a of n.needs) out.push({ id: a.kind === "approval" ? `a:${a.runId}:${a.requestId}` : `q:${a.runId}:${a.messageId}`, key: n.key, kind: a.kind });
  }
  return out;
}

/**
 * The open nodes: `top` always; otherwise the person's choice (`over`), else open while the node works, while an ask
 * waits somewhere under it, or when the chat on screen is under it. Finished subtrees and the fold row start closed.
 */
export function expandedSet(t: Tree, top: MemberKey, over: ReadonlyMap<MemberKey, boolean>, current: MemberKey): Set<MemberKey> {
  const onPath = new Set(treePath(t, current).map((n) => n.key));
  onPath.delete(current);
  const out = new Set<MemberKey>();
  for (const n of Object.values(t.nodes)) {
    if (!n.children.length) continue;
    if (n.key === top) { out.add(n.key); continue; }
    const auto = (n.kind !== "earlier" && ACTIVE.has(n.status)) || n.needsBelow > n.needs.length || onPath.has(n.key);
    if (over.get(n.key) ?? auto) out.add(n.key);
  }
  return out;
}

/** One polite announcement per new ask ("Research flights needs your OK"); asks already open on mount stay quiet. */
export function useAskAnnouncer(tree: Tree, on = true): string {
  const t = useT("app.chat.swarm");
  const [msg, setMsg] = useState("");
  const seen = useRef<ReadonlySet<string> | null>(null);
  const latest = useRef(tree);
  latest.current = tree;
  const sig = useMemo(() => treeAsks(tree).map((a) => a.id).join("\n"), [tree]);
  useEffect(() => {
    if (!on) return;
    const tr = latest.current;
    const asks = treeAsks(tr);
    const prev = seen.current;
    seen.current = new Set(asks.map((a) => a.id));
    if (!prev) return;
    const fresh = asks.filter((a) => !prev.has(a.id));
    if (!fresh.length) return;
    const nameOf = (k: MemberKey) => (k === ROOT_KEY ? t("team.root") : tr.nodes[k]?.name || t("team.root"));
    const text = fresh.map((a) => t(a.kind === "approval" ? "team.asksApproval" : "team.asksQuestion", { name: nameOf(a.key) })).join(" ");
    // The same words twice in a row still need a change for screen readers to speak them.
    setMsg((m) => (m === text ? `${text} ` : text));
  }, [sig, on, t]);
  return msg;
}

export function TeamTree({ variant = "dock", tree: feedTree, current, onOpen, rootKey, onExitUp, onEscape, ref, className }: TeamTreeProps) {
  const t = useT("app.chat.swarm");
  const settled = useSettledTree(feedTree);
  const tree = useMemo(() => newestFirst(settled), [settled]);
  const reduced = useReducedMotion();
  // A helper's own window (desktop app): right-click "Open in New Window", or ⌘/Option-click on its row.
  const tw = useT("app.windows");
  const win = useChatWindows();
  const sid = useSearchParams().get("s");
  const [rowMenu, setRowMenu] = useState<{ key: MemberKey; at: ContextMenuPoint } | null>(null);
  const closeRowMenu = useCallback(() => setRowMenu(null), []);
  const pendingKey = useRef<MemberKey | null>(null);
  const menuTrig = useContextMenuTrigger((at) => { if (pendingKey.current) setRowMenu({ key: pendingKey.current, at }); });
  const canWindow = win.supported && !!sid;
  const openWindowFor = (key: MemberKey) => { if (sid) win.openIn(sid, key === ROOT_KEY ? null : key); };
  const onContextMenu = (e: MouseEvent<HTMLUListElement>) => {
    if (!canWindow) return;
    const li = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
    const key = li?.dataset.key;
    if (!key || tree.nodes[key]?.kind === "earlier") return;
    pendingKey.current = key;
    menuTrig.onContextMenu(e);
  };
  const top = rootKey ?? ROOT_KEY;
  const topNode = tree.nodes[top] as TreeNode | undefined;
  // The tray is a small tree: Vixi is the root row, its helpers (at any depth, newest first: newestFirst) hang under it (owner, 2026-11-25/28).
  const showTop = variant !== "inline";

  const [over, setOver] = useState<ReadonlyMap<MemberKey, boolean>>(() => new Map());
  const collapsedAt = useRef(new Map<MemberKey, number>());
  // A tree shows everything it has: no chevrons, no folding (the helper's own chat has its steps and result).
  const expanded = useMemo(() => (variant === "inline" ? expandedSet(tree, top, over, current) : new Set(Object.values(tree.nodes).filter((n) => n.children.length > 0).map((n) => n.key))), [variant, tree, top, over, current]);
  const flat = useMemo(() => (topNode ? flattenTree(tree, expanded, top) : []), [tree, expanded, top, topNode]);
  // Helpers of earlier turns fold away (no "N finished helpers" row), and a tray whose helpers all finished a while ago goes too.
  const rows = useMemo(() => (showTop ? flat : flat.slice(1)).filter((r) => tree.nodes[r.key]?.kind !== "earlier"), [flat, tree, showTop]);
  const stale = useStaleTray(tree, variant !== "inline");
  const empty = rows.length <= (showTop ? 1 : 0) || !topNode || stale;
  const dockSlotCount = useDockSlots();
  const slots = variant === "dock" ? dockSlotCount : variant === "inline" ? TEAM_CAP + 1 : Infinity;
  const capped = useMemo(() => {
    if (!Number.isFinite(slots) || rows.length <= slots) return rows;
    return capRows(rows, tree, slots, new Set([rows[0]!.key, current, ...asking(tree, rows, expanded)]), failing(tree, rows));
  }, [rows, tree, slots, current, expanded]);
  const hidden = rows.length - capped.length;
  const more = hidden > 0;
  const [all, setAll] = useState(false);
  // What shows (and what the keyboard walks): the capped rows, or all of them after "{n} more".
  const shownRows = all ? rows : capped;
  const [focusKey, setFocusKey] = useState<MemberKey | null>(null);
  const tabKey = shownRows.some((r) => r.key === focusKey) ? focusKey : shownRows.some((r) => r.key === current) ? current : shownRows[0]?.key ?? null;

  const treeRef = useRef<HTMLUListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const live = useRef({ tree, rows: shownRows, expanded, current, top, onOpen });
  live.current = { tree, rows: shownRows, expanded, current, top, onOpen };

  // Rows that were not there when the tree first showed rise in once (a helper that just started).
  const initial = useRef<ReadonlySet<MemberKey> | null>(null);
  if (initial.current === null) initial.current = new Set(empty ? [] : Object.keys(tree.nodes));

  const itemOf = useCallback(
    (key: MemberKey): HTMLElement | null => treeRef.current?.querySelector<HTMLElement>(`[role="treeitem"][data-key="${CSS.escape(key)}"]`) ?? null,
    [],
  );

  const toggle = useCallback((key: MemberKey) => {
    const { expanded: ex, top: tp } = live.current;
    if (key === tp) return;
    const open = ex.has(key);
    if (open) {
      collapsedAt.current.set(key, Date.now());
      // Focus inside the closing group would be lost: it moves to the row that closed.
      const li = itemOf(key);
      const a = typeof document !== "undefined" ? document.activeElement : null;
      if (li && a && a !== li && li.contains(a)) { setFocusKey(key); li.focus(); }
    }
    setOver((o) => new Map(o).set(key, !open));
  }, [itemOf]);

  const openKey = useCallback((key: MemberKey) => {
    const n = live.current.tree.nodes[key];
    if (!n) return;
    if (n.kind === "earlier") { toggle(key); return; } // the fold row only folds
    live.current.onOpen(key, (itemOf(key)?.firstElementChild as HTMLElement | null) ?? null);
  }, [itemOf, toggle]);

  const focusRow = useCallback((key: MemberKey) => {
    setFocusKey(key);
    itemOf(key)?.focus();
  }, [itemOf]);

  useImperativeHandle(ref, () => ({
    focusCurrent() {
      const { rows: rs, current: cur } = live.current;
      const key = rs.some((r) => r.key === cur) ? cur : rs[0]?.key;
      const li = key ? itemOf(key) : null;
      if (!key || !li) return false;
      setFocusKey(key);
      li.focus();
      return true;
    },
  }), [itemOf]);

  // A new ask re-opens the way to it, unless the person folded that node in the last 10 s (their choice stands).
  const askSig = useMemo(() => treeAsks(tree).map((a) => a.id).join("\n"), [tree]);
  const seenAsks = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const ids = askSig ? askSig.split("\n") : [];
    const prev = seenAsks.current;
    seenAsks.current = new Set(ids);
    if (!prev || !ids.some((id) => !prev.has(id))) return;
    const now = Date.now();
    const path = needsPathKeys(live.current.tree);
    setOver((o) => {
      let next: Map<MemberKey, boolean> | null = null;
      for (const k of path) {
        if (o.get(k) !== false || now - (collapsedAt.current.get(k) ?? 0) < RECENT_COLLAPSE_MS) continue;
        next ??= new Map(o);
        next.delete(k);
      }
      return next ?? o;
    });
  }, [askSig]);

  // The dock opens with .vx-collapse when the first helper appears (shown at once when the chat already had helpers).
  const [shown, setShown] = useState(!empty);
  useEffect(() => {
    if (empty) { setShown(false); return; }
    if (shown) return;
    void dockRef.current?.offsetHeight; // lay out the closed state first, so the opening animates
    setShown(true);
  }, [empty, shown]);

  // Rows coming and going glide the height (expanding groups animate themselves, so the tween sees no jump there).
  useHeightTween(boxRef, variant === "sheet" ? 0 : `${shownRows.length}|${all}|${more}`);

  // Hairlines: under the pinned root row once the list scrolls, above "Show all" while more rows sit below.
  const edges = useCallback(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const rootRow = sc.querySelector<HTMLElement>(".tm-row[data-root]");
    if (rootRow) rootRow.dataset.scrolled = String(sc.scrollTop > 0);
    if (moreRef.current) moreRef.current.dataset.edge = String(sc.scrollHeight - sc.clientHeight - sc.scrollTop > 1);
  }, []);
  useLayoutEffect(edges, [edges, shownRows.length, all, more]);
  useEffect(() => {
    const el = treeRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [edges, empty]);

  // The chat on screen stays in view inside the capped list (below the pinned root row).
  useEffect(() => {
    const sc = scrollRef.current;
    const row = itemOf(current)?.firstElementChild as HTMLElement | null | undefined;
    if (!sc || !row || sc.scrollHeight <= sc.clientHeight) return;
    const s = sc.getBoundingClientRect(), r = row.getBoundingClientRect();
    const pinned = showTop && current !== top ? sc.querySelector<HTMLElement>(".tm-row[data-root]")?.offsetHeight ?? 0 : 0;
    const y = r.top - s.top + sc.scrollTop;
    const to = y - pinned < sc.scrollTop ? y - pinned : y + r.height > sc.scrollTop + sc.clientHeight ? y + r.height - sc.clientHeight : null;
    if (to !== null) sc.scrollTo({ top: to, behavior: reduced ? "auto" : "smooth" });
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  const announce = useAskAnnouncer(tree, variant === "dock");
  const baseId = useId();
  const hintId = `${baseId}-hint`;

  if (empty || !topNode) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
    const key = li?.dataset.key;
    if (!li || !key || !e.currentTarget.contains(li)) return;
    if (e.key === "Escape") {
      // From a helper's chat, Esc goes back to the main chat; in the main chat it hands focus back to the composer.
      if (showTop && live.current.current !== top) { e.preventDefault(); e.stopPropagation(); live.current.onOpen(top, null); return; }
      if (onEscape) { e.preventDefault(); e.stopPropagation(); onEscape(); }
      return; // else the sheet's dialog closes itself
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const r = treeKey(shownRows, tree, key, e.key, expanded, getComputedStyle(li).direction === "rtl");
    if (!r) return;
    e.preventDefault();
    if (r.exitUp) { onExitUp?.(); return; }
    if (r.toggle) toggle(r.toggle);
    if (r.focus && r.focus !== key) focusRow(r.focus);
    if (r.open) openKey(r.open);
  };
  const onClick = (e: MouseEvent<HTMLUListElement>) => {
    const target = e.target as HTMLElement;
    const li = target.closest<HTMLElement>('[role="treeitem"]');
    const key = li?.dataset.key;
    if (!li || !key || !e.currentTarget.contains(li)) return;
    if (canWindow && rowClickIntent(e, true) === "window" && tree.nodes[key]?.kind !== "earlier") { openWindowFor(key); return; }
    setFocusKey(key);
    if (target.closest("[data-tm-chev]") && variant === "inline") toggle(key);
    else openKey(key);
  };

  const indentOf = (level: number) => level - 1;
  const onScreen = new Set(shownRows.map((r) => r.key));
  const listed = more && !all ? new Set(rows.map((r) => r.key)) : null;
  // Rows past the cap stay mounted (no remount when "{n} more" opens) but hidden from layout and the accessibility tree.
  const capHidden = (key: MemberKey) => !!listed?.has(key) && !onScreen.has(key);
  const item = (key: MemberKey, level: number, index: number): ReactNode => {
    const n = tree.nodes[key];
    if (!n) return null;
    const kids = n.children;
    const open = expanded.has(key);
    const id = `${baseId}-r-${key.replace(/\s+/g, "_")}`;
    // The computer is named in the helper's own chat; a row says nothing about it (one place per thing).
    const device = null, os = null;
    return (
      <li
        key={key} role="treeitem" className="tm-item" data-key={key} aria-level={level} aria-labelledby={id}
        aria-expanded={variant === "inline" && kids.length && key !== top ? open : undefined} aria-selected={showTop ? key === current : undefined} aria-current={key === current ? "page" : undefined}
        tabIndex={key === tabKey ? 0 : -1} style={index >= 0 ? ({ "--vx-i": Math.min(index, 8) } as CSSProperties) : undefined}
        hidden={capHidden(key) || undefined}
      >
        <TeamRow
          node={n} variant={variant} id={id} indent={indentOf(level)} hasChildren={kids.length > 0} expanded={open}
          current={key === current} fresh={!initial.current?.has(key)} target={variant !== "inline" && onScreen.has(key)} count={n.kind === "earlier" ? kids.length : 0} os={os} device={device}
          detail={false} detailId={`${id}-d`} single={false}
        />
        {kids.length > 0 && key !== top && (
          <div className="vx-collapse tm-group" data-open={open} inert={!open || undefined}>
            <ul role="group">{kids.map((c, i) => item(c, level + 1, i))}</ul>
          </div>
        )}
        {kids.length > 0 && key === top && <ul role="group" className="tm-top-group">{kids.filter((c) => tree.nodes[c]?.kind !== "earlier").map((c, i) => item(c, level + 1, i))}</ul>}
      </li>
    );
  };

  const body = (
    <div ref={boxRef} className="tm-box">
            <div ref={scrollRef} className="tm-scroll" onScroll={edges}>
        <ul
          ref={treeRef} role="tree" className="tm-tree" aria-describedby={hintId}
          aria-label={variant === "inline" ? t("team.helpersOf", { name: topNode.name }) : t("dock.label")}
          onKeyDown={onKeyDown} onClick={onClick} onContextMenu={onContextMenu}
        >
          {showTop ? item(top, 1, -1) : topNode.children.filter((c) => tree.nodes[c]?.kind !== "earlier").map((c, i) => item(c, 1, i))}
        </ul>
      </div>
      {more && (
        <button ref={moreRef} type="button" className="tm-more" onClick={() => setAll(!all)} data-testid="team-show-all">
          {all ? t("team.showLess") : t("team.showMore", { count: hidden })}
        </button>
      )}
      {canWindow && <ContextMenu at={rowMenu?.at ?? null} label={tw("rowActions")} onClose={closeRowMenu} items={rowMenu ? [{ id: "new-window", testid: "helper-new-window", label: tw("openInNew"), icon: <UiGlyph name="window" className="size-4" />, onSelect: () => openWindowFor(rowMenu.key) }] : []} />}
      {variant !== "inline" && <TrayResume />}
      <span id={hintId} hidden>{t("team.navHint")}</span>
    </div>
  );

  // Inline (a helper's own helpers, in its chat): the chevron column only when one of its rows can open, so a flat list
  // starts at the card's edge.
  const nest = variant !== "inline" || shownRows.some((r) => r.hasChildren);
  if (variant !== "dock") {
    return (
      <div className={cx("tm", className)} data-variant={variant} data-capped={more || undefined} data-all={all || undefined} data-flat={!nest || undefined} data-testid={`team-tree-${variant}`}>
        {body}
      </div>
    );
  }
  return (
    <div
      ref={dockRef} className={cx("tm tm-dock vx-collapse", className)} data-open={shown} data-variant="dock"
      data-capped={more || undefined} data-all={all || undefined} data-testid="team-tree"
    >
      <div>
        <div className="tm-dock-in">{body}</div>
        <span className="sr-only" aria-live="polite" data-testid="team-announce">{announce}</span>
      </div>
    </div>
  );
}
