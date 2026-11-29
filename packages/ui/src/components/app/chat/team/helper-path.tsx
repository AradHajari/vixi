"use client";
// Who asks, and where it sits in the helper tree (docs/handoffs/subagent-tree/ui.md §7.5), on every ask card:
//   [helpers] Helper   Vixi › Research flights › Check prices   [Mac mini]
// 13 px muted, the asker (last) in text 500. Deeper than 3 levels the middle folds to "…" (the full path is in the title and
// the aria-label). Each step opens that chat (Vixi = the main chat), so from the root chat one tap jumps to the asker.
// Names keep their own direction (<bdi>: an Arabic goal on an English page and the reverse, cut at their own end); the
// "›" never mirrors with its neighbours (it turns only with the page: "‹" on an RTL page). A path too long for its line
// folds its middle to "…" ("Vixi › … › Clean the old build folder") instead of cutting every step to a stub ("Vixi › Bu… ›
// Clean…"): the text is measured, and it unfolds again when there is room.
// The path comes from the store (members' parents), else the ask's own `path` (wire §14.1, before the members are
// known), else the old goal line.
import { memo, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { memberKey, parseMemberKey, ROOT_KEY, type MemberKey, type SwarmApproval, type SwarmPathStep, type SwarmState, type UiSwarmMember } from "@hermes/client";
import { goalTitle } from "../../../../lib/swarm-ui";
import { useT } from "../../../i18n/provider";
import { cx } from "../../../ui";
import { useSwarm } from "../swarm/context";
import { DeviceChip, HelpersGlyph } from "../swarm/device-chip";
import { useTeamFocus } from "./focus";
import "./asks.css";

/** One step of a path: `key` null = the folded "…". */
export interface PathSeg { key: MemberKey | null; name: string; full: string }

const ROOTS = new Set(["", "root", "user"]);

/** A member's chain inside its run, root's helper first (parents the store does not know end the chain, as in the tree). */
function chainFromStore(s: SwarmState, runId: string, memberId: string): Array<{ id: string; goal: string }> {
  const run = s.runs[runId];
  const out: Array<{ id: string; goal: string }> = [];
  const seen = new Set<string>();
  let m: UiSwarmMember | undefined = run?.members[memberId];
  while (m && !seen.has(m.id) && m.kind !== "root") {
    seen.add(m.id);
    out.unshift({ id: m.id, goal: m.goal });
    m = m.parentId && !ROOTS.has(m.parentId) ? run!.members[m.parentId] : undefined;
  }
  return out;
}

/**
 * The full path of an ask or a member, Vixi first, the asker last. `title` shortens a goal (goalTitle). Pure (tested).
 * Falls back to the ask's wire `path`, then to its goal alone (with "…" when its depth says there is more above).
 */
export function askPath(
  s: SwarmState, rootName: string, runId: string | null, memberId: string | null,
  a?: Pick<SwarmApproval, "goal" | "path" | "depth"> | null, title: (goal: string) => string = goalTitle,
): PathSeg[] {
  const root: PathSeg = { key: ROOT_KEY, name: rootName, full: rootName };
  const seg = (id: string, goal: string): PathSeg => {
    const name = title(goal) || goal.trim() || id;
    return { key: runId ? memberKey(runId, id) : null, name, full: goal.trim() || name };
  };
  const known = runId && memberId ? chainFromStore(s, runId, memberId) : [];
  const wire = Array.isArray(a?.path) ? (a!.path as SwarmPathStep[]).filter((p) => p && typeof p.member_id === "string") : [];
  // The longer of the two wins: the store may not know the asker's parents yet; the wire may be absent (older instance).
  if (known.length && known.length >= wire.length) return [root, ...known.map((m) => seg(m.id, m.goal))];
  if (wire.length) return [root, ...wire.map((p) => seg(p.member_id, String(p.goal ?? "")))];
  if (!memberId && !a?.goal) return [root];
  const goal = String(a?.goal ?? "");
  const deep = typeof a?.depth === "number" && a.depth > 1;
  return [root, ...(deep ? [{ key: null, name: "…", full: "…" }] : []), seg(memberId ?? "", goal)];
}

/** What shows: up to 3 steps as is; deeper, the middle folds ("Vixi › … › Find flights › Check prices", compact keeps only the ends). */
export function foldPath(path: PathSeg[], compact = false): PathSeg[] {
  if (path.length <= 3) return path;
  const gap: PathSeg = { key: null, name: "…", full: path.slice(1, compact ? -1 : -2).map((p) => p.full).join(" › ") };
  return compact ? [path[0]!, gap, path[path.length - 1]!] : [path[0]!, gap, path[path.length - 2]!, path[path.length - 1]!];
}

/** Only the ends: Vixi › … › the asker (the folded middle keeps every name in its title). Paths of 2 steps stay whole. */
export function foldEnds(path: PathSeg[]): PathSeg[] {
  if (path.length <= 2) return path;
  const mid = path.slice(1, -1);
  if (mid.length === 1 && mid[0]!.key === null) return path;
  return [path[0]!, { key: null, name: "…", full: mid.map((p) => p.full).join(" › ") }, path[path.length - 1]!];
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
const fontOf = (el: Element): string => { const cs = getComputedStyle(el); return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; };

/**
 * Whether `names` fit on the path's line as whole steps (separators and gaps included): the room is the line's width, less
 * the glyph, "Helper" and the device chip when the path shares their line. True while it can't be measured (no canvas, SSR).
 */
function useFits(crumbs: RefObject<HTMLSpanElement | null>, names: string[], on: boolean): boolean {
  const [fits, setFits] = useState(true);
  const key = names.join("\u0000");
  useLayoutEffect(() => {
    const el = crumbs.current;
    const row = el?.parentElement;
    if (!on || !el || !row || typeof ResizeObserver === "undefined") { setFits(true); return; }
    if (measureCtx === undefined) { try { measureCtx = document.createElement("canvas").getContext("2d"); } catch { measureCtx = null; } }
    const ctx = measureCtx;
    if (!ctx) return;
    const check = () => {
      const segs = el.querySelectorAll(".ask-seg-t");
      const first = segs[0], last = segs[segs.length - 1];
      if (!first || !last) return;
      const body = fontOf(first), lead = fontOf(last);
      ctx.font = body;
      const sep = ctx.measureText("›").width;
      let need = (names.length - 1) * (sep + 8);
      names.forEach((n, i) => { ctx.font = i === names.length - 1 ? lead : body; need += ctx.measureText(n).width; });
      const cs = getComputedStyle(row);
      const gap = parseFloat(cs.columnGap) || 0;
      let room = row.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      if (getComputedStyle(el).flexBasis !== "100%") {
        for (const c of Array.from(row.children)) if (c !== el && c instanceof HTMLElement && c.offsetParent !== null) room -= c.offsetWidth + gap;
      }
      setFits(need <= room + 0.5);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(row);
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", check);
    return () => { ro.disconnect(); fonts?.removeEventListener?.("loadingdone", check); };
  }, [crumbs, key, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return fits;
}

export interface HelperPathProps {
  /** The member (`${runId}:${memberId}`); or give the ask. */
  memberKey?: MemberKey | null;
  /** The ask (its run, member, wire path, goal, node). */
  a?: (SwarmApproval & { runId?: string }) | null;
  /** Pinned cards: no "Helper" label and no device chip; folds to the two ends. */
  compact?: boolean;
  className?: string;
}

export const HelperPath = memo(function HelperPath({ memberKey: key, a, compact = false, className }: HelperPathProps) {
  const ts = useT("app.chat.swarm");
  const { state } = useSwarm();
  const focus = useTeamFocus();
  const fromKey = key && key !== ROOT_KEY ? parseMemberKey(key) : null;
  const runId = fromKey?.runId ?? a?.runId ?? (typeof a?.swarm_run_id === "string" ? a.swarm_run_id : null);
  const memberId = fromKey?.memberId ?? a?.member_id ?? null;
  const path = askPath(state, ts("team.root"), runId, memberId, a);
  const whole = foldPath(path, compact);
  const ends = foldEnds(whole);
  const crumbs = useRef<HTMLSpanElement>(null);
  const fits = useFits(crumbs, whole.map((s) => s.name), ends !== whole);
  const shown = fits ? whole : ends;
  const asker = path[path.length - 1]!;
  const above = path.slice(0, -1).map((p) => p.name).join(" › ");
  const label = ts("team.pathLabel", { name: asker.name, path: above || ts("team.root") });
  const full = path.map((p) => p.name).join(" › ");
  const node = a?.node ?? (runId && memberId ? state.runs[runId]?.members[memberId]?.node : null) ?? null;
  const go = (k: MemberKey, e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    focus.open(k, e.currentTarget);
  };
  return (
    <div className={cx("ask-path", compact && "is-compact", className)} data-testid="helper-path">
      <HelpersGlyph className="ask-glyph" />
      {!compact && <span className="ask-who">{ts("helperAsks")}</span>}
      <span ref={crumbs} className="ask-crumbs" role="group" aria-label={label} title={full} data-depth={path.length - 1}>
        {shown.map((s, i) => {
          const last = i === shown.length - 1;
          // A step = its separator + the step, so a narrow card can drop the parent step whole (CSS) and keep the ends.
          const kind = last ? "last" : s.key === ROOT_KEY ? "root" : s.key === null ? "gap" : i === shown.length - 2 && shown.length > 3 ? "parent" : "mid";
          return (
            <span key={`${s.key ?? "gap"}:${i}`} className="ask-step" data-kind={kind}>
              {i > 0 && <span className="ask-sep" dir="ltr" aria-hidden>›</span>}
              {s.key === null ? (
                <span className="ask-gap" title={s.full} aria-hidden>…</span>
              ) : (
                <button
                  type="button" className="ask-seg" aria-current={s.key === focus.focus ? "page" : undefined} title={s.full}
                  aria-label={s.key !== ROOT_KEY ? ts("team.open", { name: s.name }) : focus.focus !== ROOT_KEY ? ts("team.backToVixi") : undefined}
                  onClick={(e) => go(s.key!, e)} data-testid="helper-path-step"
                >
                  <bdi className="ask-seg-t">{s.name}</bdi>
                </button>
              )}
            </span>
          );
        })}
      </span>
      {!compact && <DeviceChip node={node} />}
    </div>
  );
});
