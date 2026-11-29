// Plain language → workflow graph (ENTERPRISE §2.6, CONTRACT §2 `POST /workflows/compile`). Claude (via LiteLLM,
// injectable) drafts the graph as JSON; it is validated with the WorkflowGraph zod schema plus graphIssues() (unknown
// tools rejected, expressions parse). One repair round with the validation errors, then 422. A cost estimate is
// attached. Nothing is saved: the client shows the graph and the person saves it (POST /workflows).
import { NODE_TYPES, RISK_TABLE, SERVER_SOURCES, SERVER_TOOLS, TRANSFORM_OPS, WorkflowGraph, type CostEstimate } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { HttpError, notConfigured } from "../../lib/errors";
import { writeAudit } from "../audit";
import { wdeps } from "./deps";
import { estimateGraph } from "./estimate";
import { exprRoots, templateExprs } from "./expr";
import { normalizeGraph } from "./normalize";
import { approvalCovers, graphIssues } from "./store";

export interface CompileResult { name: string; description: string; graph: WorkflowGraph; estimate: CostEstimate; warnings: string[] }

const INSTANCE_TOOLS = Object.keys(RISK_TABLE.tools).filter((t) => !["browser_vault", "terminal", "execute_code", "process", "process_manage", "browser_cdp", "browser_exec"].includes(t));

export function compilePrompt(agentTools?: string[] | null): string {
  const tools = agentTools && !agentTools.includes("*") ? agentTools : INSTANCE_TOOLS;
  return `You turn a plain-language description of a business workflow into a JSON graph for Vixi AI for Work.

Return ONLY a JSON object: {"name": string, "description": string, "graph": {"nodes": [...]}}.

Graph rules:
- nodes: [{"id": lower_snake_case, "type": one of ${NODE_TYPES.join("|")}, "config": {...}, "next": [ids]}].
- Exactly one trigger node, first. trigger config is one of: {"kind":"schedule","cron":"<5-field cron>"}, {"kind":"webhook"}, {"kind":"email"}, {"kind":"slack","event":"mention|message|reaction|command"}, {"kind":"event","source":"...","event":"..."}, {"kind":"manual"}.
- The trigger's data is always {{trigger.<field>}} (never the trigger node's id). Webhook: the JSON fields the description implies, e.g. {{trigger.question}}, {{trigger.customer_email}}. Email: trigger.from, trigger.subject, trigger.text, trigger.attachments. Slack: trigger.text, trigger.user, trigger.channel. Schedule: trigger.firedAt.
- No cycles; every node reachable from the trigger. A step can only use data from the trigger and from steps before it on its path.
- fetch: {"source": "<connector or ${SERVER_SOURCES.join("|")}>", ...filters}.
- knowledge.search / knowledge.answer: {"source": ..., "query"|"question": "{{...}}", "spaces": ["<Space name>"]} (spaces only when the description names one).
- agent: {"instructions": "what the AI teammate should do with the inputs"}.
- An agent step's result fields are whatever later steps reference: if a later step uses {{draft.reply}}, the agent step "draft" returns {"reply": ...}. Name them plainly.
- tool: {"tool": "<one of: ${[...SERVER_TOOLS, ...tools].join(", ")}>", ...args}. Never invent tools.
- approval: {"approver": "owner" | "<role>", "show": ["<node>.<field>"]}. Put one before anything that sends outside the company, pays, or deletes. Before an outside send it must show what the approver needs to judge it: the incoming question or request (trigger.<field>), the drafted text and the subject (<step>.<field>). The recipient is added automatically.
- condition: {"if": "<expression>"} with next = [then, else?]. Expressions: paths like answer.confidence, == != > < >= <=, && || !, contains, in, 'strings', numbers.
- transform: {"op": "${TRANSFORM_OPS.join("|")}"} or {"set": {"key": "<expression>"}}.
- notify: {"channel": "email"|"slack", "to": "owner" | "<email>" | "{{trigger.<field>}}" | "{{step.field}}", "subject"?: string, "body"?: "text with {{step.field}}"}.
- swarm: {"goal": "the whole job", "members": [{"goal": "one helper's part", "node"?: "<computer name, only when the description names a device>"}], "budget_usd"?: number, "output_schema"?: {JSON schema of the merged result}}. Use it when the description asks for several helpers/agents working in parallel, or work on more than one computer; one member per helper (at most 10). It returns {summary, result, members}; later steps use {{<id>.summary}} or {{<id>.result.<field>}}.
- Use {{node.field}} to pass data between steps.
- Name the trigger node "trigger". Name every other node verb_noun in lower_snake_case after what it does: find_answer, draft_reply, approve_reply, send_reply.
Example, "answer customer questions from our help docs, I approve each reply": nodes trigger (webhook) -> find_answer (fetch knowledge.answer, "question": "{{trigger.question}}") -> draft_reply (agent, returns reply and subject) -> approve_reply (approval, show ["trigger.question","draft_reply.reply","draft_reply.subject"]) -> send_reply (notify email, to "{{trigger.customer_email}}", subject "{{draft_reply.subject}}", body "{{draft_reply.reply}}").
Example, "every Monday, have 3 helpers research competitors and send me a summary": nodes trigger (schedule "0 9 * * 1") -> research_competitors (swarm, goal "Research our competitors' news, pricing and launches from the last week", members [{"goal": "Competitor news and launches"}, {"goal": "Competitor pricing changes"}, {"goal": "What customers say about competitors"}]) -> send_summary (notify email, to "owner", subject "Competitor research", body "{{research_competitors.summary}}").
Keep it minimal: the fewest steps that do the job.`;
}

/** A notify step whose `to` comes from the trigger, with no approval step leading into it. */
function triggerAddressedUncovered(graph: WorkflowGraph): boolean {
  const triggerId = graph.nodes.find((n) => n.type === "trigger")?.id;
  const covered = new Set(graph.nodes.filter((n) => n.type === "approval").flatMap((n) => approvalCovers(graph, n)));
  return graph.nodes.some((n) => {
    if (n.type !== "notify" || covered.has(n.id)) return false;
    const to = (n.config as { to?: unknown }).to;
    return templateExprs(to).some((x) => exprRoots(x).some((r) => r === "trigger" || r === triggerId));
  });
}

function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const src = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(src);
}

export async function compileWorkflow(ctx: Ctx, o: { orgId: string; userId: string; description: string; agentTools?: string[] | null }): Promise<CompileResult> {
  const llm = wdeps(ctx).llm;
  if (!llm) throw notConfigured("Workflow drafting isn't available on this server yet.");
  const system = compilePrompt(o.agentTools);
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [{ role: "user", content: `<description>\n${o.description}\n</description>` }];
  let lastIssues: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const { text } = await llm.complete({ system, messages, task: "compile", orgId: o.orgId, user: o.userId, maxTokens: 3000, temperature: 0 });
    let parsed = null as { name?: unknown; description?: unknown; graph?: unknown } | null;
    try { parsed = extractJson(text) as { name?: unknown; description?: unknown; graph?: unknown }; } catch { lastIssues = ["the reply was not valid JSON"]; }
    if (parsed) {
      const g = WorkflowGraph.safeParse(parsed.graph);
      if (!g.success) lastIssues = g.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      else {
        lastIssues = graphIssues(g.data, o.agentTools);
        if (!lastIssues.length) {
          // One description, one shape: complete the approval previews and name the trigger. Never trade a valid graph for an invalid one.
          const normalized = normalizeGraph(g.data);
          if (!graphIssues(normalized, o.agentTools).length && WorkflowGraph.safeParse(normalized).success) g.data = normalized;
          const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim().slice(0, 120) : "New workflow";
          const description = typeof parsed.description === "string" ? parsed.description.slice(0, 4000) : o.description;
          const warnings: string[] = [];
          const sends = g.data.nodes.some((n) => n.type === "notify" || n.type === "tool");
          if (sends && !g.data.nodes.some((n) => n.type === "approval")) warnings.push("This workflow sends or changes things without an approval step; it runs under your organization's approval policy.");
          if (triggerAddressedUncovered(g.data)) warnings.push("Emails go to an address from the trigger; add an approval step if outsiders can call this webhook.");
          await writeAudit(ctx.db, { userId: o.userId, orgId: o.orgId, actor: `user:${o.userId}`, action: "workflow.compile", target: null, meta: { nodes: g.data.nodes.length, attempts: attempt + 1 } });
          return { name, description, graph: g.data, estimate: estimateGraph(g.data), warnings };
        }
      }
    }
    messages.push({ role: "assistant", content: text.slice(0, 8000) }, { role: "user", content: `That graph is invalid:\n- ${lastIssues.slice(0, 15).join("\n- ")}\nReturn the corrected JSON only.` });
  }
  throw new HttpError(422, "invalid", `Couldn't build a valid workflow from that description: ${lastIssues.slice(0, 5).join("; ")}`);
}
