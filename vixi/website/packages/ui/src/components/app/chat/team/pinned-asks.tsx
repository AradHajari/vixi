"use client";
// Other helpers' asks while you are in one helper's chat (docs/handoffs/subagent-tree/ui.md §7.5): compact approval cards
// (what · who and where · Deny / Allow) in the composer's `above` slot, so nothing that waits for you is ever off screen.
// The helper you are in shows its own asks and its sub-helpers' inline in its chat, so they are left out here (`exclude`). At most two show;
// the rest are one "{n} more need you" row that goes back to the main chat at the first ask. An ask answered anywhere
// crossfades to how it ended in place, then the row folds away after 3 s (.vx-collapse), so nothing jumps.
import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { inSubtree, parseMemberKey, ROOT_KEY, subtreeIds, type MemberKey } from "@hermes/client";
import { useT } from "../../../i18n/provider";
import { useReducedMotion } from "../reveal";
import { UiGlyph } from "../tool-icons";
import { useSwarm } from "../swarm/context";
import { HelperApprovalCard, useAskHistory, type AnswerAsk, type AskRef } from "../swarm/helper-approval-card";
import { useTeamFocus } from "./focus";
import "./asks.css";

/** How long an answered ask stays readable before its row folds away. */
export const PINNED_LINGER_MS = 3000;
/** The fold itself (--t-3); the row leaves the list after it. */
const FOLD_MS = 320;
export const PINNED_MAX = 2;
/** Phones keep the thread in view: one pinned card, the rest in the "more" row. */
const NARROW = "(max-width: 640px)";
function useNarrow(): boolean {
  return useSyncExternalStore(
    (f) => {
      if (typeof matchMedia === "undefined") return () => undefined;
      const m = matchMedia(NARROW);
      m.addEventListener("change", f);
      return () => m.removeEventListener("change", f);
    },
    () => typeof matchMedia !== "undefined" && matchMedia(NARROW).matches,
    () => false,
  );
}

/** A card the person can reach now: laid out, not in an inert subtree (the main thread under a helper's chat), not hidden. */
export function reachable(el: HTMLElement): boolean {
  if (el.offsetParent === null || el.closest("[inert]")) return false;
  const cv = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
  return typeof cv === "function" ? cv.call(el, { visibilityProperty: true }) : getComputedStyle(el).visibility !== "hidden";
}
/**
 * Scrolls the main chat to an ask's card once it is on screen (after the helper chat closed), and focuses it. The
 * close lands a few frames later (history.back / replace, then the thread's inert + hidden are lifted), so it waits
 * for a copy of the card it can reach (focus inside an inert subtree is a no-op, and would leave focus on <body>).
 */
export function scrollToAsk(requestId: string, reduced: boolean, tries = 90): void {
  if (typeof document === "undefined") return;
  const el = [...document.querySelectorAll<HTMLElement>(`[data-ask="${CSS.escape(requestId)}"]`)]
    .find((x) => !x.closest('[data-testid="pinned-asks"], [data-testid="member-layer"]') && reachable(x));
  if (el) {
    el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
    return;
  }
  if (tries > 0) requestAnimationFrame(() => scrollToAsk(requestId, reduced, tries - 1));
}

export const PinnedAsks = memo(function PinnedAsks({ exclude, onAnswer, max = PINNED_MAX }: {
  /** The helper whose chat is open (its own asks are inline there). ROOT_KEY shows nothing: the main chat has them all.
   *  `max`: cards shown before the "{n} more need you" row (2; 1 on phones). */
  exclude: MemberKey;
  onAnswer?: AnswerAsk;
  max?: number;
}) {
  const ts = useT("app.chat.swarm");
  const { state } = useSwarm();
  const focus = useTeamFocus();
  const reduced = useReducedMotion();
  const narrow = useNarrow();
  const runs = state.runs;
  const open = useMemo<AskRef[]>(() => {
    if (exclude === ROOT_KEY) return [];
    const seen = new Set<string>();
    const out: AskRef[] = [];
    // The open helper's own asks and its sub-helpers' (any depth) are inline in its chat (HelperAsks).
    const ex = parseMemberKey(exclude);
    const exRun = ex ? runs[ex.runId] : undefined;
    const sub = ex && exRun ? subtreeIds(exRun, ex.memberId) : null;
    for (const run of Object.values(runs)) {
      for (const a of run.approvals) {
        if (seen.has(a.request_id) || (ex && sub && run.id === ex.runId && inSubtree(sub, ex.memberId, a))) continue;
        seen.add(a.request_id);
        out.push({ a, runId: run.id });
      }
    }
    return out;
  }, [runs, exclude]);
  const entries = useAskHistory(open, PINNED_LINGER_MS + FOLD_MS);
  const limit = narrow ? Math.min(max, 1) : max;
  const shown = entries.slice(0, limit);
  const more = entries.slice(limit).filter((x) => x.open);
  if (!entries.length) return null;
  // "{n} more need you" goes to the first of those (the main chat shows them all) and puts focus on its card.
  const first = more[0] ?? entries.find((x) => x.open) ?? entries[0]!;
  const goFirst = () => {
    focus.close();
    scrollToAsk(first.a.request_id, reduced);
  };
  return (
    <div className="ask-pins" data-testid="pinned-asks" role="region" aria-label={ts("team.needsYouCount", { count: entries.filter((x) => x.open).length })}>
      {shown.map((x) => {
        const run = runs[x.runId];
        return run ? <PinnedRow key={x.a.request_id} open={x.open} goneAt={x.goneAt}><HelperApprovalCard a={x.a} run={run} compact onAnswer={onAnswer} /></PinnedRow> : null;
      })}
      {more.length > 0 && (
        <button type="button" className="ask-more vx-fade" onClick={goFirst} data-testid="pinned-more">
          <span className="dot" aria-hidden />
          <span className="min-w-0 truncate">{ts("team.moreNeedYou", { count: more.length })}</span>
          <UiGlyph name="chevron" />
        </button>
      )}
    </div>
  );
});

/** One pinned row: open while its ask waits or for 3 s after it ended, then it folds (height, --t-3). */
function PinnedRow({ open, goneAt, children }: { open: boolean; goneAt: number | null; children: ReactNode }) {
  const [folded, setFolded] = useState(false);
  // A row that appears opens with the collapse (no 110 px jump, e.g. back from a deeper helper's chat): it mounts shut
  // and opens on the next frame, so the chat above it eases up with it.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { const r = requestAnimationFrame(() => setMounted(true)); return () => cancelAnimationFrame(r); }, []);
  useEffect(() => {
    if (open || goneAt === null) { setFolded(false); return; }
    const h = setTimeout(() => setFolded(true), Math.max(0, goneAt + PINNED_LINGER_MS - Date.now()));
    return () => clearTimeout(h);
  }, [open, goneAt]);
  return (
    <div className="vx-collapse" data-open={mounted && !folded} aria-hidden={folded || undefined} inert={folded || undefined} data-testid="pinned-ask">
      <div>{children}</div>
    </div>
  );
}
