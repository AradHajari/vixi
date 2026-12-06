"use client";
// commit_graph: one horizontal lane per branch (oldest commit left), straight lines along a lane, a curve only where a
// branch forks or merges, and the merge commit that doesn't exist yet dashed and shimmering. Lane 0 / 1 use the same
// two colours as the diff's "mine" / "theirs" (--lc-ours / --lc-theirs).
import { useMemo } from "react";
import type { UiCommit } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { graphLayout } from "./logic";

const STEP = 34, LANE = 22, PAD = 10, R = 4.5;
export const laneColor = (lane: number) => ["var(--lc-ours)", "var(--lc-theirs)", "var(--lc-lane3)", "var(--lc-lane4)"][lane] ?? "var(--muted)";

export function CommitGraph({ branches, commits }: { branches: { name: string }[]; commits: UiCommit[] }) {
  const t = useT("app.chat.live");
  const g = useMemo(() => graphLayout(commits), [commits]);
  const x = (col: number) => PAD + col * STEP;
  const y = (lane: number) => PAD + lane * LANE;
  const w = PAD * 2 + Math.max(0, g.cols - 1) * STEP;
  const h = PAD * 2 + Math.max(0, branches.length - 1) * LANE;
  const pending = commits.find((c) => c.pending);
  const label = t("graphLabel", { branches: branches.map((b) => b.name).join(", "), count: commits.length });
  return (
    <figure className="lc-cgraph" data-testid="live-commit-graph">
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={pending ? `${label}. ${t("pendingMerge")}` : label}>
        {g.edges.map((e) => {
          const x1 = x(e.x1), x2 = x(e.x2), y1 = y(e.l1), y2 = y(e.l2);
          let d = `M${x1} ${y1}H${x2}`;
          if (e.bend === "start") { const b = Math.min(x2, x1 + STEP); d = `M${x1} ${y1}C${(x1 + b) / 2} ${y1} ${(x1 + b) / 2} ${y2} ${b} ${y2}H${x2}`; }
          if (e.bend === "end") { const b = Math.max(x1, x2 - STEP); d = `M${x1} ${y1}H${b}C${(b + x2) / 2} ${y1} ${(b + x2) / 2} ${y2} ${x2} ${y2}`; }
          return <path key={`${e.from}-${e.to}`} d={d} fill="none" stroke={laneColor(e.lane)} strokeWidth={2} strokeLinecap="round" strokeDasharray={e.pending ? "3 3" : undefined} className={e.pending ? "lc-pend" : undefined} />;
        })}
        {g.dots.map((d) => (
          <circle key={d.id} cx={x(d.col)} cy={y(d.lane)} r={d.pending ? R + 0.5 : R}
            fill={d.pending ? "var(--paper)" : laneColor(d.lane)} stroke={laneColor(d.lane)} strokeWidth={d.pending ? 1.6 : 0}
            strokeDasharray={d.pending ? "2.2 2" : undefined} className={d.pending ? "lc-pend" : undefined}>
            <title>{d.pending ? `${d.message} (${t("notYet")})` : `${d.id.slice(0, 7)} ${d.message}`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="lc-legend">
        {branches.map((b, i) => <span key={i}><i style={{ background: laneColor(i) }} aria-hidden />{b.name}</span>)}
        {pending && <span className="text-faint-text"><i className="lc-legend-pend" aria-hidden />{t("pendingMerge")}</span>}
      </figcaption>
    </figure>
  );
}
