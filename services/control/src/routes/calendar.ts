// /v1/calendar/* and /v1/changes (docs/TIME.md §6). Thin: validation + services/calendar (actor = user).
import { reconcileMorningBrief } from "../services/calendar/morning-brief";
import { EventDeleteQuery } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as cal from "../services/calendar";
import { listChanges, undoChange } from "../services/changes";

const CaldavBody = z.object({ serverUrl: z.string().url().max(500).refine((u) => u.startsWith("https://"), "The calendar server address must start with https://").optional(), username: z.string().trim().min(1).max(300), password: z.string().min(1).max(300), label: z.string().max(100).optional() });
const SyncBody = z.object({ calendarIds: z.array(z.string().max(80)).max(100).optional(), force: z.boolean().optional() });
const ChangesQuery = z.object({ entity: z.enum(["event", "todo", "automation"]).optional(), entityId: z.string().max(200).optional(), sessionId: z.string().max(200).optional(), actor: z.enum(["user", "agent", "automation"]).optional(), limit: z.coerce.number().int().min(1).max(200).optional() });

export function calendarRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const pre = { preHandler: hooks.requireUser };
  const uid = (req: { auth: { user: { id: string } } | null }) => userAuth(req).user.id;

  app.get("/v1/calendar/status", pre, async (req) => cal.calendarStatus(ctx, uid(req)));
  app.get("/v1/calendar/calendars", pre, async (req) => ({ calendars: await cal.listCalendars(ctx, uid(req)) }));
  app.patch<{ Params: { id: string } }>("/v1/calendar/calendars/:id", pre, async (req) => cal.patchCalendar(ctx, uid(req), req.params.id, req.body));

  app.post("/v1/calendar/accounts/caldav", pre, async (req, reply) => {
    const b = parse(CaldavBody, req.body);
    const a = await cal.addCaldavAccount(ctx, uid(req), b);
    void cal.syncNow(ctx, uid(req), { force: true }).catch(() => undefined);
    return reply.status(201).send({ id: a.id, label: a.label });
  });
  app.delete<{ Params: { id: string } }>("/v1/calendar/accounts/:id", pre, async (req) => { await cal.removeAccount(ctx, uid(req), req.params.id); return { ok: true }; });

  app.get("/v1/calendar/events", pre, async (req) => cal.listEvents(ctx, uid(req), req.query));
  app.get<{ Params: { id: string } }>("/v1/calendar/events/:id", pre, async (req) => cal.getEvent(ctx, uid(req), req.params.id));
  app.post("/v1/calendar/events", pre, async (req, reply) => reply.status(201).send(await cal.createEvent(ctx, uid(req), req.body, cal.USER)));
  app.patch<{ Params: { id: string } }>("/v1/calendar/events/:id", pre, async (req) => {
    const q = parse(z.object({ scope: z.string().optional() }), req.query ?? {});
    const rawBody = parse(z.record(z.string(), z.unknown()), req.body ?? {});
    const body = { ...rawBody, ...(q.scope && !rawBody.scope ? { scope: q.scope } : {}) };
    return cal.updateEvent(ctx, uid(req), req.params.id, body, cal.USER);
  });
  app.delete<{ Params: { id: string } }>("/v1/calendar/events/:id", pre, async (req) => {
    const raw = (req.query ?? {}) as Record<string, unknown>;
    // z.coerce.boolean() would read "false" as true: decide notifyGuests here.
    const q = parse(EventDeleteQuery, { ...raw, notifyGuests: undefined });
    return cal.deleteEvent(ctx, uid(req), req.params.id, { scope: q.scope, notifyGuests: raw.notifyGuests === "true" || raw.notifyGuests === "1" }, cal.USER);
  });
  app.post<{ Params: { id: string } }>("/v1/calendar/events/:id/rsvp", pre, async (req) => cal.rsvp(ctx, uid(req), req.params.id, req.body, cal.USER));
  app.post<{ Params: { id: string } }>("/v1/calendar/events/:id/discard", pre, async (req) => { await cal.discardPending(ctx, uid(req), req.params.id); return { ok: true }; });

  app.post("/v1/calendar/find-time", pre, async (req) => cal.findTime(ctx, uid(req), req.body));
  app.post("/v1/calendar/sync", pre, async (req) => cal.syncNow(ctx, uid(req), parse(SyncBody, req.body)));
  app.post("/v1/calendar/parse", pre, async (req) => cal.parseQuickAdd(ctx, uid(req), req.body));
  app.get("/v1/calendar/settings", pre, async (req) => reconcileMorningBrief(ctx, uid(req))); // the Morning brief toggle reads its automation back
  app.patch("/v1/calendar/settings", pre, async (req) => {
    const s = await cal.patchTimeSettings(ctx, uid(req), req.body);
    await ctx.events.event(uid(req), "calendar.changed", {});
    return s;
  });

  app.get("/v1/changes", pre, async (req) => ({ changes: await listChanges(ctx, uid(req), parse(ChangesQuery, req.query)) }));
  app.post<{ Params: { id: string } }>("/v1/changes/:id/undo", pre, async (req) => undoChange(ctx, uid(req), req.params.id));
}
