// Honest cost (ENTERPRISE §2.6): an estimate per run (expected path and every branch) and per month for schedules.
// Cents per node are deliberately conservative list-price figures for Claude via LiteLLM; agent nodes can override
// with config.estimateCents. The estimate is checked against budgets before a run starts (engine.ts).
import type { CostEstimate, WorkflowGraph } from "@hermes/protocol";

export const NODE_CENTS: Record<string, number> = {
  trigger: 0, condition: 0, transform: 0, approval: 0, notify: 0,
  /** One teammate turn (a few tool calls with Sonnet). */
  agent: 25,
  /** Connector call; knowledge answers are priced per question below. */
  fetch: 1,
  tool: 1,
  /** A swarm step without members or a budget: the root plus three helpers (see swarmCents). */
  swarm: 100,
};
/** Helpers a swarm step assumes when it names none (the root decides how many it needs). */
export const SWARM_DEFAULT_MEMBERS = 3;

/**
 * A swarm step costs the root's turn plus one agent turn per helper, and never more than its run budget (the instance
 * stops a run at 100 % of budget_usd, docs/SWARM.md §4), so a budget caps the estimate.
 */
export function swarmCents(cfg: Record<string, unknown>): number {
  const n = Array.isArray(cfg.members) && cfg.members.length ? cfg.members.length : SWARM_DEFAULT_MEMBERS;
  const turns = (n + 1) * NODE_CENTS.agent!;
  return typeof cfg.budget_usd === "number" && cfg.budget_usd > 0 ? Math.min(turns, Math.round(cfg.budget_usd * 100)) : turns;
}
/** knowledge.answer_rows: one answer per question; assume a typical 60-question questionnaire. */
const ANSWER_ROWS_CENTS = 60;

export function nodeCents(n: WorkflowGraph["nodes"][number]): number {
  const cfg = n.config as Record<string, unknown>;
  if (typeof cfg.estimateCents === "number" && cfg.estimateCents >= 0) return Math.round(cfg.estimateCents);
  if (n.type === "swarm") return swarmCents(cfg);
  if (n.type === "fetch" && cfg.source === "knowledge.answer_rows") return ANSWER_ROWS_CENTS;
  if (n.type === "fetch" && typeof cfg.source === "string" && cfg.source.startsWith("knowledge.") && cfg.source !== "knowledge.gaps") return 1;
  if (n.type === "fetch" && (cfg.source === "workflow_runs" || cfg.source === "knowledge.gaps" || cfg.source === "agent.memory")) return 0;
  return NODE_CENTS[n.type] ?? 0;
}

// ---------------------------------------------------------------- cron (5 fields, for the monthly projection)

function field(spec: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    let lo = min, hi = max;
    if (m[1] !== "*") { const [a, b] = m[1]!.split("-").map(Number); lo = a!; hi = b ?? (m[2] ? max : a!); }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < min || hi > max || step < 1) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Fires of a 5-field cron in the next 30 days (UTC; good enough for a projection). null when unparseable. */
export function cronRunsPerMonth(cron: string): number | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, h, dom, mon, dow] = [field(f[0]!, 0, 59), field(f[1]!, 0, 23), field(f[2]!, 1, 31), field(f[3]!, 1, 12), field(f[4]!.replace(/\b7\b/g, "0"), 0, 6)];
  if (!mi || !h || !dom || !mon || !dow) return null;
  const domAny = f[2] === "*", dowAny = f[4] === "*";
  let days = 0;
  const start = Date.UTC(2026, 0, 1);
  for (let d = 0; d < 30; d++) {
    const dt = new Date(start + d * 86_400_000);
    if (!mon.has(dt.getUTCMonth() + 1)) continue;
    const domOk = dom.has(dt.getUTCDate()), dowOk = dow.has(dt.getUTCDay());
    if (domAny && dowAny ? true : domAny ? dowOk : dowAny ? domOk : domOk || dowOk) days++;
  }
  return days * h.size * mi.size;
}

/** Expected path: conditions take their first ("then") branch; max: every node runs. */
export function estimateGraph(graph: WorkflowGraph): CostEstimate {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const breakdown = graph.nodes.map((n) => ({ nodeId: n.id, type: n.type, cents: nodeCents(n) }));
  const max = breakdown.reduce((s, b) => s + b.cents, 0);
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = byId.get(id);
    if (!n) return;
    const next = n.type === "condition" ? n.next.slice(0, 1) : n.next;
    for (const x of next) walk(x);
  };
  if (graph.nodes[0]) walk(graph.nodes[0].id);
  const perRun = breakdown.filter((b) => seen.has(b.nodeId)).reduce((s, b) => s + b.cents, 0);
  const trig = graph.nodes[0]?.config as { kind?: string; cron?: string } | undefined;
  const runsPerMonth = trig?.kind === "schedule" && trig.cron ? cronRunsPerMonth(trig.cron) : null;
  return { perRunCents: perRun, perRunMaxCents: max, runsPerMonth, monthlyCents: runsPerMonth === null ? null : runsPerMonth * perRun, breakdown };
}
