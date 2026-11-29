/**
 * Post-processing of a compiled graph, so one description gives one graph shape however the model phrased it. Pure,
 * idempotent, no LLM. It only completes what an approval shows (the question, the drafted text, the subject) and gives
 * the trigger its standard name; it never changes what a step does.
 */
import type { WorkflowGraph } from "@hermes/protocol";
import { checkExpr, exprRoots, templateExprs } from "./expr";
import { approvalCovers, ancestorsOf, nodeExprs } from "./store";

type GNode = WorkflowGraph["nodes"][number];

const QUESTION_FIELDS = ["question", "message", "text", "request", "query"];
const ONE_TEMPLATE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;

const cfgOf = (n: GNode) => n.config as Record<string, unknown>;
const single = (v: unknown): string | null => (typeof v === "string" ? ONE_TEMPLATE.exec(v)?.[1] ?? null : null);

/** `{{<triggerId>.f}}` -> `trigger.f`; other expressions unchanged. */
function viaTrigger(expr: string, triggerId: string | undefined): string {
  const parts = expr.split(".");
  return triggerId && triggerId !== "trigger" && parts[0] === triggerId ? ["trigger", ...parts.slice(1)].join(".") : expr;
}

/** The trigger field that carries the customer's question: the first one a lookup or agent step is asked about. */
export function questionSource(graph: WorkflowGraph): string | null {
  const triggerId = graph.nodes.find((n) => n.type === "trigger")?.id;
  const isTrigger = (e: string) => /^[\w$]+\.[\w$]+$/.test(e) && (e.startsWith("trigger.") || (!!triggerId && e.startsWith(`${triggerId}.`)));
  for (const n of graph.nodes) {
    if (n.type !== "fetch") continue;
    for (const k of ["question", "query"]) {
      const e = single(cfgOf(n)[k]);
      if (e && isTrigger(e)) return viaTrigger(e, triggerId);
    }
  }
  for (const n of graph.nodes) {
    if (n.type !== "agent") continue;
    for (const e of templateExprs(cfgOf(n).instructions)) {
      if (isTrigger(e) && QUESTION_FIELDS.includes(e.split(".")[1]!)) return viaTrigger(e, triggerId);
    }
  }
  return null;
}

function normalizeApprovals(graph: WorkflowGraph): WorkflowGraph {
  const triggerId = graph.nodes.find((n) => n.type === "trigger")?.id;
  const anc = ancestorsOf(graph);
  const question = questionSource(graph);
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      if (n.type !== "approval") return n;
      const seeable = (e: string) => exprRoots(e).every((r) => r === "trigger" || r === triggerId || r === "run" || r === "workflow" || anc.get(n.id)?.has(r));
      const required: string[] = [];
      if (question) required.push(question);
      const covered = approvalCovers(graph, n).map((id) => graph.nodes.find((x) => x.id === id)).filter((x): x is GNode => !!x && x.type === "notify");
      for (const c of covered) {
        const body = single(cfgOf(c).body ?? cfgOf(c).text);
        if (body) required.push(viaTrigger(body, triggerId));
      }
      for (const c of covered) {
        const subject = single(cfgOf(c).subject);
        if (subject) required.push(viaTrigger(subject, triggerId));
      }
      const own = Array.isArray(cfgOf(n).show) ? (cfgOf(n).show as unknown[]) : [];
      const all = [...required, ...own].flatMap((p) => (typeof p === "string" && p.trim() ? [p.trim()] : []));
      const show = [...new Set(all)].filter((p) => { try { checkExpr(p); return seeable(p); } catch { return false; } });
      const { show: _drop, ...rest } = cfgOf(n);
      return { ...n, config: (show.length ? { ...rest, show } : rest) as GNode["config"] };
    }),
  };
}

/** The trigger node is called `trigger`, unless that would change a reference (another node of that name, or an expression using the old id). */
function renameTrigger(graph: WorkflowGraph): WorkflowGraph {
  const t = graph.nodes.find((n) => n.type === "trigger");
  if (!t || t.id === "trigger" || graph.nodes.some((n) => n.id === "trigger")) return graph;
  if (graph.nodes.some((n) => nodeExprs(n).some((e) => exprRoots(e).includes(t.id)))) return graph;
  return { ...graph, nodes: graph.nodes.map((n) => ({ ...n, id: n.id === t.id ? "trigger" : n.id, next: n.next.map((x) => (x === t.id ? "trigger" : x)) })) };
}

export function normalizeGraph(graph: WorkflowGraph): WorkflowGraph {
  return renameTrigger(normalizeApprovals(graph));
}
