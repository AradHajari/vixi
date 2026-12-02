// /v1/todos* and /v1/todo-lists* (docs/TIME.md §6). Thin: validation + services/todos (actor = user).
import { PlanDayBody, ReorderBody, TodoInput, TodoListInput, TodoPatch, TodosQuery, partialPatch } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as todos from "../services/todos";
import { syncUser } from "../services/todos/sync";
import * as suggestions from "../services/todos/suggestions";
import { wireAutomations } from "../services/automations";
import { runTodoNow } from "../services/user-agents/tasks";
import { wireUserAgents } from "../services/user-agents/wire";

export const TimeBlockBody = z.object({
  start: z.string().datetime({ offset: true }), end: z.string().datetime({ offset: true }).optional(),
  durationMin: z.number().int().min(5).max(24 * 60).optional(), calendarId: z.string().max(80).optional(),
});
const USER = { actor: "user" as const };

export function todoRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  wireAutomations(); // todo triggers, undo handlers, calendar hooks (runtime, not at import)
  wireUserAgents(); // tasks handed to Vixi or an agent start their background run (docs/AGENTS.md §2)
  const pre = { preHandler: hooks.requireUser };
  const uid = (req: { auth: { user: { id: string } } | null }) => userAuth(req).user.id;

  app.get("/v1/todos", pre, async (req) => ({ todos: await todos.listTodos(ctx, uid(req), parse(TodosQuery, req.query)) }));
  app.post("/v1/todos", pre, async (req, reply) => reply.status(201).send(await todos.createTodo(ctx, uid(req), parse(TodoInput, req.body), USER)));
  app.get<{ Params: { id: string } }>("/v1/todos/:id", pre, async (req) => (await todos.dtos(ctx, [await todos.getTodo(ctx, uid(req), req.params.id)]))[0]);
  app.patch<{ Params: { id: string } }>("/v1/todos/:id", pre, async (req) => todos.updateTodo(ctx, uid(req), req.params.id, parse(TodoPatch, req.body), USER));
  app.delete<{ Params: { id: string } }>("/v1/todos/:id", pre, async (req) => ({ ok: true, changeId: await todos.deleteTodo(ctx, uid(req), req.params.id, USER) }));
  app.post("/v1/todos/reorder", pre, async (req) => todos.reorderTodo(ctx, uid(req), parse(ReorderBody, req.body), USER));
  app.post<{ Params: { id: string } }>("/v1/todos/:id/schedule", pre, async (req, reply) => reply.status(201).send(await todos.timeBlock(ctx, uid(req), req.params.id, parse(TimeBlockBody, req.body), USER)));
  app.post("/v1/todos/plan-day", pre, async (req) => todos.planDay(ctx, uid(req), parse(PlanDayBody, req.body)));
  // AI-owned tasks: start / retry the work, and the changes the AI proposed on its own (docs/AGENTS.md §2).
  app.post<{ Params: { id: string } }>("/v1/todos/:id/run", pre, async (req) => runTodoNow(ctx, uid(req), req.params.id));
  app.get("/v1/todos/suggestions", pre, async (req) => ({ suggestions: await suggestions.listSuggestions(ctx, uid(req)) }));
  app.post<{ Params: { id: string } }>("/v1/todos/suggestions/:id/accept", pre, async (req) => suggestions.acceptSuggestion(ctx, uid(req), req.params.id));
  app.post<{ Params: { id: string } }>("/v1/todos/suggestions/:id/dismiss", pre, async (req) => suggestions.dismissSuggestion(ctx, uid(req), req.params.id));

  app.get("/v1/todo-lists", pre, async (req) => ({ lists: await todos.listLists(ctx, uid(req)) }));
  app.post("/v1/todo-lists", pre, async (req, reply) => reply.status(201).send(await todos.createList(ctx, uid(req), parse(TodoListInput, req.body))));
  app.patch<{ Params: { id: string } }>("/v1/todo-lists/:id", pre, async (req) => todos.patchList(ctx, uid(req), req.params.id, parse(partialPatch(TodoListInput), req.body)));
  app.post("/v1/todo-lists/sync", pre, async (req) => syncUser(ctx, uid(req)));
}
