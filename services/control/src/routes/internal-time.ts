// /internal/instance/{calendar,todos,automations}/* for the agent's typed tools (lane D, docs/TIME.md §5.3/5.4).
// requireInstance (Authorization: Instance <token>); the user is the instance owner. Actor = agent, with the calling
// session from header `x-vixi-session` (else body.sessionId) and the swarm member from `x-vixi-member` (else body.memberId).
// Responses are the same JSON as the public /v1 routes. Plus: import (legacy cron jobs), runs/:runId (watcher report),
// from-run (run_save_workflow).
import { AgentRememberBody, AgentWakeBody, AUTOMATION_RUN_STATUSES, AutomationPatch, EventDeleteQuery, PlanDayBody, ReorderBody, TodoInput, TodoListInput, TodoPatch, TodosQuery } from "@hermes/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { HttpError, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import * as auto from "../services/automations";
import * as cal from "../services/calendar/index";
import * as todos from "../services/todos";
import * as suggestions from "../services/todos/suggestions";
import * as agents from "../services/user-agents";
import { wireUserAgents } from "../services/user-agents/wire";
import { TimeBlockBody } from "./todos";
import { and, eq } from "drizzle-orm";
import { automationRuns } from "../db/schema";

const RunReport = z.object({
  status: z.enum(AUTOMATION_RUN_STATUSES), summary: z.string().max(4000).nullish(), sessionId: z.string().max(200).nullish(),
  swarmRunId: z.string().max(200).nullish(), error: z.string().max(2000).nullish(), costCents: z.number().nonnegative().nullish(),
  retryable: z.boolean().nullish(),
});
const JsonObj = z.record(z.string(), z.unknown());
const TriggerBody = z.object({ trigger: z.unknown().optional() }).optional();
const RangeQuery = z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) });

export function internalTimeRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  auto.wireAutomations(); // todo triggers, undo handlers, calendar hooks (runtime, not at import)
  wireUserAgents(); // personal agents: run guard, run prompt, task runs (docs/AGENTS.md)
  const pre = { preHandler: hooks.requireInstance };
  const uid = (req: FastifyRequest) => instanceAuth(req).userId;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  const who = (req: FastifyRequest) => {
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    return { sessionId: str(req.headers["x-vixi-session"]) ?? str(b.sessionId), memberId: str(req.headers["x-vixi-member"]) ?? str(b.memberId) };
  };
  const agent = async (req: FastifyRequest) => {
    const w = who(req);
    return { actor: "agent" as const, sessionId: w.sessionId, memberId: w.memberId, causedBy: await auto.runForSession(ctx, uid(req), w.sessionId) };
  };
  const calActor = (req: FastifyRequest): cal.Actor => ({ kind: "agent", sessionId: who(req).sessionId });

  // ── personal agents (docs/AGENTS.md §3, §5): the model names an agent by id or by name; `self` = the agent this run is ──
  const agentRef = async (req: FastifyRequest, ref: string) => {
    if (ref.trim().toLowerCase() === "self") {
      const g = await agents.agentForSession(ctx, uid(req), who(req).sessionId);
      if (!g) throw new HttpError(404, "not_found", "This chat is not one of an agent's runs, so there is no “self”. Name the agent (agent).", { reason: "not_an_agent_run" });
      return g;
    }
    return agents.getAgent(ctx, uid(req), ref, { byName: true });
  };
  /** `agent` (name or id; null / "" = none) in a tool body becomes `agentId`. */
  const withAgent = async (req: FastifyRequest, body: Record<string, unknown>) => {
    if (!("agent" in body)) return body;
    const ref = body.agent;
    delete body.agent;
    body.agentId = typeof ref === "string" && ref.trim() ? (await agentRef(req, ref)).id : null;
    return body;
  };
  /** `listName` in a todo tool body becomes `listId` (the list is created when the person has none by that name). */
  const withList = async (req: FastifyRequest, body: Record<string, unknown>) => {
    const name = typeof body.listName === "string" ? body.listName.trim().slice(0, 120) : "";
    delete body.listName;
    if (!name || body.listId) return body;
    const lists = await todos.listLists(ctx, uid(req));
    body.listId = (lists.find((l) => l.name.toLowerCase() === name.toLowerCase()) ?? await todos.createList(ctx, uid(req), { name })).id;
    return body;
  };
  type Ref = { Params: { ref: string } };
  app.get("/internal/instance/user-agents", pre, async (req) => ({ agents: await agents.listAgents(ctx, uid(req)) }));
  app.post("/internal/instance/user-agents", pre, async (req, reply) => {
    const body = { ...parse(JsonObj, req.body ?? {}) }; delete body.sessionId; delete body.memberId;
    return reply.status(201).send(await agents.createAgent(ctx, uid(req), body, await agent(req)));
  });
  app.get<Ref>("/internal/instance/user-agents/:ref", pre, async (req) => agents.agentDto(ctx, await agentRef(req, req.params.ref)));
  app.patch<Ref>("/internal/instance/user-agents/:ref", pre, async (req) => {
    const body = { ...parse(JsonObj, req.body ?? {}) }; delete body.sessionId; delete body.memberId;
    return agents.updateAgent(ctx, uid(req), (await agentRef(req, req.params.ref)).id, body, await agent(req));
  });
  app.delete<Ref>("/internal/instance/user-agents/:ref", pre, async (req) => agents.deleteAgent(ctx, uid(req), (await agentRef(req, req.params.ref)).id, await agent(req)));
  app.post<Ref>("/internal/instance/user-agents/:ref/pause", pre, async (req) => agents.pauseAgent(ctx, uid(req), (await agentRef(req, req.params.ref)).id));
  app.post<Ref>("/internal/instance/user-agents/:ref/resume", pre, async (req) => agents.resumeAgent(ctx, uid(req), (await agentRef(req, req.params.ref)).id));
  app.post<Ref>("/internal/instance/user-agents/:ref/run", pre, async (req, reply) => {
    const a = await agent(req);
    const from = await agents.agentForSession(ctx, uid(req), a.sessionId);
    return reply.status(202).send(await agents.wakeAgent(ctx, uid(req), (await agentRef(req, req.params.ref)).id, { message: parse(AgentWakeBody, req.body).message, actor: "agent", from: from?.name ?? null, causedBy: a.causedBy }));
  });
  app.post<Ref>("/internal/instance/user-agents/:ref/remember", pre, async (req) => agents.remember(ctx, uid(req), (await agentRef(req, req.params.ref)).id, parse(AgentRememberBody, req.body), "agent"));
  app.get<Ref>("/internal/instance/user-agents/:ref/activity", pre, async (req) => ({ activity: await agents.agentActivity(ctx, uid(req), (await agentRef(req, req.params.ref)).id, Number((req.query as { limit?: string })?.limit) || 20) }));

  // ── calendar (lane A's service) ──
  app.get("/internal/instance/calendar/status", pre, async (req) => cal.calendarStatus(ctx, uid(req)));
  app.get("/internal/instance/calendar/calendars", pre, async (req) => ({ calendars: await cal.listCalendars(ctx, uid(req)) }));
  app.get("/internal/instance/calendar/events", pre, async (req) => cal.listEvents(ctx, uid(req), req.query, calActor(req)));
  app.get<{ Params: { id: string } }>("/internal/instance/calendar/events/:id", pre, async (req) => cal.getEvent(ctx, uid(req), req.params.id));
  app.post("/internal/instance/calendar/events", pre, async (req, reply) => reply.status(201).send(await cal.createEvent(ctx, uid(req), req.body, calActor(req))));
  app.patch<{ Params: { id: string } }>("/internal/instance/calendar/events/:id", pre, async (req) => cal.updateEvent(ctx, uid(req), req.params.id, req.body, calActor(req)));
  app.delete<{ Params: { id: string } }>("/internal/instance/calendar/events/:id", pre, async (req) => {
    const raw = { ...((req.query ?? {}) as Record<string, unknown>), ...((req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>) };
    const q = parse(EventDeleteQuery, { scope: raw.scope });
    return cal.deleteEvent(ctx, uid(req), req.params.id, { scope: q.scope, notifyGuests: raw.notifyGuests === true || raw.notifyGuests === "true" || raw.notifyGuests === "1" }, calActor(req));
  });
  app.post<{ Params: { id: string } }>("/internal/instance/calendar/events/:id/rsvp", pre, async (req) => cal.rsvp(ctx, uid(req), req.params.id, req.body, calActor(req)));
  app.post("/internal/instance/calendar/find-time", pre, async (req) => cal.findTime(ctx, uid(req), req.body));

  // ── todos ──
  // The list also names the person's agents (id → name for `agentId`) and says how many suggestions wait.
  app.get("/internal/instance/todos", pre, async (req) => ({ todos: await todos.listTodos(ctx, uid(req), parse(TodosQuery, req.query)), agents: await agents.agentNames(ctx, uid(req)), suggestionsOpen: await suggestions.openSuggestionCount(ctx, uid(req)) }));
  app.post("/internal/instance/todos", pre, async (req, reply) => {
    const a = await agent(req);
    const b = parse(TodoInput, await withList(req, await withAgent(req, { ...parse(JsonObj, req.body ?? {}) })));
    return reply.status(201).send(await todos.createTodo(ctx, uid(req), b, { ...a, sourceSessionId: a.sessionId }));
  });
  app.get("/internal/instance/todos/suggestions", pre, async (req) => ({ suggestions: await suggestions.listSuggestions(ctx, uid(req)) }));
  app.post("/internal/instance/todos/suggestions", pre, async (req, reply) => {
    const body = parse(JsonObj, req.body ?? {});
    // Each suggestion may name an agent to give the task to (`agent` → fields.agentId).
    const list = Array.isArray(body.suggestions) ? await Promise.all(body.suggestions.map(async (s) => {
      if (!s || typeof s !== "object" || !("agent" in s)) return s;
      const { agent: ref, ...rest } = s as Record<string, unknown>;
      const fields = { ...((rest.fields && typeof rest.fields === "object" ? rest.fields : {}) as Record<string, unknown>) };
      if (typeof ref === "string" && ref.trim()) fields.agentId = (await agentRef(req, ref)).id;
      return { ...rest, fields };
    })) : body.suggestions;
    const w = who(req);
    return reply.status(201).send(await suggestions.createSuggestions(ctx, uid(req), { suggestions: list }, { sessionId: w.sessionId, agentId: (await agents.agentForSession(ctx, uid(req), w.sessionId))?.id ?? null }));
  });
  app.get<{ Params: { id: string } }>("/internal/instance/todos/:id", pre, async (req) => (await todos.dtos(ctx, [await todos.getTodo(ctx, uid(req), req.params.id)]))[0]);
  app.patch<{ Params: { id: string } }>("/internal/instance/todos/:id", pre, async (req) => {
    const body = await withList(req, await withAgent(req, { ...parse(JsonObj, req.body ?? {}) }));
    if (!req.headers["x-vixi-session"]) delete body.sessionId; // body.sessionId is the actor here, not "Vixi works on it"
    return todos.updateTodo(ctx, uid(req), req.params.id, parse(TodoPatch, body), await agent(req));
  });
  app.post<{ Params: { id: string } }>("/internal/instance/todos/:id/complete", pre, async (req) => todos.updateTodo(ctx, uid(req), req.params.id, { done: true }, await agent(req)));
  app.delete<{ Params: { id: string } }>("/internal/instance/todos/:id", pre, async (req) => ({ ok: true, changeId: await todos.deleteTodo(ctx, uid(req), req.params.id, await agent(req)) }));
  app.post("/internal/instance/todos/reorder", pre, async (req) => todos.reorderTodo(ctx, uid(req), parse(ReorderBody, req.body), await agent(req)));
  app.post<{ Params: { id: string } }>("/internal/instance/todos/:id/schedule", pre, async (req, reply) => reply.status(201).send(await todos.timeBlock(ctx, uid(req), req.params.id, parse(TimeBlockBody, req.body), await agent(req))));
  app.post("/internal/instance/todos/plan-day", pre, async (req) => todos.planDay(ctx, uid(req), parse(PlanDayBody, req.body)));
  app.get("/internal/instance/todo-lists", pre, async (req) => ({ lists: await todos.listLists(ctx, uid(req)) }));
  app.post("/internal/instance/todo-lists", pre, async (req, reply) => reply.status(201).send(await todos.createList(ctx, uid(req), parse(TodoListInput, req.body))));

  // ── automations ──
  app.get("/internal/instance/automations", pre, async (req) => {
    const q = parse(z.object({ state: z.string().optional(), agent: z.string().max(120).optional() }), req.query ?? {});
    return { automations: await auto.listAutomations(ctx, uid(req), { state: q.state, ...(q.agent ? { agentId: (await agentRef(req, q.agent)).id } : {}) }) };
  });
  app.post("/internal/instance/automations", pre, async (req, reply) => {
    const a = await agent(req);
    const body = await withAgent(req, { ...parse(JsonObj, req.body ?? {}) }); delete body.sessionId; delete body.memberId;
    // An automation an agent makes in one of its own runs is its routine unless it says otherwise.
    if (body.agentId === undefined) { const self = await agents.agentForSession(ctx, uid(req), a.sessionId); if (self) body.agentId = self.id; }
    const { dto } = await auto.createAutomation(ctx, uid(req), body, { ...a, sourceSessionId: a.sessionId });
    await auto.afterSave(ctx, uid(req), dto);
    return reply.status(201).send(dto);
  });
  app.get("/internal/instance/automations/occurrences", pre, async (req) => {
    const q = parse(RangeQuery, req.query);
    return { occurrences: await auto.occurrences(ctx, uid(req), q.from, q.to) };
  });
  app.post("/internal/instance/automations/test", pre, async (req) => auto.testTrigger(ctx, uid(req), parse(TriggerBody, req.body ?? undefined)?.trigger));
  app.post("/internal/instance/automations/import", pre, async (req) => auto.importLegacy(ctx, uid(req), req.body, { actor: "agent" }));
  app.post("/internal/instance/automations/from-run", pre, async (req, reply) => {
    const a = await agent(req);
    return reply.status(201).send(await auto.automationFromRun(ctx, uid(req), req.body, a));
  });
  app.post<{ Params: { runId: string } }>("/internal/instance/automations/runs/:runId", pre, async (req) => {
    const b = parse(RunReport, req.body);
    const [r] = await ctx.db.select({ id: automationRuns.id }).from(automationRuns).where(and(eq(automationRuns.id, req.params.runId), eq(automationRuns.userId, uid(req)))).catch(() => []);
    if (!r) throw notFound("No such run");
    const out = await auto.finishRun(ctx, r.id, { status: b.status, summary: b.summary ?? undefined, sessionId: b.sessionId ?? null, swarmRunId: b.swarmRunId ?? null, error: b.error ?? undefined, costCents: b.costCents ?? null, retryable: b.retryable ?? null });
    return out ? auto.runDto(out) : { ok: true };
  });
  app.get<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => auto.automationDto(await auto.getVisibleAutomation(ctx, uid(req), req.params.id)));
  app.patch<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => {
    const dto = await auto.updateAutomation(ctx, uid(req), req.params.id, parse(AutomationPatch, await withAgent(req, { ...parse(JsonObj, req.body ?? {}) })), await agent(req));
    await auto.afterSave(ctx, uid(req), dto);
    return dto;
  });
  app.delete<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => ({ ok: true, changeId: await auto.deleteAutomation(ctx, uid(req), req.params.id, await agent(req)) }));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/pause", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, true, await agent(req)));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/resume", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, false, await agent(req)));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/run", pre, async (req, reply) => reply.status(202).send(await auto.runNow(ctx, uid(req), req.params.id, await agent(req))));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/test", pre, async (req) => {
    const a = await auto.getVisibleAutomation(ctx, uid(req), req.params.id);
    return auto.testTrigger(ctx, uid(req), parse(TriggerBody, req.body ?? undefined)?.trigger ?? a.trigger);
  });
  app.post<{ Params: { id: string; runId: string } }>("/internal/instance/automations/:id/runs/:runId/cancel", pre, async (req) => auto.cancelRun(ctx, uid(req), req.params.id, req.params.runId));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/cancel", pre, async (req) => auto.cancelLiveRuns(ctx, uid(req), req.params.id));
  app.get<{ Params: { id: string } }>("/internal/instance/automations/:id/runs", pre, async (req) => ({ runs: await auto.listRuns(ctx, uid(req), req.params.id) }));
}
