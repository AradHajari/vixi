"use client";
// Readable workflow graph: HTML node cards on a dotted canvas, SVG edges with arrowheads. No graph library.
// Layout: rank = longest path from the trigger; nodes on the same rank sit side by side; edges that skip ranks
// (a condition's "no" branch) curve out to the right, dashed.
import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowGraph, NodeType, RunStep } from "./work-data";
import { Glyph } from "./glyphs";
import { kitT } from "./kit";
import { useT } from "../i18n/provider";

const NODE_H = 64, GAP_Y = 40, PAD = 20, MAX_W = 280, GAP_X = 16, SIDE = 56;
const TYPE: Record<NodeType, { icon: string }> = {
  trigger: { icon: "bolt" }, fetch: { icon: "download" }, agent: { icon: "sparkle" }, tool: { icon: "terminal" }, approval: { icon: "shieldCheck" },
  condition: { icon: "condition" }, transform: { icon: "transform" }, notify: { icon: "bell" },
  // A team of helpers (docs/SWARM.md §10): the card is drawn as a small stack (work.css [data-type="swarm"]).
  swarm: { icon: "users" },
};
/** The translated name of a node type (uses the translator the work shell binds; the raw type before that). */
export const nodeTypeLabel = (type: NodeType) => kitT()?.(`graph.type.${type}`) ?? type;

interface Laid { id: string; x: number; y: number; w: number; rank: number }

export function layoutGraph(graph: FlowGraph, width: number) {
  const nodes = graph.nodes;
  const rank = new Map<string, number>();
  if (nodes[0]) rank.set(nodes[0].id, 0);
  // Longest-path ranks (graphs are small DAGs; relax n times, ignoring back edges).
  for (let k = 0; k < nodes.length; k++) {
    for (const n of nodes) {
      const r = rank.get(n.id);
      if (r === undefined) continue;
      for (const nx of n.next) if ((rank.get(nx) ?? -1) < r + 1 && r + 1 < nodes.length) rank.set(nx, r + 1);
    }
  }
  let extra = Math.max(0, ...rank.values()) + 1;
  for (const n of nodes) if (!rank.has(n.id)) rank.set(n.id, extra++);
  const byRank = new Map<number, string[]>();
  for (const n of nodes) { const r = rank.get(n.id)!; byRank.set(r, [...(byRank.get(r) ?? []), n.id]); }
  const hasSkip = nodes.some((n) => n.next.some((nx) => (rank.get(nx) ?? 0) - rank.get(n.id)! > 1));
  const usable = Math.max(200, width - PAD * 2 - (hasSkip ? SIDE : 0));
  const laid = new Map<string, Laid>();
  for (const [r, ids] of byRank) {
    const w = Math.min(MAX_W, (usable - GAP_X * (ids.length - 1)) / ids.length);
    const total = w * ids.length + GAP_X * (ids.length - 1);
    const x0 = PAD + (usable - total) / 2;
    ids.forEach((id, i) => laid.set(id, { id, rank: r, w, x: x0 + i * (w + GAP_X), y: PAD + r * (NODE_H + GAP_Y) }));
  }
  const ranks = byRank.size;
  return { laid, height: PAD * 2 + ranks * NODE_H + Math.max(0, ranks - 1) * GAP_Y, rank };
}

export function WorkflowGraphView({ graph, steps, selected, onSelect, label }: {
  graph: FlowGraph; steps?: RunStep[] | null; selected?: string | null; onSelect?: (id: string) => void; label?: string;
}) {
  const t = useT("app.work.graph");
  const tk = useT("app.work.kit.graph");
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { if (e) setWidth(Math.round(e.contentRect.width)); });
    ro.observe(el);
    setWidth(el.clientWidth || 360);
    return () => ro.disconnect();
  }, []);
  const { laid, height, rank } = useMemo(() => layoutGraph(graph, width), [graph, width]);
  const status = new Map((steps ?? []).map((s) => [s.nodeId, s.status === "done" ? "succeeded" : s.status === "retrying" ? "running" : s.status]));
  const markerId = useMemo(() => `wk-arrow-${Math.random().toString(36).slice(2, 8)}`, []);

  const edges: Array<{ d: string; alt: boolean; label?: { x: number; y: number; text: string } }> = [];
  for (const n of graph.nodes) {
    const a = laid.get(n.id);
    if (!a) continue;
    const branches = (n.config.branches as string[] | undefined) ?? null;
    n.next.forEach((nx, i) => {
      const b = laid.get(nx);
      if (!b) return;
      const skip = rank.get(nx)! - rank.get(n.id)! > 1;
      if (skip) {
        const sx = a.x + a.w, sy = a.y + NODE_H / 2, ex = b.x + b.w, ey = b.y + NODE_H / 2;
        const cx = Math.max(sx, ex) + SIDE - 8;
        edges.push({ d: `M${sx},${sy} C${cx},${sy} ${cx},${ey} ${ex + 4},${ey}`, alt: true, label: branches ? { x: sx + 10, y: sy - 8, text: branches[i] ?? t("no") } : undefined });
      } else {
        const sx = a.x + a.w / 2, sy = a.y + NODE_H, ex = b.x + b.w / 2, ey = b.y - 4;
        const my = (sy + ey) / 2;
        edges.push({ d: `M${sx},${sy} C${sx},${my} ${ex},${my} ${ex},${ey}`, alt: false, label: branches ? { x: sx + 8, y: sy + 16, text: branches[i] ?? t("yes") } : undefined });
      }
    });
  }

  return (
    <div ref={ref} className="wk-graph-wrap" data-testid="workflow-graph" role="group" aria-label={label ?? t("steps")}>
      <div className="wk-graph" style={{ width: "100%", height }}>
        <svg width="100%" height={height} aria-hidden>
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" style={{ fill: "var(--border-strong)" }} />
            </marker>
          </defs>
          {edges.map((e, i) => (
            <g key={i}>
              <path d={e.d} className={e.alt ? "wk-edge wk-edge-alt" : "wk-edge"} markerEnd={`url(#${markerId})`} />
              {e.label && <text x={e.label.x} y={e.label.y} className="wk-edge-label">{e.label.text}</text>}
            </g>
          ))}
        </svg>
        {graph.nodes.map((n) => {
          const p = laid.get(n.id);
          if (!p) return null;
          const ty = TYPE[n.type] ?? TYPE.transform;
          const typeLabel = tk(`type.${TYPE[n.type] ? n.type : "transform"}`);
          const st = status.get(n.id);
          return (
            <button key={n.id} type="button" className="wk-node" data-testid="graph-node" data-type={n.type} data-status={st}
              aria-pressed={selected === n.id} onClick={() => onSelect?.(n.id)} disabled={!onSelect}
              aria-label={st ? t("nodeStatus", { type: typeLabel, label: n.config.label, status: t.has(`status.${st}`) ? t(`status.${st}`) : st }) : t("node", { type: typeLabel, label: n.config.label })}
              style={{ left: p.x, top: p.y, width: p.w, height: NODE_H, cursor: onSelect ? "pointer" : "default" }}>
              <span className="wk-node-icon"><Glyph name={ty.icon} /></span>
              <span className="min-w-0 flex-1">
                <span className="wk-node-type block">{typeLabel}</span>
                <span className="wk-node-label">{n.config.label}</span>
              </span>
              {st === "succeeded" && <Glyph name="check" className="size-4 shrink-0 text-success" />}
              {st === "failed" && <Glyph name="x" className="size-4 shrink-0 text-danger" />}
              {st === "waiting" && <Glyph name="clock" className="size-4 shrink-0 text-warn" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Fixed-height placeholder while a graph compiles (no layout shift when it arrives). */
export function GraphSkeleton({ nodes = 5 }: { nodes?: number }) {
  const t = useT("app.work.graph");
  return (
    <div className="wk-graph-wrap" aria-busy="true" aria-label={t("building")}>
      <div className="flex flex-col items-center" style={{ padding: PAD, gap: GAP_Y, minHeight: PAD * 2 + nodes * NODE_H + (nodes - 1) * GAP_Y }}>
        {Array.from({ length: nodes }, (_, i) => <div key={i} className="skel w-full max-w-[280px] rounded-xl" style={{ height: NODE_H }} />)}
      </div>
    </div>
  );
}
