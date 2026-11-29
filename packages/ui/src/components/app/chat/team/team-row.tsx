"use client";
// One row of the helper tree (team-tree.tsx; docs/handoffs/subagent-tree/ui.md §7.1): indent guide, chevron, status
// dot, name, what it does now (throttled, then crossfaded in place), the "needs you" badge and the device. Memoised on
// its TreeNode plus primitives: buildTree reuses a node object while nothing about it changed, so a tool event
// re-renders only the row it is about. Clicks and keys are handled once by the tree (event delegation).
import { memo, useRef, type CSSProperties } from "react";
import { swarmMs, type SwarmWaitingOn, type TreeNode } from "@hermes/client";
import type { DeviceOs } from "../../../../lib/swarm-ui";
import { useLocale, useT } from "../../../i18n/provider";
import type { Translator } from "../../../../lib/i18n/format";
import { toolLabelText, toolTargetText } from "../../../../lib/tool-text";
import { cx } from "../../../ui";
import { useCrossfade } from "../live/motion";
import { UiGlyph } from "../tool-icons";
import { OsGlyph } from "../swarm/device-chip";
import { useThrottledText } from "./throttle";
import { DockMeta, HelperMark, RootMeta, useRowPhrase } from "./dock-detail";
import "../chat.css"; // .ct-chev
import "../swarm/swarm.css"; // .sw-dot, .sw-chip

export type TeamVariant = "dock" | "inline" | "sheet";

export interface TeamRowProps {
  node: TreeNode;
  variant: TeamVariant;
  /** Labels the treeitem (aria-labelledby): the row's own text, never its subtree's. */
  id: string;
  /** Visual indent steps (0 = the root and its helpers). */
  indent: number;
  hasChildren: boolean;
  expanded: boolean;
  /** The chat on screen (who the composer talks to). */
  current: boolean;
  /** Arrived after the tree first showed: rises in once. */
  fresh: boolean;
  /** Carries `data-team-key` (the zoom-back / flash target): one visible element per key, so dock and sheet rows only,
   *  and only while not folded away. */
  target: boolean;
  /** The fold row: how many finished helpers it holds. */
  count: number;
  /** Device column: null = none (the root, the fold row). `device` null = Vixi cloud. */
  os: DeviceOs | null;
  device: string | null;
  /** The details under this row are open, and their element's id (aria-controls). */
  detail: boolean;
  detailId: string;
  /** The only helper of the chat: its row shows its cost (with more, the tray's header shows the total once). */
  single: boolean;
}

/** Why an active helper is idle, in plain words; null when there is nothing better than its step or status. The Run
 *  card's helper rows use it too, so the dock and the card say the same thing ("Waiting for a free spot"). */
export function waitLabel(w: SwarmWaitingOn | null, t: Translator, locale: string): string | null {
  if (!w) return null;
  if (w.kind === "time") {
    const ms = swarmMs(w.until ?? null);
    if (ms === null) return null;
    return t("team.waitingOn.time", { time: new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(ms) });
  }
  return t.has(`team.waitingOn.${w.kind}`) ? t(`team.waitingOn.${w.kind}`) : null;
}

export const TeamRow = memo(function TeamRow({ node, variant, id, indent, hasChildren, expanded, current, fresh, target, count, os, device, detail, detailId, single }: TeamRowProps) {
  const t = useT("app.chat.swarm");
  const td = useT("app.chat.devices");
  const fold = node.kind === "earlier";
  const isRoot = node.kind === "root" && variant !== "inline";
  const name = fold ? t("team.earlier", { count }) : isRoot ? t("team.root") : node.name;
  // An ask of its own (or one hidden under a folded row) tints the row amber; its words say what it needs.
  const own = node.needs.length;
  const asks = !expanded || !hasChildren ? node.needsBelow : own;
  const tint = asks > 0;

  const phrase = useThrottledText(useRowPhrase(node), 800);
  const act = useRef<HTMLSpanElement>(null);
  useCrossfade(act, phrase);

  const style = indent > 0 ? ({ "--tm-indent": indent } as CSSProperties) : undefined;
  return (
    <div
      id={id} className={cx("tm-row", fresh && "vx-rise")} style={style} data-team-key={target ? node.key : undefined} data-testid="team-row"
      data-kind={node.kind} data-root={isRoot || undefined} data-s={node.status} data-indent={indent > 0 || undefined}
      data-leaf={!hasChildren || undefined} data-needs={tint || undefined} data-current={current || undefined}
    >
      {variant === "inline" && (
        <span className="tm-chev" data-tm-chev={hasChildren ? "" : undefined} data-open={expanded}
          title={hasChildren ? t(expanded ? "team.collapse" : "team.expand", { name }) : undefined}>
          {hasChildren && <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />}
        </span>
      )}
      <HelperMark status={fold ? "done" : node.status} label={fold || isRoot ? undefined : t(`status.${node.status}`)} />
      {/* One line: the title and what it does now share the width, so the ellipsis falls once, at the end (names and
          steps keep their own direction, dir="auto"). The sheet and the phone put the phrase under the title. */}
      <span className="tm-text">
        <span className="tm-name" dir="auto" title={node.goal || undefined}>{name}</span>
        {phrase && !(detail && node.status === "done") && <span ref={act} className={cx("tm-act", node.status === "running" && "vx-sheen")} dir="auto" title={phrase}>{phrase}</span>}
      </span>
      {isRoot ? <RootMeta /> : !fold && <DockMeta node={node} />}
    </div>
  );
});
