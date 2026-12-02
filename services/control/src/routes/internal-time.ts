// /internal/instance/{calendar,todos,automations}/* for the agent's typed tools (lane D, docs/TIME.md §5.3/5.4).
// requireInstance (Authorization: Instance <token>); the user is the instance owner. Actor = agent, with the calling
// session from header `x-vixi-session` (else body.sessionId) and the swarm member from `x-vixi-member` (else body.memberId).
// Responses are the same JSON as the public /v1 routes. Plus: import (legacy cron jobs), runs/:runId (watcher report),
// from-run (run_save_workflow).
import { AUTOMATION_RUN_STATUSES, AutomationPatch, EventDeleteQuery, PlanDayBody, ReorderBody, TodoInput, TodoListInput, TodoPatch, TodosQuery } from "@hermes/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import * as auto from "../services/automations";
import * as cal from "../services/calendar/index";
import * as todos from "../services/todos";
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
  app.get("/internal/instance/todos", pre, async (req) => ({ todos: await todos.listTodos(ctx, uid(req), parse(TodosQuery, req.query)) }));
  app.post("/internal/instance/todos", pre, async (req, reply) => {
    const a = await agent(req);
    const b = parse(TodoInput, req.body);
    return reply.status(201).send(await todos.createTodo(ctx, uid(req), b, { ...a, sourceSessionId: a.sessionId }));
  });
  app.get<{ Params: { id: string } }>("/internal/instance/todos/:id", pre, async (req) => (await todos.dtos(ctx, [await todos.getTodo(ctx, uid(req), req.params.id)]))[0]);
  app.patch<{ Params: { id: string } }>("/internal/instance/todos/:id", pre, async (req) => {
    const body = { ...parse(JsonObj, req.body ?? {}) };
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
  app.get("/internal/instance/automations", pre, async (req) => ({ automations: await auto.listAutomations(ctx, uid(req), parse(z.object({ state: z.string().optional() }), req.query ?? {})) }));
  app.post("/internal/instance/automations", pre, async (req, reply) => {
    const a = await agent(req);
    const body = { ...parse(JsonObj, req.body ?? {}) }; delete body.sessionId; delete body.memberId;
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
  app.get<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => auto.automationDto(await auto.getAutomation(ctx, uid(req), req.params.id)));
  app.patch<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => {
    const dto = await auto.updateAutomation(ctx, uid(req), req.params.id, parse(AutomationPatch, req.body), await agent(req));
    await auto.afterSave(ctx, uid(req), dto);
    return dto;
  });
  app.delete<{ Params: { id: string } }>("/internal/instance/automations/:id", pre, async (req) => ({ ok: true, changeId: await auto.deleteAutomation(ctx, uid(req), req.params.id, await agent(req)) }));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/pause", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, true, await agent(req)));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/resume", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, false, await agent(req)));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/run", pre, async (req, reply) => reply.status(202).send(await auto.runNow(ctx, uid(req), req.params.id, await agent(req))));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/test", pre, async (req) => {
    const a = await auto.getAutomation(ctx, uid(req), req.params.id);
    return auto.testTrigger(ctx, uid(req), parse(TriggerBody, req.body ?? undefined)?.trigger ?? a.trigger);
  });
  app.post<{ Params: { id: string; runId: string } }>("/internal/instance/automations/:id/runs/:runId/cancel", pre, async (req) => auto.cancelRun(ctx, uid(req), req.params.id, req.params.runId));
  app.post<{ Params: { id: string } }>("/internal/instance/automations/:id/cancel", pre, async (req) => auto.cancelLiveRuns(ctx, uid(req), req.params.id));
  app.get<{ Params: { id: string } }>("/internal/instance/automations/:id/runs", pre, async (req) => ({ runs: await auto.listRuns(ctx, uid(req), req.params.id) }));
}
