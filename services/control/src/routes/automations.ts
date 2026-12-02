// /v1/automations* (docs/TIME.md §6) + lane B hooks (/v1/hooks/a/:id/:secret, /v1/hooks/gmail, /v1/hooks/todoist).
import { AutomationPatch } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as auto from "../services/automations";
import { handleTodoistHook } from "../services/todos/sync";

const ListQuery = z.object({ state: z.enum(["active", "paused", "done", "error"]).optional(), agentId: z.string().max(80).optional() });
const RangeQuery = z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) });
const RunsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() });
const TestBody = z.object({ trigger: z.unknown() });
const USER = { actor: "user" as const };

export function automationRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  auto.wireAutomations(); // todo triggers, undo handlers, calendar hooks (runtime, not at import)
  const pre = { preHandler: hooks.requireUser };
  const uid = (req: { auth: { user: { id: string } } | null }) => userAuth(req).user.id;

  app.get("/v1/automations", pre, async (req) => ({ automations: await auto.listAutomations(ctx, uid(req), parse(ListQuery, req.query)) }));
  app.post("/v1/automations", pre, async (req, reply) => {
    const { dto } = await auto.createAutomation(ctx, uid(req), req.body, USER);
    await auto.afterSave(ctx, uid(req), dto);
    return reply.status(201).send(dto);
  });
  app.get("/v1/automations/occurrences", pre, async (req) => {
    const q = parse(RangeQuery, req.query);
    return { occurrences: await auto.occurrences(ctx, uid(req), q.from, q.to) };
  });
  app.post("/v1/automations/test", pre, async (req) => auto.testTrigger(ctx, uid(req), parse(TestBody, req.body).trigger));
  // Unsaved automation preview (the clients' editor calls /draft/test): same as /test, `trigger` in the body.
  app.post("/v1/automations/draft/test", pre, async (req) => auto.testTrigger(ctx, uid(req), parse(TestBody, req.body).trigger));
  app.post("/v1/automations/signal", pre, async (req) => auto.handleSignal(ctx, uid(req), req.body));
  app.get<{ Params: { id: string } }>("/v1/automations/:id", pre, async (req) => auto.automationDto(await auto.getVisibleAutomation(ctx, uid(req), req.params.id)));
  app.patch<{ Params: { id: string } }>("/v1/automations/:id", pre, async (req) => {
    const dto = await auto.updateAutomation(ctx, uid(req), req.params.id, parse(AutomationPatch, req.body), USER);
    await auto.afterSave(ctx, uid(req), dto);
    return dto;
  });
  app.delete<{ Params: { id: string } }>("/v1/automations/:id", pre, async (req) => ({ ok: true, changeId: await auto.deleteAutomation(ctx, uid(req), req.params.id, USER) }));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/webhook/rotate", pre, async (req) => auto.rotateWebhook(ctx, uid(req), req.params.id));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/pause", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, true, USER));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/resume", pre, async (req) => auto.setPaused(ctx, uid(req), req.params.id, false, USER));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/run", pre, async (req, reply) => reply.status(202).send(await auto.runNow(ctx, uid(req), req.params.id, USER)));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/test", pre, async (req) => {
    const a = await auto.getVisibleAutomation(ctx, uid(req), req.params.id);
    const body = (req.body ?? {}) as { trigger?: unknown };
    return auto.testTrigger(ctx, uid(req), body.trigger ?? a.trigger);
  });
  // Stop a live run (upstream `hermes cron cancel`): idempotent, a finished run comes back unchanged.
  app.post<{ Params: { id: string; runId: string } }>("/v1/automations/:id/runs/:runId/cancel", pre, async (req) => auto.cancelRun(ctx, uid(req), req.params.id, req.params.runId));
  app.post<{ Params: { id: string } }>("/v1/automations/:id/cancel", pre, async (req) => auto.cancelLiveRuns(ctx, uid(req), req.params.id));
  app.get<{ Params: { id: string } }>("/v1/automations/:id/runs", pre, async (req) => ({ runs: await auto.listRuns(ctx, uid(req), req.params.id, parse(RunsQuery, req.query).limit) }));

  // Hooks: raw bodies (signatures are over the exact bytes).
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, String(body ?? "")));
    const limit = { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } };
    const json = (raw: unknown) => { try { return typeof raw === "string" && raw ? JSON.parse(raw) : {}; } catch { return { raw: String(raw).slice(0, 20_000) }; } };

    s.post<{ Params: { id: string; secret: string } }>("/v1/hooks/a/:id/:secret", limit, async (req, reply) => {
      const raw = typeof req.body === "string" ? req.body : "";
      const r = await auto.handleAutomationWebhook(ctx, req.params.id, req.params.secret, json(raw), req.headers as Record<string, unknown>, raw);
      return reply.status(202).send(r);
    });
    s.post("/v1/hooks/gmail", limit, async (req, reply) => {
      await auto.handleGmailPush(ctx, json(req.body), req.headers as Record<string, unknown>, (req.query ?? {}) as Record<string, unknown>);
      return reply.status(204).send();
    });
    s.post("/v1/hooks/todoist", limit, async (req, reply) => {
      await handleTodoistHook(ctx, typeof req.body === "string" ? req.body : "", req.headers as Record<string, unknown>);
      return reply.status(200).send({ ok: true });
    });
  });
}
