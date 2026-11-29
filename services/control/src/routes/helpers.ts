// Fair cloud helper leases (services/cloud-helpers.ts, docs/handoffs/multi-device.md §3). Instance token:
//   POST /internal/instance/helpers/lease   {member_id, run_id} → {granted: true, ttl_s} | {granted: false, position, eta_s, reason}
//   POST /internal/instance/helpers/renew   {member_ids[]}       → {renewed[], lost[], ttl_s}
//   POST /internal/instance/helpers/release {member_id}          → {ok: true, released}
// Only the cloud container counts. A computer running the agent (its runner token) uses its own hardware: every call is
// answered `{granted: true, local: true}` (renew/release `{..., local: true}`) without touching the shared state.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { sha256 } from "../lib/crypto";
import { forbidden, HttpError } from "../lib/errors";
import { CHANNEL_PREFIX } from "../lib/events";
import { parse } from "../lib/validate";
import { HELPER_TTL_MS, lease, RedisHelperStore, release, renew, type HelperStore } from "../services/cloud-helpers";
import { modelGrant } from "../services/plan";

/** `free=3,plus=4,pro=8,org=10` → map; unknown or bad entries are skipped. */
export function parsePerUser(spec: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of spec.split(",")) {
    const [k, v] = part.split("=").map((x) => x.trim());
    const n = Number(v);
    if (k && Number.isInteger(n) && n > 0) out[k] = n;
  }
  return out;
}

/** The per-user cap and paid flag for the tie-break: a paid org seat counts as `org`, else the personal plan. */
export async function helperPlan(ctx: Pick<Ctx, "db" | "env" | "clock">, userId: string): Promise<{ plan: string; cap: number; paid: boolean }> {
  const g = await modelGrant(ctx.db, userId, ctx.clock.now());
  const plan = g.orgId ? "org" : g.id;
  const caps = parsePerUser(ctx.env.CLOUD_HELPERS_PER_USER);
  return { plan, cap: caps[plan] ?? caps.free ?? 3, paid: plan !== "free" };
}

export function helperRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks, store?: HelperStore) {
  const inst = { preHandler: hooks.requireInstance };
  let own: RedisHelperStore | null = null;
  const st: HelperStore = store ?? (own = new RedisHelperStore(ctx.redis, CHANNEL_PREFIX));
  app.addHook("onClose", async () => own?.close());

  /** local = a computer's runner token; else it must be the container's own token while the cloud runs the agent. */
  function caller(req: FastifyRequest): { local: boolean; userId: string } {
    const r = instanceAuth(req);
    const tok = (req.headers.authorization ?? "").split(" ").slice(1).join(" ").trim();
    if (r.runnerKind === "device" && r.runnerTokenHash && sha256(tok) === r.runnerTokenHash) return { local: true, userId: r.userId };
    if (!r.tokenHash || sha256(tok) !== r.tokenHash) throw forbidden("Container token only");
    if (r.runnerKind !== "cloud") throw new HttpError(409, "runner_superseded", "A computer runs this agent now");
    return { local: false, userId: r.userId };
  }
  const id = z.string().min(1).max(200);

  app.post("/internal/instance/helpers/lease", inst, async (req) => {
    const b = parse(z.object({ member_id: id, run_id: id }), req.body);
    const c = caller(req);
    if (c.local) return { granted: true, local: true };
    const p = await helperPlan(ctx, c.userId);
    return st.update((s) => lease(s, { user: c.userId, member: b.member_id, run: b.run_id, paid: p.paid, cap: p.cap, globalMax: ctx.env.CLOUD_HELPERS_MAX, now: ctx.clock.now() }));
  });

  app.post("/internal/instance/helpers/renew", inst, async (req) => {
    const b = parse(z.object({ member_ids: z.array(id).max(200) }), req.body);
    const c = caller(req);
    if (c.local) return { renewed: b.member_ids, lost: [], ttl_s: HELPER_TTL_MS / 1000, local: true };
    const out = await st.update((s) => renew(s, c.userId, b.member_ids, ctx.clock.now()));
    return { ...out, ttl_s: HELPER_TTL_MS / 1000 };
  });

  app.post("/internal/instance/helpers/release", inst, async (req) => {
    const b = parse(z.object({ member_id: id }), req.body);
    const c = caller(req);
    if (c.local) return { ok: true, released: true, local: true };
    const out = await st.update((s) => release(s, c.userId, b.member_id, ctx.clock.now()));
    return { ok: true, ...out };
  });
}
