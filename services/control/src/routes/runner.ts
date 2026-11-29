// On-device runner (docs/perf/on-device-offload.md): a paired computer (vixi-node) runs the user's agent while it is
// online; the container sleeps. One runner at a time, fenced by `instances.runner_gen`.
//
// Computer (node token, platform "node"):
//   GET  /v1/runner                      → RunnerInfo
//   POST /v1/runner/claim                → {gen, token, env, checkpoint|null}   409 busy | runner_preparing | runner_other
//   GET  /v1/runner/checkpoint           → the newest state tarball (application/gzip)
//   PUT  /v1/runner/checkpoint?gen=N     raw tarball → {gen, sha256, bytes}      409 runner_superseded
//   POST /v1/runner/heartbeat {gen}      → RunnerInfo                            409 runner_superseded
//   POST /v1/runner/release {gen, resume?, reason?}  → RunnerInfo (the cloud takes over; resume → wakes it now;
//                                        reason "handoff" = released for the computer in runner_handoff_to)
// Multi-device placement (docs/handoffs/multi-device.md §2-3, services/placement.ts):
//   POST /v1/runner/facts {RunnerFacts}  → {role, reason, primary, handoff}
//   claim from a computer that sent facts: 409 runner_standby {primary, retryAfterSec} | runner_handoff {retryAfterSec: 5}
//   heartbeat replies carry `handoff` (device id the holder should release to, when idle) | null
//   GET  /v1/runner/helper-env           → {env, gen}  (model access for an eligible helper host)   409 not_eligible
//   GET  /v1/runner/placement            → {primary, handoff, reason, devices[]}  (any of the user's devices)
// Container (instance token; never the computer's runner token):
//   PUT  /internal/instance/runner/checkpoint   its state at sleep (agent flush), so a claim never has to wake it; the
//                                               computer's sidecar uses the same route with its runner token
//   GET  /internal/instance/runner/checkpoint   the computer's newest state, imported at boot (runner_import.py)
// Computer's agent (runner files token `rf1.<instanceId>.<gen>.<hmac>`, only while that gen runs):
//   POST /v1/runner/files/v1/run         streamed to the files service (python/hermes_files server.py) as the instance
import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { pipeline, type Readable, Transform } from "node:stream";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { activity, devices, instances } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, instanceAuth } from "../lib/auth";
import { randomToken, sha256 } from "../lib/crypto";
import { forbidden, HttpError, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { CHANNEL_PREFIX } from "../lib/events";
import { PLATFORM_HELD } from "../services/connections";
import { filesToken, RUNNER_GRACE_MS, RUNNER_OFFLINE_MAX_MS, runnerFilesToken, type InstanceRow } from "../services/orchestrator";
import type { ActivitySnapshot } from "@hermes/protocol";
import { attentiveDevices, devicesOnline } from "../services/device-presence";
import { place, SANDBOX_KINDS, type Placement, type PlacementDevice, type Ref, type RunnerFacts } from "../services/placement";
import { SNAPSHOT_EXPIRY_MS } from "../services/reaper";

const MAX_CKPT = 64 * 1024 * 1024;
const MAX_LAYER = 48 * 1024 * 1024;   // one layer upload (clients split at 32 MB raw: runner_state.LAYER_MAX)
const MAX_MANIFEST = 16 * 1024 * 1024;
/** How long a claim waits for the cloud to finish sleeping before answering runner_preparing (the computer retries). */
const CLAIM_DRAIN_WAIT_MS = 3_000;
/** A computer that leaves (not a handoff) pre-wakes the cloud when the person used an app this recently, or has one open. */
const RELEASE_PREWAKE_ACTIVE_MS = 15 * 60_000;
/** A heartbeat from a holder whose tunnel is down holds the lease this long: the node's 30 s cadence plus slack. */
export const RUNNER_HEARTBEAT_LEASE_MS = 45_000;
export { RUNNER_OFFLINE_MAX_MS } from "../services/orchestrator";
/** ms the device holder still holds the lease: Infinity while connected, the rest of the reconnect grace after a drop. */
function leaseLeftMs(r: InstanceRow, now: number): number {
  if (r.runnerKind !== "device") return 0;
  if (r.runnerOnline) return Infinity;
  return Math.max(0, RUNNER_GRACE_MS - (now - (r.runnerSeenAt?.getTime() ?? 0)));
}
const superseded = () => new HttpError(409, "runner_superseded", "Another runner took over; claim again");

const RunnerFactsBody = z.object({
  os: z.string().max(40), arch: z.string().max(40),
  cores: z.number().int().min(0).max(4096), perf_cores: z.number().int().min(0).max(4096), mem_gb: z.number().min(0).max(1 << 20),
  on_battery: z.boolean(), battery_pct: z.number().min(0).max(100).nullable(),
  thermal: z.string().max(20), sandbox: z.enum(SANDBOX_KINDS), pack: z.boolean(),
  pack_version: z.string().max(80).nullable().optional(), app_version: z.string().max(80).nullable().optional(),
  enabled: z.boolean(), preferred: z.boolean(), helper_host: z.boolean(),
  sandbox_probe: z.enum(["ok", "failed"]).nullable().optional(),
  gateway_crash_loop: z.object({ since: z.string().max(40), count: z.number().int().min(0).max(1_000_000) }).nullable().optional(),
});

/**
 * Is the primary busy (an active turn or helper), and for how long has it been idle? From what the runner itself reports:
 * the activity snapshot (POST /internal/instance/activity: the container with its instance token, a computer's sidecar
 * with its runner token) that the reaper's idle rule reads too. `busy` = activeRuns > 0 or activeSubagents > 0 in a
 * snapshot younger than SNAPSHOT_EXPIRY_MS. `idleMs` = now minus the later of the last busy snapshot (activity table, last
 * hour) and the person's last activity; Infinity when nothing is known.
 */
export async function runnerBusy(ctx: Pick<Ctx, "db">, r: InstanceRow, now: number): Promise<{ busy: boolean; idleMs: number }> {
  const fresh = !!r.lastSnapshotAt && now - r.lastSnapshotAt.getTime() <= SNAPSHOT_EXPIRY_MS;
  const snap = fresh ? (r.lastSnapshot as ActivitySnapshot | null) : null;
  if (snap && (snap.activeRuns > 0 || snap.activeSubagents > 0)) return { busy: true, idleMs: 0 };
  const [last] = await ctx.db.select({ at: activity.at }).from(activity)
    .where(and(eq(activity.instanceId, r.id), gte(activity.at, new Date(now - 3600_000)),
      sql`(coalesce((${activity.snapshot}->>'activeRuns')::int, 0) > 0 or coalesce((${activity.snapshot}->>'activeSubagents')::int, 0) > 0)`))
    .orderBy(desc(activity.at)).limit(1);
  const userAt = snap?.lastUserActivityAt ? Date.parse(snap.lastUserActivityAt) : 0;
  const since = Math.max(last?.at.getTime() ?? 0, userAt);
  return { busy: false, idleMs: since ? Math.max(0, now - since) : Infinity };
}

function info(row: InstanceRow, deviceId?: string) {
  return {
    kind: row.runnerKind, gen: row.runnerGen, online: row.runnerOnline, mine: !!deviceId && row.runnerDeviceId === deviceId && row.runnerKind === "device",
    deviceId: row.runnerKind === "device" ? row.runnerDeviceId : null, container: row.status,
    checkpoint: row.runnerCkptKey ? { gen: row.runnerCkptGen, sha256: row.runnerCkptSha, by: row.runnerCkptBy, at: row.runnerCkptAt?.toISOString() ?? null, pending: row.runnerCkptPending } : null,
  };
}

export function runnerRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const user = { preHandler: hooks.requireUser };
  const inst = { preHandler: hooks.requireInstance };

  /** The caller must be a paired computer (its own keys, not a platform-held runtime device). */
  async function computer(req: FastifyRequest): Promise<{ userId: string; deviceId: string }> {
    const deviceId = userAuth(req).deviceId;
    const [d] = await ctx.db.select({ platform: devices.platform, publicKey: devices.publicKey }).from(devices).where(eq(devices.id, deviceId));
    if (!d || d.platform !== "node" || d.publicKey === PLATFORM_HELD) throw forbidden("Only a paired computer can run Vixi");
    return { userId: userAuth(req).user.id, deviceId };
  }
  async function row(userId: string) {
    const r = await ctx.orchestrator.get(userId);
    if (!r) throw notFound("No instance");
    return r;
  }
  /** Placement for the user right now (services/placement.ts), from devices, edge presence and the runner's activity. */
  async function placement(userId: string, r: InstanceRow | null) {
    const rows = await ctx.db.select({ id: devices.id, name: devices.name, os: devices.os, platform: devices.platform, publicKey: devices.publicKey, createdAt: devices.createdAt,
      lastSeenAt: devices.lastSeenAt, revokedAt: devices.revokedAt, runnerFacts: devices.runnerFacts, runnerFactsAt: devices.runnerFactsAt })
      .from(devices).where(and(eq(devices.userId, userId), isNull(devices.revokedAt)));
    const online = await devicesOnline(ctx, rows);
    const now = ctx.clock.now();
    const list: PlacementDevice[] = rows.map((d) => ({
      id: d.id, platform: d.platform, ownKeys: d.publicKey !== PLATFORM_HELD, revoked: !!d.revokedAt, online: !!online.get(d.id),
      createdAt: d.createdAt.getTime(), facts: (d.runnerFacts as RunnerFacts | null) ?? null, factsAt: d.runnerFactsAt?.getTime() ?? null,
    }));
    const { busy, idleMs } = r ? await runnerBusy(ctx, r, now) : { busy: false, idleMs: Infinity };
    // A holder whose tunnel just blipped still holds the lease for RUNNER_GRACE_MS (as in wakeNow): its busy turn counts.
    const runner = r ? { kind: r.runnerKind, deviceId: r.runnerDeviceId, live: r.runnerKind === "device" && leaseLeftMs(r, now) > 0 } : { kind: "cloud" as const, deviceId: null, live: false };
    const p = place({ devices: list, runner, busy, idleMs, now });
    return { p, rows, online };
  }
  /** The stored handoff target while placement still wants it; a stale one is cleared (gen-fenced). */
  async function liveHandoff(r: InstanceRow, p: Placement): Promise<string | null> {
    if (!r.runnerHandoffTo) return null;
    if (p.handoff === r.runnerHandoffTo) return r.runnerHandoffTo;
    await ctx.db.update(instances).set({ runnerHandoffTo: null }).where(and(eq(instances.id, r.id), eq(instances.runnerGen, r.runnerGen)));
    return null;
  }
  const refOut = (x: Ref) => ({ kind: x.kind, deviceId: x.deviceId });

  const ckptKey = (r: InstanceRow, gen: number, by: string, sha: string, ext = "tgz") => `runner/${r.id}/${gen}-${by}-${ctx.clock.now()}-${sha.slice(0, 12)}.${ext}`;
  async function store(r: InstanceRow, gen: number, by: "cloud" | "device", body: Buffer, manifest = false) {
    if (!body?.length) throw invalid("Empty checkpoint");
    if (manifest) checkManifest(body);
    const sha = createHash("sha256").update(body).digest("hex");
    const key = ckptKey(r, gen, by, sha, manifest ? "json" : "tgz");
    await ctx.blobs.put(key, body, manifest ? "application/json" : "application/gzip");
    // Fenced at write time, not only at auth: a claim or release that bumped the gen during the upload wins, and the
    // superseded writer neither repoints the checkpoint nor collects layers the new holder imported. The previous key
    // (to collect) is read under the same row lock.
    const prevKey = await ctx.db.transaction(async (tx) => {
      const [cur] = await tx.select({ key: instances.runnerCkptKey, gen: instances.runnerGen, kind: instances.runnerKind }).from(instances).where(eq(instances.id, r.id)).for("update");
      if (!cur || cur.gen !== gen || cur.kind !== by) return undefined;
      await tx.update(instances).set({ runnerCkptKey: key, runnerCkptSha: sha, runnerCkptGen: gen, runnerCkptBy: by, runnerCkptAt: new Date(ctx.clock.now()), runnerCkptPending: by === "device" })
        .where(eq(instances.id, r.id));
      return cur.key ?? null;
    });
    if (prevKey === undefined) {
      await ctx.blobs.delete(key).catch(() => undefined);
      throw superseded();
    }
    if (prevKey && prevKey !== key) {
      // Format 2: the layers the old manifest used and the new one does not are dead.
      const keep = new Set(manifestLayers(key.endsWith(".json") ? body : null));
      for (const l of await oldLayers(prevKey)) if (!keep.has(l)) await ctx.blobs.delete(layerKey(r, l)).catch(() => undefined);
      await ctx.blobs.delete(prevKey).catch(() => undefined);
    }
    return { gen, sha256: sha, bytes: body.length };
  }
  // ---- format 2 (python/hermes_cloud runner_state: layered content-addressed chunks) ----
  const LAYER_ID = /^[0-9a-f]{64}$/;
  const layerKey = (r: InstanceRow, id: string) => `runner/${r.id}/l/${id}.tgz`;
  function manifestLayers(body: Buffer | null): string[] {
    if (!body) return [];
    try {
      const m = JSON.parse(body.toString("utf8")) as { chunks?: Record<string, string> };
      return [...new Set(Object.values(m.chunks ?? {}))].filter((l) => LAYER_ID.test(l));
    } catch { return []; }
  }
  async function oldLayers(key: string): Promise<string[]> {
    if (!key.endsWith(".json")) return [];
    const b = await ctx.blobs.get(key).catch(() => null);
    return manifestLayers(b?.body ?? null);
  }
  async function storeLayer(r: InstanceRow, body: Buffer) {
    if (!body?.length) throw invalid("Empty layer");
    const id = createHash("sha256").update(body).digest("hex");
    await ctx.blobs.put(layerKey(r, id), body, "application/gzip");
    return { id, bytes: body.length };
  }
  function checkManifest(body: Buffer) {
    let m: { v?: number; files?: Record<string, { c?: string[] }>; chunks?: Record<string, string> };
    try { m = JSON.parse(body.toString("utf8")); } catch { throw invalid("Manifest is not JSON"); }
    if (m.v !== 2 || typeof m.files !== "object" || typeof m.chunks !== "object") throw invalid("Not a format-2 manifest");
    for (const f of Object.values(m.files ?? {})) for (const h of f.c ?? []) if (!m.chunks![h]) throw invalid("Manifest names a chunk with no layer");
    if (manifestLayers(body).length !== new Set(Object.values(m.chunks ?? {})).size) throw invalid("Bad layer id");
  }

  app.get("/v1/runner", user, async (req) => {
    const c = await computer(req);
    return info(await row(c.userId), c.deviceId);
  });

  // Files service proxy for the computer's agent. Bodies (a tar of the inputs, up to 600 MB) and replies stream through.
  const FILES_MAX = 600 * 1024 * 1024;
  const FILES_PER_INSTANCE = 2;
  const FILES_TIMEOUT_MS = 10 * 60_000;   // upstream socket idle
  const filesBusy = new Map<string, number>();
  app.register(async (sub) => {
    sub.removeAllContentTypeParsers();
    sub.addContentTypeParser("*", { bodyLimit: FILES_MAX }, (_req, payload, done) => done(null, payload));
    sub.post("/v1/runner/files/v1/run", { bodyLimit: FILES_MAX, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
      const m = /^Bearer (rf1)\.([0-9a-f-]{36})\.(\d+)\.([0-9a-f]{64})$/.exec(String(req.headers.authorization ?? ""));
      if (!m) throw new HttpError(401, "unauthorized", "files token required");
      const [, , id, genS, mac] = m;
      const gen = Number(genS);
      const want = runnerFilesToken(ctx.env, id!, gen).split(".")[3]!;
      if (!timingSafeEqual(Buffer.from(want), Buffer.from(mac!))) throw new HttpError(401, "unauthorized", "invalid files token");
      const [r] = await ctx.db.select().from(instances).where(eq(instances.id, id!));
      if (!r || r.runnerKind !== "device" || r.runnerGen !== gen) throw superseded();
      const rawLen = req.headers["content-length"];
      const hasLen = rawLen !== undefined && rawLen !== "";
      const len = hasLen ? Number(rawLen) : -1;
      if (hasLen && !(Number.isFinite(len) && len >= 0 && len <= FILES_MAX)) {
        throw new HttpError(413, "too_large", "request body over 600 MB");
      }
      const busy = filesBusy.get(id!) ?? 0;
      if (busy >= FILES_PER_INSTANCE) throw new HttpError(429, "busy", "The file service is busy right now");
      filesBusy.set(id!, busy + 1);
      const done = () => { const n = (filesBusy.get(id!) ?? 1) - 1; if (n > 0) filesBusy.set(id!, n); else filesBusy.delete(id!); };
      const target = new URL(ctx.env.HERMES_FILES_URL.replace(/\/+$/, "") + "/v1/run");
      const mod = target.protocol === "https:" ? https : http;
      const bodyStream = req.body as Readable;
      let seenBytes = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          seenBytes += chunk.length;
          if (seenBytes > FILES_MAX) {
            cb(new HttpError(413, "too_large", "request body over 600 MB"));
            return;
          }
          cb(null, chunk);
        },
      });
      reply.hijack();
      return await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => { if (!settled) { settled = true; done(); resolve(); } };
        const sendJsonErr = (status: number, code: string, message: string) => {
          if (reply.raw.headersSent || reply.raw.destroyed) { reply.raw.destroy(); return; }
          const payload = JSON.stringify({ error: { code, message } });
          reply.raw.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) });
          reply.raw.end(payload);
        };
        const headers: Record<string, string> = {
          "content-type": "application/x-tar",
          authorization: `Bearer ${filesToken(ctx.env, id!)}`,
          ...(hasLen ? { "content-length": String(len) } : {}),
        };
        const up = mod.request(target, { method: "POST", headers }, (res) => {
          reply.raw.writeHead(res.statusCode ?? 502, {
            "content-type": res.headers["content-type"] ?? "application/octet-stream",
            ...(res.headers["content-length"] ? { "content-length": res.headers["content-length"] } : {}),
          });
          // pipeline (not pipe): a client that goes away mid-reply destroys the upstream too, and the slot is released.
          pipeline(res, reply.raw, (err) => { if (err) up.destroy(); finish(); });
        });
        up.setTimeout(FILES_TIMEOUT_MS, () => up.destroy(new Error("files timeout")));
        up.on("error", (err) => {
          ctx.log.warn({ err: String(err) }, "runner files proxy failed");
          bodyStream.destroy();
          sendJsonErr(502, "unavailable", "The file service is not reachable");
          finish();
        });
        // Backstop: the client's connection closed before the reply finished (also after its body was fully received,
        // when "aborted" no longer fires).
        reply.raw.on("close", () => { if (!reply.raw.writableFinished) { up.destroy(); bodyStream.destroy(); } finish(); });
        req.raw.on("aborted", () => { up.destroy(); bodyStream.destroy(); finish(); });
        pipeline(bodyStream, limiter, up, (err) => {
          if (!err) return;
          if (err instanceof HttpError && err.status === 413) {
            up.destroy();
            sendJsonErr(413, "too_large", "request body over 600 MB");
            finish();
            return;
          }
          // Upstream errors or client aborts are already handled above; ensure upstream is torn down and slot released.
          if (!up.destroyed) up.destroy();
          if (!reply.raw.headersSent && !reply.raw.destroyed) sendJsonErr(502, "unavailable", "The file service is not reachable");
          finish();
        });
      });
    });
  });
  // A user's computer can't reach a self-hosted server's model proxy, so an agent there could not answer anything.
  const refuseSelfHosted = () => {
    if (ctx.env.SELF_HOSTED) throw new HttpError(501, "not_configured", "Running Vixi on your own computer isn't available on a self-hosted server. Vixi runs on the server instead.");
  };
  app.post("/v1/runner/claim", { ...user, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    refuseSelfHosted();
    const c = await computer(req);
    let r = await ctx.orchestrator.ensure(c.userId);
    // A computer that reports facts is placed by rank (services/placement.ts); one that never did (older desktop) keeps
    // first come, `runner_other`.
    const [me] = await ctx.db.select({ facts: devices.runnerFacts }).from(devices).where(eq(devices.id, c.deviceId));
    if (me?.facts) {
      const { p } = await placement(c.userId, r);
      if (p.primary.deviceId !== c.deviceId) {
        throw new HttpError(409, "runner_standby", "Another computer runs Vixi; this one helps", { primary: refOut(p.acting), reason: p.reason, retryAfterSec: p.reason === "busy" ? 15 : 30 });
      }
      if (p.handoff === c.deviceId) {
        await ctx.db.update(instances).set({ runnerHandoffTo: c.deviceId }).where(and(eq(instances.id, r.id), eq(instances.runnerGen, r.runnerGen)));
        throw new HttpError(409, "runner_handoff", "Moving Vixi to this computer once the other one is free", { primary: refOut(p.acting), retryAfterSec: 5 });
      }
    }
    // Another computer holds the lease: while connected, or within the reconnect grace after a tunnel blip (its turn
    // is still running there; taking over now would cut it off and reject its reconnect).
    const otherLeft = r.runnerKind === "device" && r.runnerDeviceId !== c.deviceId ? leaseLeftMs(r, ctx.clock.now()) : 0;
    if (otherLeft > 0) {
      throw new HttpError(409, "runner_other", "Another computer is running Vixi right now", { deviceId: r.runnerDeviceId, ...(r.runnerOnline ? {} : { retryAfterSec: Math.ceil(otherLeft / 1000) }) });
    }
    // The cloud was put to sleep for this claim: a wake that came in meanwhile (finishDrain leaves it to the computer)
    // must still happen if the claim does not go through.
    let slept = false;
    const unclaimed = async (err: unknown) => {
      const cur = slept ? await ctx.orchestrator.get(c.userId) : null;
      // Only a wake that arrived during this drain (an older, already-served one must not start the cloud again).
      if (cur?.wakeRequestedAt && cur.drainStartedAt && cur.wakeRequestedAt >= cur.drainStartedAt) void ctx.orchestrator.wake(c.userId, "system:wake-after-drain").catch(() => undefined);
      return err;
    };
    if (r.runnerKind === "cloud") {
      // The container's state must be saved before the computer starts: a running container is put to sleep (its agent
      // uploads a checkpoint on the way down); one that never saved since this feature shipped is woken once so it can.
      if (["running", "waking", "provisioning", "draining"].includes(r.status)) {
        try {
          // Bounded: the request is not held for the whole drain; the computer retries runner_preparing.
          await ctx.orchestrator.sleep(c.userId, { actor: `device:${c.deviceId}`, reason: "runner_device", wait: CLAIM_DRAIN_WAIT_MS });
        } catch (err) {
          if (err instanceof HttpError && err.status === 409) throw new HttpError(409, "busy", "Vixi is finishing something in the cloud; trying again shortly", { retryAfterSec: 20 });
          throw err;
        }
        r = await row(c.userId);
        if (r.status !== "asleep") throw new HttpError(409, "runner_preparing", "Saving your Vixi in the cloud", { retryAfterSec: 5 });
        slept = true;
      }
      if (!r.runnerCkptKey && r.wokeAt) {
        void ctx.orchestrator.wake(c.userId, "system:runner-export").catch(() => undefined);
        throw new HttpError(409, "runner_preparing", "Getting your Vixi ready to move to this computer", { retryAfterSec: 15 });
      }
    }
    // A node that cannot read format-2 checkpoints must not take an instance whose newest state is one.
    if (r.runnerCkptKey?.endsWith(".json") && req.headers["x-runner-ckpt"] !== "2") {
      throw await unclaimed(new HttpError(409, "runner_update", "Update the Vixi AI app to run Vixi on this computer", { retryAfterSec: 3600 }));
    }
    const token = randomToken(32);
    try {
      r = await ctx.orchestrator.runnerAssign(r, c.deviceId, token);
    } catch (err) { throw await unclaimed(err); }
    const env = await ctx.orchestrator.runnerEnv(r, token);
    return { gen: r.runnerGen, token, env, checkpoint: info(r).checkpoint };
  });

  app.get("/v1/runner/checkpoint", user, async (req, reply) => {
    const c = await computer(req);
    const r = await row(c.userId);
    if (!r.runnerCkptKey) throw notFound("No checkpoint");
    const b = await ctx.blobs.get(r.runnerCkptKey);
    if (!b) throw notFound("Checkpoint missing");
    reply.header("cache-control", "no-store").header("x-runner-ckpt-gen", String(r.runnerCkptGen ?? 0)).header("x-runner-ckpt-sha256", r.runnerCkptSha ?? "");
    return reply.type(r.runnerCkptKey.endsWith(".json") ? "application/json" : "application/gzip").send(b.body);
  });
  app.get("/v1/runner/layer/:id", user, async (req, reply) => {
    const c = await computer(req);
    const id = (req.params as { id: string }).id;
    if (!LAYER_ID.test(id)) throw notFound("No such layer");
    const b = await ctx.blobs.get(layerKey(await row(c.userId), id));
    if (!b) throw notFound("No such layer");
    return reply.header("cache-control", "no-store").type("application/gzip").send(b.body);
  });

  const GenQuery = z.object({ gen: z.coerce.number().int().nonnegative() });
  app.put("/v1/runner/checkpoint", { ...user, bodyLimit: MAX_CKPT, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const c = await computer(req);
    const { gen } = parse(GenQuery, req.query ?? {});
    const r = await row(c.userId);
    if (r.runnerKind !== "device" || r.runnerDeviceId !== c.deviceId || r.runnerGen !== gen) throw superseded();
    return store(r, gen, "device", req.body as Buffer);
  });

  app.post("/v1/runner/heartbeat", user, async (req) => {
    const c = await computer(req);
    const b = parse(z.object({ gen: z.number().int() }), req.body);
    const r = await row(c.userId);
    if (r.runnerKind !== "device" || r.runnerDeviceId !== c.deviceId || r.runnerGen !== b.gen) throw superseded();
    // A heartbeat is a sign of life: the holder whose tunnel is not up yet (warm-up after a claim) or blipped keeps the
    // lease until its next heartbeat is due (RUNNER_HEARTBEAT_LEASE_MS: the node beats every 30 s, longer than the 15 s
    // RUNNER_GRACE_MS), so wakeNow and the reaper do not hand the instance to the cloud under it. runner_seen_at is set
    // ahead (lease end - RUNNER_GRACE_MS) so every reader keeps its one rule. Bounded: a computer that heartbeats but whose
    // tunnel stays down for RUNNER_OFFLINE_MAX_MS gets no more extensions (the cloud takes over instead of nobody
    // answering). Fenced by gen in SQL: a takeover that raced this request wins.
    await heartbeatLease(r, b.gen);
    const handoff = r.runnerHandoffTo ? await liveHandoff(r, (await placement(c.userId, r)).p) : null;
    return { ...info(r, c.deviceId), handoff };
  });

  app.post("/v1/runner/facts", { ...user, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const c = await computer(req);
    const f = parse(RunnerFactsBody, req.body);
    await ctx.db.update(devices).set({ runnerFacts: f, runnerFactsAt: new Date(ctx.clock.now()) }).where(eq(devices.id, c.deviceId));
    const r = (await ctx.orchestrator.get(c.userId)) ?? null;
    const { p } = await placement(c.userId, r);
    const mine = p.devices.get(c.deviceId)!;
    return { role: mine.role, reason: mine.roleReason, primary: refOut(p.acting), handoff: r ? await liveHandoff(r, p) : null };
  });

  app.get("/v1/runner/helper-env", user, async (req, reply) => {
    refuseSelfHosted();
    const c = await computer(req);
    const r = await row(c.userId);
    const { p } = await placement(c.userId, r);
    const mine = p.devices.get(c.deviceId);
    // A primary that runs right now and is not this computer: a live device lease, or a cloud container that is up.
    const hasPrimary = r.runnerKind === "device" ? r.runnerOnline && r.runnerDeviceId !== c.deviceId : ["running", "waking"].includes(r.status);
    if (!mine?.eligible || p.acting.deviceId === c.deviceId || !hasPrimary) {
      const why = !mine?.eligible ? (mine?.reason ?? "not_computer") : p.acting.deviceId === c.deviceId ? "primary" : "no_primary";
      throw new HttpError(409, "not_eligible", "This computer cannot help right now", { reason: why });
    }
    reply.header("cache-control", "no-store");
    return { gen: r.runnerGen, env: await ctx.orchestrator.helperEnv(r, c.deviceId) };
  });

  app.get("/v1/runner/placement", user, async (req, reply) => {
    const r = (await ctx.orchestrator.get(userAuth(req).user.id)) ?? null;
    const { p, rows, online } = await placement(userAuth(req).user.id, r);
    const name = (id: string | null) => rows.find((d) => d.id === id)?.name ?? null;
    reply.header("cache-control", "no-store");
    return {
      primary: { ...refOut(p.acting), name: p.acting.kind === "cloud" ? "Cloud" : name(p.acting.deviceId) },
      handoff: r ? await liveHandoff(r, p) : null, reason: p.reason,
      devices: rows.map((d) => {
        const dp = p.devices.get(d.id)!;
        return { id: d.id, name: d.name, os: d.os, platform: d.platform, online: !!online.get(d.id), role: dp.role, reason: dp.roleReason,
          facts: d.runnerFacts ?? null, factsAt: d.runnerFactsAt?.toISOString() ?? null };
      }),
    };
  });

  app.post("/v1/runner/release", user, async (req) => {
    const c = await computer(req);
    const b = parse(z.object({ gen: z.number().int(), resume: z.boolean().optional(), reason: z.string().max(60).optional() }), req.body);
    let r = await row(c.userId);
    if (r.runnerKind !== "device" || r.runnerDeviceId !== c.deviceId || r.runnerGen !== b.gen) return info(r, c.deviceId);
    r = await ctx.orchestrator.runnerTakeover(r, `released (${b.reason ?? "device"})`);
    // A turn or background job was cut off: the cloud picks it up now (resume.py), not at the next message.
    if (b.resume) void ctx.orchestrator.wake(c.userId, "system:runner-release").catch((err) => ctx.log.warn({ err: String(err) }, "runner release wake failed"));
    // A plain leave (quit, disabled, ineligible...) while the person is around: start the cloud now so their next message
    // does not wait for a cold wake. Passive (never evicts anyone or queues); a handoff release goes to another computer.
    else if (b.reason !== "handoff") void prewakeAfterRelease(c.userId).catch((err) => ctx.log.warn({ err: String(err) }, "runner release pre-wake failed"));
    return info(r, c.deviceId);
  });

  async function heartbeatLease(r: InstanceRow, gen: number) {
    const now = ctx.clock.now();
    const key = `${CHANNEL_PREFIX}:runner-offline-since:${r.id}:${gen}`;
    if (r.runnerOnline) { await ctx.redis.del(key).catch(() => undefined); return; }
    let since = now;
    try {
      await ctx.redis.set(key, String(now), "PX", 3_600_000, "NX");
      since = Number(await ctx.redis.get(key)) || now;
    } catch { /* Redis trouble: extend (the warm-up case is the common one) */ }
    if (now - since >= RUNNER_OFFLINE_MAX_MS) return;
    const until = now + RUNNER_HEARTBEAT_LEASE_MS - RUNNER_GRACE_MS;
    if ((r.runnerSeenAt?.getTime() ?? 0) >= until) return;
    await ctx.db.update(instances).set({ runnerSeenAt: new Date(until) })
      .where(and(eq(instances.id, r.id), eq(instances.runnerGen, gen), eq(instances.runnerKind, "device"), eq(instances.runnerOnline, false)));
  }

  async function prewakeAfterRelease(userId: string) {
    const inst = await ctx.orchestrator.get(userId);
    const fg = inst?.lastForegroundAt?.getTime() ?? 0;
    const around = ctx.clock.now() - fg < RELEASE_PREWAKE_ACTIVE_MS || (await attentiveDevices(ctx, userId)) > 0;
    if (around) await ctx.orchestrator.prewake(userId, "system:runner-prewake");
  }

  // ---- container ----
  const containerOnly = (req: FastifyRequest) => {
    const r = instanceAuth(req);
    const tok = (req.headers.authorization ?? "").split(" ").slice(1).join(" ").trim();
    if (!r.tokenHash || sha256(tok) !== r.tokenHash) throw forbidden("Container token only");
    return r;
  };
  app.put("/internal/instance/runner/checkpoint", { ...inst, bodyLimit: MAX_CKPT }, async (req) => {
    // The computer's own sidecar checkpoints with its runner token (the token is per gen, so it fences itself).
    const r0 = instanceAuth(req);
    const tok = (req.headers.authorization ?? "").split(" ").slice(1).join(" ").trim();
    if (r0.runnerKind === "device" && r0.runnerTokenHash && sha256(tok) === r0.runnerTokenHash) return store(r0, r0.runnerGen, "device", req.body as Buffer);
    const r = containerOnly(req);
    if (r.runnerKind !== "cloud") throw superseded();
    // A device checkpoint the container has not imported yet is newer than anything the container holds.
    if (r.runnerCkptPending) throw new HttpError(409, "runner_import_pending", "Import the computer's state first");
    return store(r, r.runnerGen, "cloud", req.body as Buffer);
  });
  app.get("/internal/instance/runner/checkpoint", inst, async (req, reply) => {
    const r = containerOnly(req);
    if (!r.runnerCkptKey || !r.runnerCkptPending) return reply.status(204).send();
    const b = await ctx.blobs.get(r.runnerCkptKey);
    if (!b) return reply.status(204).send();
    reply.header("cache-control", "no-store").header("x-runner-ckpt-gen", String(r.runnerCkptGen ?? 0)).header("x-runner-ckpt-sha256", r.runnerCkptSha ?? "");
    return reply.type(r.runnerCkptKey.endsWith(".json") ? "application/json" : "application/gzip").send(b.body);
  });
  app.get("/internal/instance/runner/layer/:id", inst, async (req, reply) => {
    const r = containerOnly(req);
    const id = (req.params as { id: string }).id;
    if (!LAYER_ID.test(id)) throw notFound("No such layer");
    const b = await ctx.blobs.get(layerKey(r, id));
    if (!b) throw notFound("No such layer");
    return reply.header("cache-control", "no-store").type("application/gzip").send(b.body);
  });

  // Format-2 uploads (container at sleep, the computer's sidecar after changes): the same writers and fences as the
  // tarball route. A layer is content-addressed; the manifest that names it makes it live.
  function writer(req: FastifyRequest): { r: InstanceRow; gen: number; by: "cloud" | "device" } {
    const r0 = instanceAuth(req);
    const tok = (req.headers.authorization ?? "").split(" ").slice(1).join(" ").trim();
    if (r0.runnerKind === "device" && r0.runnerTokenHash && sha256(tok) === r0.runnerTokenHash) return { r: r0, gen: r0.runnerGen, by: "device" };
    const r = containerOnly(req);
    if (r.runnerKind !== "cloud") throw superseded();
    if (r.runnerCkptPending) throw new HttpError(409, "runner_import_pending", "Import the computer's state first");
    return { r, gen: r.runnerGen, by: "cloud" };
  }
  app.register(async (sub) => {
    sub.addContentTypeParser("application/gzip", { parseAs: "buffer", bodyLimit: MAX_LAYER }, (_req, body, done) => done(null, body));
    sub.put("/internal/instance/runner/layer", { ...inst, bodyLimit: MAX_LAYER, config: { rateLimit: { max: 240, timeWindow: "1 minute" } } }, async (req) => {
      const w = writer(req);
      return storeLayer(w.r, req.body as Buffer);
    });
  });
  app.register(async (sub) => {
    sub.removeContentTypeParser("application/json");
    sub.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: MAX_MANIFEST }, (_req, body, done) => done(null, body));
    sub.put("/internal/instance/runner/manifest", { ...inst, bodyLimit: MAX_MANIFEST, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
      const w = writer(req);
      return store(w.r, w.gen, w.by, req.body as Buffer, true);
    });
  });
}
