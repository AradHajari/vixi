// Worker → control alerts (`Worker <WORKER_ALERT_SECRET>`), e.g. the egress accounting job on each Swarm worker
// (infra/hetzner/egress-accounting.py, docs/runbooks/egress-accounting.md). Disabled (404) unless the secret is set.
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { alerts, instances } from "../db/schema";
import { safeEqual } from "../lib/crypto";
import { notFound, unauthorized } from "../lib/errors";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";

export const WorkerAlert = z.object({
  kind: z.literal("egress.upload"),
  instanceId: z.string().uuid(),
  bytes: z.number().int().nonnegative(),
  windowSeconds: z.number().int().positive().max(86_400),
  thresholdBytes: z.number().int().positive(),
  node: z.string().trim().min(1).max(120).optional(),
  destinations: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
});

const DEDUPE_MS = 60 * 60 * 1000;

export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function fmtWindow(s: number): string {
  return s % 60 === 0 ? `${s / 60} min` : `${s} s`;
}

export function workerRoutes(app: FastifyInstance, ctx: Ctx) {
  const requireWorker = async (req: FastifyRequest) => {
    const secret = ctx.env.WORKER_ALERT_SECRET;
    if (!secret) throw notFound("Route not found");
    const h = req.headers.authorization ?? "";
    const tok = h.startsWith("Worker ") ? h.slice(7).trim() : "";
    if (!tok || !safeEqual(tok, secret)) throw unauthorized();
  };

  app.post("/internal/worker/alerts", { preHandler: requireWorker }, async (req) => {
    const b = parse(WorkerAlert, req.body);
    const [inst] = await ctx.db.select({ id: instances.id, userId: instances.userId, serviceName: instances.serviceName })
      .from(instances).where(eq(instances.id, b.instanceId));
    if (!inst) throw notFound("Unknown instance");
    const severity = b.bytes >= 4 * b.thresholdBytes ? "critical" : "warning";
    const message = `Instance uploaded ${fmtBytes(b.bytes)} in ${fmtWindow(b.windowSeconds)} (threshold ${fmtBytes(b.thresholdBytes)})`;
    const since = new Date(ctx.clock.now() - DEDUPE_MS);
    const [open] = await ctx.db.select().from(alerts)
      .where(and(eq(alerts.kind, b.kind), eq(alerts.userId, inst.userId), isNull(alerts.resolvedAt), gte(alerts.createdAt, since)))
      .orderBy(desc(alerts.createdAt)).limit(1);
    const base = {
      instanceId: inst.id, serviceName: inst.serviceName, windowSeconds: b.windowSeconds, thresholdBytes: b.thresholdBytes,
      ...(b.node ? { node: b.node } : {}), ...(b.destinations ? { destinations: b.destinations } : {}),
    };
    let deduped = false;
    if (open) {
      const prev = (open.meta ?? {}) as { bytes?: number; maxBytes?: number; count?: number };
      const maxBytes = Math.max(b.bytes, prev.maxBytes ?? prev.bytes ?? 0);
      const sev = open.severity === "critical" || severity === "critical" ? "critical" : "warning";
      await ctx.db.update(alerts).set({
        severity: sev, message: b.bytes >= maxBytes ? message : open.message,
        meta: { ...base, bytes: b.bytes, maxBytes, count: (prev.count ?? 1) + 1, lastAt: new Date(ctx.clock.now()).toISOString() },
      }).where(eq(alerts.id, open.id));
      deduped = true;
    } else {
      // createdAt from ctx.clock so the dedupe window is consistent with the clock it is compared against.
      await ctx.db.insert(alerts).values({
        kind: b.kind, severity, message, userId: inst.userId, createdAt: new Date(ctx.clock.now()),
        meta: { ...base, bytes: b.bytes, maxBytes: b.bytes, count: 1 },
      });
    }
    await writeAudit(ctx.db, {
      userId: inst.userId, actor: `worker:${b.node ?? "unknown"}`, action: "alert.egress_upload", target: inst.id,
      meta: { bytes: b.bytes, windowSeconds: b.windowSeconds, thresholdBytes: b.thresholdBytes, deduped },
    });
    return { ok: true, severity, deduped };
  });
}
