// W5 connector request hub (REBUILD-PLAN §2.2, D2 §6.5): a user (or their instance, through the `connectors` tool) asks
// for a service Vixi has no connector for; one row per (user, service); admin sees counts per service.
// Once a request names a configured catalog connection (a deploy added it, or its OAuth app was set up), the minutely
// sweep marks it available and tells the person who asked, once (sweepAvailableRequests).
import { CONNECTIONS, type ConnectionDef } from "@hermes/protocol";
import { and, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { connectorRequests } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, instanceAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";
import { isConfigured } from "../services/connections";
import { notifyUser } from "../services/notify";

export const CreateConnectorRequest = z.object({
  service: z.string().trim().min(1).max(80),
  url: z.string().trim().url().max(300).optional(),
  reason: z.string().trim().min(1).max(500),
});

export interface ConnectorRequest { id: string; service: string; url?: string | null; reason: string; status: "requested" | "planned" | "available" | "declined"; createdAt: string }
type Row = typeof connectorRequests.$inferSelect;
export const connectorRequestDto = (r: Row): ConnectorRequest => ({
  id: r.id, service: r.service, url: r.url, reason: r.reason, status: r.status, createdAt: r.createdAt.toISOString(),
});

/** Lower-cased, single-spaced service name: "Air Canada" and "air canada" are one request. */
export const normalizeService = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

// Names people use for a catalog connection (mirrors ALIASES in the plugin's connectors.py).
const ALIASES: Record<string, string> = {
  gmail: "google", "google calendar": "google", gcal: "google", "google drive": "google", gdrive: "google", "google mail": "google",
  outlook: "microsoft", "office 365": "microsoft", "microsoft 365": "microsoft", onedrive: "microsoft", teams: "microsoft",
  "microsoft teams": "microsoft", jira: "atlassian", confluence: "atlassian", twitter: "x", "zoom meetings": "zoom",
  "google classroom": "google_classroom",
};
const norm = (s: string) => normalizeService(s.replace(/[_\-.]+/g, " "));

/** The configured catalog connection a requested service names ("calendly", "google calendar"), or null. */
export function catalogMatch(ctx: Ctx, service: string): ConnectionDef | null {
  const want = norm(service);
  if (!want) return null;
  const usable = CONNECTIONS.filter((d) => d.auth !== "device_only" && isConfigured(ctx.env, d));
  const alias = ALIASES[want];
  if (alias) return usable.find((d) => d.id === alias) ?? null;
  return usable.find((d) => {
    const name = norm(d.name);
    if (want === norm(d.id) || want === name) return true;
    return want.startsWith(`${name} `) && d.unlocks.some((u) => norm(u) === want.slice(name.length + 1));
  }) ?? null;
}

/** "email" when Vixi can really email the person who asked once the connector ships; null promises nothing. The log
 * transport (no email provider configured) has sendNotice too, but it only writes a log line, so it promises nothing. */
export const requestNotify = (ctx: Pick<Ctx, "email">): "email" | null =>
  (ctx.email.sendNotice && ctx.email.name !== "log" ? "email" : null);

/** Minutely: open requests that now name a configured catalog connection become available, and the asker hears once. */
export async function sweepAvailableRequests(ctx: Ctx): Promise<number> {
  const open = await ctx.db.select().from(connectorRequests).where(inArray(connectorRequests.status, ["requested", "planned"]));
  const web = ctx.env.HERMES_WEB_URL.replace(/\/$/, "");
  let n = 0;
  for (const r of open) {
    const def = catalogMatch(ctx, r.service);
    if (!def) continue;
    // Claim the row first (status guard), so overlapping sweeps never notify twice.
    const claimed = await ctx.db.update(connectorRequests).set({ status: "available", updatedAt: new Date(ctx.clock.now()) })
      .where(and(eq(connectorRequests.id, r.id), inArray(connectorRequests.status, ["requested", "planned"]))).returning({ id: connectorRequests.id });
    if (!claimed.length) continue;
    n++;
    await notifyUser(ctx, r.userId, {
      // Worded to be true both for a connector a deploy just added and for an older request that named an app Vixi
      // already had (filed before requests were matched against the catalog): no "new" claim either way.
      kind: "connector_available", subject: `Connect ${def.name} in Vixi`, text: `You asked about ${def.name}. Vixi can connect to it now: one tap and it's ready.`,
      url: `${web}/app/connections?connect=${def.id}`, data: { connection: def.id, requestId: r.id },
    }).catch((err) => ctx.log.warn({ err: String(err) }, "connector_available notice failed"));
    await writeAudit(ctx.db, { userId: r.userId, actor: "system", action: "connector_request.available", target: r.id, meta: { service: r.service, connection: def.id } });
  }
  return n;
}

export async function createConnectorRequest(ctx: Ctx, userId: string, body: z.infer<typeof CreateConnectorRequest>, createdBy: string): Promise<{ row: Row; created: boolean }> {
  const service = normalizeService(body.service);
  const [existing] = await ctx.db.select().from(connectorRequests).where(and(eq(connectorRequests.userId, userId), eq(connectorRequests.service, service)));
  if (existing) return { row: existing, created: false };
  const [row] = await ctx.db.insert(connectorRequests).values({ userId, service, url: body.url ?? null, reason: body.reason, createdBy, createdAt: new Date(ctx.clock.now()) }).returning();
  await writeAudit(ctx.db, { userId, actor: createdBy, action: "connector_request.create", target: row!.id, meta: { service } });
  return { row: row!, created: true };
}

export function connectorRequestRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const inst = { preHandler: hooks.requireInstance };
  const admin = { preHandler: hooks.requireAdmin };

  app.post("/v1/connector-requests", auth, async (req, reply) => {
    const b = parse(CreateConnectorRequest, req.body);
    const { row, created } = await createConnectorRequest(ctx, userAuth(req).user.id, b, `device:${userAuth(req).deviceId}`);
    return reply.status(created ? 201 : 200).send(connectorRequestDto(row));
  });

  app.get("/v1/connector-requests", auth, async (req) => {
    const rows = await ctx.db.select().from(connectorRequests).where(eq(connectorRequests.userId, userAuth(req).user.id)).orderBy(desc(connectorRequests.createdAt));
    return rows.map(connectorRequestDto);
  });

  /** The instance's `connectors(action="request")` tool. */
  app.post("/internal/instance/connector-requests", inst, async (req, reply) => {
    const b = parse(CreateConnectorRequest, req.body);
    const { row, created } = await createConnectorRequest(ctx, instanceAuth(req).userId, b, `instance:${instanceAuth(req).id}`);
    return reply.status(created ? 201 : 200).send({ ...connectorRequestDto(row), notify: requestNotify(ctx) });
  });

  /** Per service: how many users asked, the latest reason, when. Newest demand first. */
  app.get("/v1/admin/connector-requests", admin, async () => {
    const rows = await ctx.db.select({
      service: connectorRequests.service, votes: count(), lastAt: max(connectorRequests.createdAt),
      latestReason: sql<string>`(array_agg(${connectorRequests.reason} order by ${connectorRequests.createdAt} desc))[1]`,
      status: sql<string>`(array_agg(${connectorRequests.status} order by ${connectorRequests.updatedAt} desc))[1]`,
    }).from(connectorRequests).groupBy(connectorRequests.service).orderBy(desc(count()), desc(max(connectorRequests.createdAt)));
    return rows.map((r) => ({ service: r.service, votes: Number(r.votes), status: r.status, latestReason: r.latestReason, lastAt: r.lastAt?.toISOString() ?? null }));
  });
}
