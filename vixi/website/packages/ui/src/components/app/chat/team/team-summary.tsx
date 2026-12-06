"use client";
// Phones (640 px and narrower, docs/handoffs/subagent-tree/ui.md §7.2): one 44 px summary row under the composer
// instead of the tree, so typing never makes the composer jump. "Vixi · 3 helpers · 2 working", amber and leading with
// "Needs you" while an ask waits. A tap opens the whole tree in a bottom sheet (Modal: slides up, Back closes it);
// choosing a row closes the sheet, then opens that chat. TeamDock picks the summary or the dock tree by width.
import { useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { EARLIER_KEY, openQuestions, type MemberKey, type Tree, type UiSwarmRun } from "@hermes/client";
import { useT } from "../../../i18n/provider";
import { Modal, cx } from "../../../ui";
import { UiGlyph } from "../tool-icons";
import { TeamTree, countHelpers, useAskAnnouncer, useSettledTree, useStaleTray, type TeamTreeHandle } from "./team-tree";
import { HelperMark } from "./dock-detail";
import "./team.css";

/**
 * A helper that is working: running, or waiting in the middle of its task (on a message or its own helpers). One that
 * waits for the person (`asking`: its own approval or question is open) is not working: it waits for you, and the
 * "Needs you" badge counts it. A queued one has not started. The Run card's header and the phone summary count with
 * this, so they always agree.
 */
export const isWorking = (status: string, asking = false): boolean => !asking && (status === "running" || status === "waiting");
/** Working helpers in the whole tree (every run of the chat; Vixi itself and the fold row are not helpers). */
export function treeWorking(tree: Tree): number {
  let n = 0;
  for (const node of Object.values(tree.nodes)) if (node.kind !== "root" && node.kind !== "earlier" && isWorking(node.status, node.needs.length > 0)) n++;
  return n;
}
/** Helpers that failed in this chat's current work (finished runs folded into "N finished helpers" are old news). */
export function treeFailed(tree: Tree): number {
  let n = 0;
  const walk = (key: MemberKey) => {
    const node = tree.nodes[key];
    if (!node || key === EARLIER_KEY) return;
    if (node.kind !== "root" && node.status === "failed") n++;
    for (const c of node.children) walk(c);
  };
  walk(tree.root.key);
  return n;
}
/** The helpers of a run that wait for the person: an open approval or question of their own (the tree's `needs`). */
export function askingMembers(run: UiSwarmRun): Set<string> {
  const out = new Set<string>();
  for (const a of run.approvals) if (a.member_id && run.members[a.member_id]) out.add(a.member_id);
  for (const q of openQuestions(run)) { const m = q.from_id ? run.members[q.from_id] : undefined; if (m && m.kind !== "root") out.add(m.id); }
  return out;
}

const PHONE = "(max-width: 640px)";
function subscribePhone(cb: () => void) {
  const m = window.matchMedia(PHONE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}
/** True at phone width (640 px and narrower): the composer shows TeamSummary instead of the dock tree. */
export function useTeamCompact(): boolean {
  return useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE).matches, () => false);
}

export interface TeamSummaryProps {
  tree: Tree;
  current: MemberKey;
  onOpen: (key: MemberKey, el: HTMLElement | null) => void;
  /** ↑ on the row (back to the composer). */
  onExitUp?: () => void;
  /** Esc on the row (focus the composer). */
  onEscape?: () => void;
  ref?: Ref<TeamTreeHandle>;
  className?: string;
}

export function TeamSummary({ tree: feedTree, current, onOpen, onExitUp, onEscape, ref, className }: TeamSummaryProps) {
  const t = useT("app.chat.swarm");
  // A run that ended reads as ended here too (no working dot, no "working" count): the same view as the dock and the card.
  const tree = useSettledTree(feedTree);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const stale = useStaleTray(tree);
  const shownCount = countHelpers(tree);
  const empty = shownCount === 0 || stale;
  const asks = tree.root.needsBelow;
  const working = tree.active > 0 || tree.root.status === "running";
  const announce = useAskAnnouncer(tree, !empty);

  useImperativeHandle(ref, () => ({
    focusCurrent() {
      if (!btn.current) return false;
      btn.current.focus();
      return true;
    },
  }), []);

  // Opens with .vx-collapse when the first helper appears, like the dock.
  const [shown, setShown] = useState(!empty);
  useEffect(() => {
    if (empty) { setShown(false); setOpen(false); return; }
    if (shown) return;
    void wrap.current?.offsetHeight;
    setShown(true);
  }, [empty, shown]);
  // The "Needs you" badge pops only for an ask that arrives while the row is already on screen. On first paint (and while
  // the row opens) it comes with the row, so nothing animates inside the opening clip (Android's WebView left the row
  // half drawn until something repainted it).
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!shown) { setSettled(false); return; }
    const h = setTimeout(() => setSettled(true), 400);
    return () => clearTimeout(h);
  }, [shown]);
  // The sheet starts at its title, not on the close button (a tap that opens it must not draw a focus ring; WebKit shows
  // one for the dialog's own first focus). Tab goes on to Close and the rows.
  useEffect(() => {
    if (!open) return;
    const title = wrap.current?.querySelector<HTMLElement>("dialog .modal-title");
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }, [open]);

  if (empty) return null;
  const busy = treeWorking(tree);
  // One helper: its own title (tap opens its row); several: "3 helpers · 1 working". No row for the lead.
  const only = shownCount === 1 ? Object.values(tree.nodes).find((n) => n.kind !== "root" && n.kind !== "earlier") ?? null : null;
  const count = only ? only.name : busy > 0 ? t("team.summary", { count: shownCount, working: busy }) : t("helpers", { count: shownCount });
  const label = count;
  const badge = asks > 0 ? (asks === 1 ? t("team.needsYou") : t("team.needsYouCount", { count: asks })) : null;
  // Failures never hide behind the row: "1 didn't finish" in the run card's danger badge, after any "Needs you".
  const failed = treeFailed(tree);
  const failedBadge = failed > 0 ? t("team.failedCount", { count: failed }) : null;
  const spoken = [badge, failedBadge, label].filter(Boolean).join(". ");

  return (
    <div ref={wrap} className={cx("tm tm-dock vx-collapse", className)} data-open={shown} data-variant="summary" data-testid="team-summary">
      <div>
        <div className="tm-dock-in">
          <button
            ref={btn} type="button" className="tm-summary" data-needs={asks > 0 || undefined} aria-haspopup="dialog" aria-expanded={open}
            aria-label={spoken} onClick={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && onExitUp) { e.preventDefault(); onExitUp(); }
              else if (e.key === "Escape" && onEscape) { e.preventDefault(); onEscape(); }
            }}
          >
            <HelperMark status={asks > 0 ? "waiting" : working ? "running" : only?.status ?? (treeFailed(tree) > 0 ? "failed" : "done")} />
            {badge && <NeedsBadge text={badge} pop={settled} />}
            {failedBadge && <span className="badge badge-danger tm-badge" data-testid="team-failed">{failedBadge}</span>}
            {/* Each part keeps its own direction: in Arabic "7 مساعدين" stays one phrase after "Vixi ·". */}
            <span className="tm-summary-text" dir="auto"><bdi>{count}</bdi></span>
            <UiGlyph name="chevron" className="tm-up" strokeWidth={2} />
          </button>
        </div>
        <span className="sr-only" aria-live="polite">{announce}</span>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title={t("dock.label")}>
        <TeamTree
          variant="sheet" tree={feedTree} current={current}
          onOpen={(key) => { setOpen(false); onOpen(key, null); }}
        />
      </Modal>
    </div>
  );
}

/** Decides once, when it mounts, whether it pops (vx-pop): later count changes never replay it. */
function NeedsBadge({ text, pop }: { text: string; pop: boolean }) {
  const [anim] = useState(pop);
  return <span className={cx("badge badge-warn tm-badge", anim && "vx-pop")}>{text}</span>;
}

export type TeamDockProps = Omit<TeamSummaryProps, "className"> & { className?: string };

/** What the composer shows under its card: the dock tree, or the summary row at phone width. */
export function TeamDock(props: TeamDockProps) {
  const compact = useTeamCompact();
  return compact ? <TeamSummary {...props} /> : <TeamTree variant="dock" {...props} />;
}
