// Starter kits end to end (E2.5, CONTRACT §5): POST /agents/from-kit creates the teammate (stage shadow) and its
// workflows (status draft) from a kit, and reports which required connections are still missing.
import { kitById, type FromKitBody, type WorkflowDto } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connections, orgConnections } from "../../db/schema";
import { invalid } from "../../lib/errors";
import { createAgent, type AgentCaller, type AgentRow } from "../agents";
import { writeAudit } from "../audit";
import { createWorkflow, workflowDto } from "./store";

export interface FromKitResult { agent: AgentRow; workflows: WorkflowDto[]; missingConnections: Array<{ anyOf: string[]; why: string }> }

export async function createFromKit(ctx: Ctx, c: AgentCaller, b: FromKitBody): Promise<FromKitResult> {
  const kit = kitById(b.kitId);
  if (!kit) throw invalid("Unknown kit");
  const agent = await createAgent(ctx, c, { name: b.name ?? kit.agentTemplate.name, template: kit.id, ownerId: b.ownerId, spaceIds: b.spaceIds, stage: "shadow" });
  const owner: AgentCaller = { ...c, userId: agent.ownerId };
  const wfs: WorkflowDto[] = [];
  for (const kw of kit.workflows) {
    const w = await createWorkflow(ctx, owner, { name: kw.name, description: kw.description, agentId: agent.userId, graph: kw.graph, status: "draft" },
      { source: { kit: kit.id, workflow: kw.id }, actor: `device:${c.deviceId}` });
    wfs.push(workflowDto(ctx, w, true));
  }
  const userConns = await ctx.db.select({ id: connections.connectionId }).from(connections).where(and(eq(connections.userId, agent.ownerId), eq(connections.state, "connected")));
  const orgConns = await ctx.db.select({ id: orgConnections.provider }).from(orgConnections).where(and(eq(orgConnections.orgId, c.orgId), eq(orgConnections.status, "active")));
  const have = new Set([...userConns.map((x) => x.id), ...orgConns.map((x) => x.id)]);
  const missing = kit.requiredConnections.filter((r) => !r.anyOf.some((id) => have.has(id) || b.connections[id] === "org" && orgConns.some((o) => o.id === id)));
  await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: `device:${c.deviceId}`, action: "agent.from_kit", target: agent.userId, meta: { kitId: kit.id, workflows: wfs.map((w) => w.id), missing: missing.map((m) => m.anyOf) } });
  return { agent, workflows: wfs, missingConnections: missing };
}
