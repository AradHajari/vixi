// Orchestrator (W3.3): provisioning, wake/sleep, token rotation, tunnel auth, activity snapshots.
import type { ActivitySnapshot, InstanceQueue, InstanceState, SubagentOpts } from "@hermes/protocol";
import { liveSubagents, modelTiersEnv, planModelTiers } from "@hermes/protocol";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, not, or, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../context";
import { activity, alerts, instances, pushTokens, settings, shopifyStores, users } from "../db/schema";
import { DriverNotFound, type StartOptions, type StartResult } from "../drivers/types";
import { DELETED_DOMAIN, purgeMeta } from "./account-deletion";
import { type Env, instanceModelProxyUrl } from "../env";
import { backupsConfigured } from "./backup-credentials";
import { hmac, randomToken, sha256 } from "../lib/crypto";
import { atCapacity, conflict, isCapacity, notFound, upstream } from "../lib/errors";
import { CHANNEL_PREFIX } from "../lib/events";
import { alertOpen, raiseAlert, resolveAlerts, writeAudit } from "./audit";
import { admitDecision, clusterView, GiB, isTestAccount, liveAvailable, type RefuseReason } from "./capacity";
import { SEEN_WRITE_EVERY_MS } from "./device-presence";
import { deliverQueuedTasks } from "./agents";
import { notifyUser } from "./notify";
import { idleDecision } from "./reaper";
import { ensureModelKey } from "./litellm";
import { devExtraTiers, effectivePlan, effectivePlans, modelGrant } from "./plan";
import { getSettings } from "./settings";

import {
  ADMITTED_PLACE_TTL_MS, AUTOMATION_WAKE_ACTOR, AccountGoneError, HIBERNATE_REASONS, LOST_WAKE_AFTER_MS,
  NO_RESUME_AFTER_SET as NO_RESUME_AFTER, PASSIVE_WAKES_SET as PASSIVE_WAKES, RESTORE_MARKER_TTL_MS,
  RESTORE_WATCH_MARGIN_MS, RETRY_WAKE_ACTOR, RUNNER_CLAIM_FALLBACK_MS, RUNNER_CLAIM_HOLD_MS,
  RUNNER_CLAIM_LEASE_MS, RUNNER_GRACE_MS, RUNNER_OFFLINE_MAX_MS, RUNNER_TUNNEL_PREFIX,
  STAGGER_BOOT_WINDOW_MS, TRANSIENT_RETRY_AFTER_MS, TRANSIENT_RETRY_MS, TUNNEL_DOWN_RECHECK_MS,
  busyReasons, filesRoot, filesToken, instanceState, isTransientDriverError, isTransientErrorText,
  placeKey, readyLatency, readySamples, restoreMarker, runnerFilesToken, settled, shortUserId,
  sleepHibernates, withRetry, type Base, type InstanceRow, type QueueEntry, type QueueSnapshot, type StartWake,
} from "./orchestrator-helpers";
export {
  AUTOMATION_WAKE_ACTOR, HIBERNATE_REASONS, LOST_WAKE_AFTER_MS, RESTORE_WATCH_MARGIN_MS, RETRY_WAKE_ACTOR,
  RUNNER_CLAIM_FALLBACK_MS, RUNNER_CLAIM_HOLD_MS, RUNNER_CLAIM_LEASE_MS, RUNNER_GRACE_MS,
  RUNNER_OFFLINE_MAX_MS, RUNNER_TUNNEL_PREFIX, TRANSIENT_RETRY_AFTER_MS, TRANSIENT_RETRY_MS,
  TUNNEL_DOWN_RECHECK_MS, busyReasons, filesRoot, filesToken, instanceState, isTransientDriverError,
  isTransientErrorText, readyLatency, runnerFilesToken, shortUserId, sleepHibernates, type InstanceRow,
};

export class Orchestrator {
  private inflight = new Set<Promise<unknown>>();
  /** How the current wake of an instance started (restore / cold), read once by logReady. */
  private wakeMode = new Map<string, string>();
  constructor(private ctx: Base) {}

  private now() { return new Date(this.ctx.clock.now()); }

  /** Resolves when background provisioning work has settled (tests, graceful shutdown). */
  async idle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

  private track<T>(p: Promise<T>) {
    this.inflight.add(p);
    const done = () => { this.inflight.delete(p); };
    p.then(done, done); // the caller still gets p's rejection; this side never makes an unhandled one
    return p;
  }

  async get(userId: string) {
    const [row] = await this.ctx.db.select().from(instances).where(eq(instances.userId, userId));
    return row;
  }

  /**
   * Removes the swarm service of an instance that has been asleep since before `asleepBefore` (services/dormant.ts). The
   * volume and the row stay; the next wake re-creates the service (wakeNow: start → DriverNotFound → create). Runs under
   * the same lock as wake, and re-reads the row, so a wake can never lose its service. True when removed.
   */
  retireService(userId: string, asleepBefore: Date): Promise<boolean> {
    return this.serialized(async () => {
      const row = await this.get(userId);
      if (!row || row.status !== "asleep" || row.queuedAt || row.statusChangedAt.getTime() >= asleepBefore.getTime()) return false;
      await this.ctx.driver.destroy(row.serviceName);
      return true;
    });
  }

  /**
   * Tell running instances to re-read their org context and/or plan now (a sleeping one reads the right state at boot,
   * so this never wakes anything). Call after the DB change commits; failures are logged, never thrown.
   */
  async refreshInstance(userIds: string | string[], what: Array<"work" | "settings"> = ["work", "settings"]): Promise<void> {
    try {
      const ids = [...new Set(Array.isArray(userIds) ? userIds : [userIds])].filter(Boolean);
      if (!ids.length) return;
      const rows = await this.ctx.db.select({ userId: instances.userId }).from(instances)
        // A computer running the agent counts too (the container row is asleep then; the computer's tunnel gets it).
        .where(and(inArray(instances.userId, ids), or(eq(instances.status, "running"), and(eq(instances.runnerKind, "device"), eq(instances.runnerOnline, true)))));
      for (const r of rows) for (const w of what) await this.ctx.events.instanceRefresh(r.userId, w);
    } catch (err) {
      this.ctx.log.warn({ err: String(err) }, "instance refresh failed");
    }
  }

  async ensure(userId: string): Promise<InstanceRow> {
    const existing = await this.get(userId);
    if (existing) return existing;
    // A deleted account keeps a tombstone users row; a late wake/provision (a request in flight, a scheduler tick) must not
    // give it a new instance row, service and data volume (staging had two such rows minutes after their deletion).
    const [u] = await this.ctx.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    if (u && u.email.endsWith(`@${DELETED_DOMAIN}`)) throw notFound("Account deleted");
    const sid = shortUserId(userId);
    await this.ctx.db.insert(instances).values({
      userId, status: "provisioning", serviceName: `hermes-u-${sid}`, volumeName: `hermes-user-${sid}`, image: this.ctx.env.HERMES_USER_IMAGE,
    }).onConflictDoNothing();
    return (await this.get(userId))!;
  }

  private async set(id: string, patch: Partial<typeof instances.$inferInsert>): Promise<InstanceRow> {
    if (patch.status) patch.statusChangedAt = this.now();
    const [row] = await this.ctx.db.update(instances).set(patch).where(eq(instances.id, id)).returning();
    if (patch.status || "queuedAt" in patch) await this.ctx.events.presence(row!.userId, row!.queuedAt ? await this.stateOf(row!) : instanceState(row));
    if ("tokenHash" in patch) void this.ctx.events.tunnelRecheck(row!.userId);
    return row!;
  }

  /** What clients see: the instance state plus, while in line, the queue position and ETA. */
  async state(userId: string): Promise<InstanceState> {
    const row = await this.get(userId);
    // The person is looking: an instance left in `error` by a transient driver error (docker proxy restarting) starts again.
    if (row && this.retryDue(row)) {
      this.wake(userId, RETRY_WAKE_ACTOR).catch((err) => { if (!isCapacity(err)) this.ctx.log.warn({ err: String(err), userId }, "retry wake failed"); });
      return { ...instanceState(row), status: "waking" };
    }
    return this.stateOf(row);
  }

  /** `error` from a transient driver failure, last tried TRANSIENT_RETRY_AFTER_MS ago or more. */
  retryDue(row: InstanceRow): boolean {
    return row.status === "error" && isTransientErrorText(row.error) && this.ctx.clock.now() - row.statusChangedAt.getTime() >= TRANSIENT_RETRY_AFTER_MS;
  }
  private async stateOf(row: InstanceRow | undefined, snap?: QueueSnapshot): Promise<InstanceState> {
    return { ...instanceState(row), queue: row ? await this.queueInfo(row, snap) : null };
  }

  /** Full context (with the orchestrator itself) for the jobs this class kicks off; set once by app.ts. */
  private full: Ctx | null = null;
  attach(ctx: Ctx) { this.full = ctx; }

  /** The boot env for a computer that runs the agent (services/runner.ts): the container's, minus what only exists on the
   *  worker (files service, backups). */
  async runnerEnv(row: InstanceRow, token: string): Promise<Record<string, string>> {
    const e = await this.env(row, token);
    for (const k of ["HERMES_FILES_URL", "HERMES_FILES_TOKEN", "HERMES_BACKUP", "HERMES_STATE_IMPORT", "HERMES_STATE_IMPORT_GEN", "TELEGRAM_API_ID", "TELEGRAM_API_HASH"]) delete e[k];
    // The per-worker files service (conversions, previews) is not on the computer: reached through control's proxy.
    const api = this.ctx.env.HERMES_API_URL.replace(/\/+$/, "");
    return { ...e, HERMES_EDGE_URL: this.ctx.env.HERMES_EDGE_URL, HERMES_API_URL: this.ctx.env.HERMES_API_URL, HERMES_MODEL_PROXY_URL: instanceModelProxyUrl(this.ctx.env), HERMES_RUNNER_GEN: String(row.runnerGen), HERMES_FILES_URL: `${api}/v1/runner/files`, HERMES_FILES_TOKEN: runnerFilesToken(this.ctx.env, row.id, row.runnerGen) };
  }

  /** Model access for a helper host (another computer running swarm members for the primary, routes/runner.ts
   *  /v1/runner/helper-env): the proxy, the user's key and the plan's models only. No instance token, no files, no state. */
  async helperEnv(row: InstanceRow, deviceId: string): Promise<Record<string, string>> {
    const e = await this.env(row, "");
    const pick = ["HERMES_MODEL_PROXY_URL", "HERMES_MODEL_KEY", "HERMES_DEFAULT_MODEL", "HERMES_ALLOWED_MODELS", "HERMES_MODEL_TIERS"];
    const out: Record<string, string> = Object.fromEntries(pick.filter((k) => e[k] !== undefined).map((k) => [k, e[k]!]));
    out.HERMES_MODEL_PROXY_URL = instanceModelProxyUrl(this.ctx.env); // a computer, not a container
    // LiteLLM spend-log metadata for every call the host makes (the instance adds per-member tags on top).
    out.HERMES_SPEND_TAGS = JSON.stringify({ kind: "helper_host", device: deviceId, instance: row.id });
    out.HERMES_HELPER_PRIMARY_GEN = String(row.runnerGen);
    return out;
  }

  private async env(row: InstanceRow, token: string): Promise<Record<string, string>> {
    // The key first (generated with the grant of that moment, under the key lock), then the grant the boot env names.
    const key = await ensureModelKey(this.ctx, row.userId);
    const grant = await modelGrant(this.ctx.db, row.userId, this.ctx.clock.now());
    const models = grant.models;
    const e = this.ctx.env;
    // An instance with no model key boots, looks healthy and then answers every message with "LiteLLM Virtual Key
    // expected, received no-key-required" (it substitutes a placeholder for an empty key). Refuse to start it
    // instead, and say so: the wake fails with a clear reason and an alert names the account.
    if (!key && instanceModelProxyUrl(e)) {
      await raiseAlert(this.ctx.db, { kind: "model_key_missing", severity: "critical", userId: row.userId,
        message: `no model proxy key for ${row.serviceName}: the instance would boot but could not reach the model; wake refused` }).catch(() => undefined);
      throw upstream("model key unavailable");
    }
    // The Shopify Dev MCP server (node, ~2 s of every wake) is only started for users with a connected store.
    const [store] = await this.ctx.db.select({ id: shopifyStores.id }).from(shopifyStores)
      .where(and(eq(shopifyStores.userId, row.userId), ne(shopifyStores.state, "disconnected"))).limit(1);
    const settings = await getSettings(this.ctx.db, row.userId);
    return {
      ...this.backupEnv(row),
      ...(store ? { HERMES_SHOPIFY_STORE: "1" } : {}),
      // Resume a turn a restart cut off (sidecar resume.py), unless the person or their org forced the last sleep. "0" only
      // covers turns that sleep cut off (recorded before this container started); a restart later in this wake still resumes.
      HERMES_RESUME_INTERRUPTED: NO_RESUME_AFTER.has(row.lastSleepReason ?? "") ? "0" : "1",
      // Checkpoints as layered chunks (routes/runner.ts format 2): a turn re-sends only what changed.
      ...(this.ctx.env.RUNNER_CKPT_FORMAT === "2" ? { HERMES_CKPT_FORMAT: "2" } : {}),
      // The computer ran the agent since this volume last booted: import its newest state before the gateway starts
      // (rootfs runner_import.py, docs/perf/on-device-offload.md §3).
      ...(row.runnerCkptPending && row.runnerCkptKey ? { HERMES_STATE_IMPORT: "1", HERMES_STATE_IMPORT_GEN: String(row.runnerCkptGen ?? 0) } : {}),
      // The plan's default model at boot (config_init.py); later plan changes apply live via /internal/instance/settings.
      HERMES_DEFAULT_MODEL: models.default,
      HERMES_ALLOWED_MODELS: models.allowed.join(","),
      // The plan's named model options (per-chat picker, helpers' `tier`), tier=model pairs; config_init writes them.
      HERMES_MODEL_TIERS: modelTiersEnv({ ...planModelTiers(models), ...devExtraTiers() }),
      // Applied by config_init in the boot interpreter, so the agent's first settings sync starts no extra Python
      // (~0.9 s each under gVisor, during gateway boot); later changes apply live via /internal/instance/settings.
      HERMES_APPROVAL_MODE: settings.reviewMode,
      HERMES_COMPACTION_LIMIT: String(settings.compactionLimit),
      HERMES_INSTANCE_TOKEN: token,
      HERMES_INSTANCE_ID: row.id,
      HERMES_EDGE_URL: e.INSTANCE_EDGE_URL ?? e.HERMES_EDGE_URL,
      HERMES_API_URL: e.INSTANCE_API_URL ?? e.HERMES_API_URL,
      // The agent's browser must not operate Vixi itself (hermes_plugin/own_origin.py reads the hosts from this env). With
      // internal addresses above, the public one has to be named too. The hosted service names its own hosts there, and its
      // HERMES_WEB_URL is the marketing site, which stays reachable.
      ...(e.SELF_HOSTED || e.INSTANCE_API_URL || e.INSTANCE_EDGE_URL ? { HERMES_APP_URL: e.HERMES_WEB_URL } : {}),
      HERMES_MODEL_PROXY_URL: e.INSTANCE_MODEL_PROXY_URL ?? instanceModelProxyUrl(e),
      HERMES_MODEL_KEY: key ?? "",
      HERMES_FILES_URL: e.HERMES_FILES_URL,
      HERMES_FILES_TOKEN: filesToken(e, row.id),
      // Telegram account linking (Telethon). cont-init moves both into the agent-only secrets dir.
      ...(e.TELEGRAM_API_ID && e.TELEGRAM_API_HASH ? { TELEGRAM_API_ID: e.TELEGRAM_API_ID, TELEGRAM_API_HASH: e.TELEGRAM_API_HASH } : {}),
      // Local runc instances only (env.ts INSTANCE_NPROC_LIMIT); never set under gVisor, where the image's 1024 must hold.
      ...(e.INSTANCE_NPROC_LIMIT !== undefined ? { HERMES_NPROC_LIMIT: String(e.INSTANCE_NPROC_LIMIT) } : {}),
    };
  }

  private backupAlerted = false;
  /** Backups on for this instance (see backup-credentials.ts): only a flag. The credentials are fetched per run, scoped to
   *  the instance's own prefix and short-lived; nothing bucket-wide or long-lived enters the container. */
  private backupEnv(_row: InstanceRow): Record<string, string> {
    const e = this.ctx.env;
    if (!backupsConfigured(e)) {
      if (!this.backupAlerted) {
        this.backupAlerted = true;
        this.ctx.log.warn("BACKUP_* is not configured: user instances start without volume backups");
        // One standing alert, not one more per control restart.
        void alertOpen(this.ctx.db, "backups.not_configured").then((open) => open ? undefined : raiseAlert(this.ctx.db, { kind: "backups.not_configured", severity: "critical", message: "Per-user volume backups are off: set BACKUP_S3_ENDPOINT, BACKUP_ACCESS_KEY_ID, BACKUP_SECRET_ACCESS_KEY, BACKUP_PASSWORD_SECRET and BACKUP_R2_API_TOKEN on control." })).catch(() => undefined);
      }
      return {};
    }
    if (!this.backupAlerted) {
      // Configured now: an alert from a run without the settings is stale.
      this.backupAlerted = true;
      void resolveAlerts(this.ctx.db, ["backups.not_configured"]).catch(() => undefined);
    }
    return { HERMES_BACKUP: "1" };
  }

  /** Fire-and-forget provisioning used by sign-up so the HTTP response is not blocked on Docker. */
  provisionInBackground(userId: string) {
    return this.track(this.provision(userId).catch((err) => this.ctx.log.error({ err: String(err), userId }, "provision failed")));
  }

  private capLock: Promise<unknown> = Promise.resolve();
  /**
   * Runs `fn` after every earlier capacity-guarded decision, so concurrent signups and wakes can't all pass the check at
   * once. A wake holds it only for admission and marking the row `waking` (wakeNow); its env build and driver call run
   * after it (startWoken), so N wakes don't queue behind each other's LiteLLM and Docker round trips. A marked row counts
   * as awake, and as unplaced reserved memory until swarm places its task (capacity.ts clusterView), from the moment it
   * is marked.
   */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.capLock.then(fn, fn);
    this.capLock = run.catch(() => undefined);
    return run;
  }

  private chains = new Map<string, Promise<unknown>>();
  /**
   * One instance's driver-facing steps in order: a wake's start (startWoken) and a sleep's stop (beginSleep). A sleep is
   * never overtaken by the start of a wake marked before it, and a start never lands on a row slept or re-woken meanwhile
   * (it re-reads the row first). Nothing inside takes capLock; capLock may be held around it (makeRoom's sleeps).
   */
  private perInstance<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(userId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.chains.set(userId, tail);
    void tail.then(() => { if (this.chains.get(userId) === tail) this.chains.delete(userId); });
    return run;
  }

  /** Starts marked under capLock and not finished yet, per user (this process). */
  private starting = new Map<string, number>();
  private startBegan(userId: string) { this.starting.set(userId, (this.starting.get(userId) ?? 0) + 1); }
  private startEnded(userId: string) {
    const n = (this.starting.get(userId) ?? 1) - 1;
    if (n > 0) this.starting.set(userId, n); else this.starting.delete(userId);
  }

  /** With hibernation on: how long a restored wake may stay `waking` before lostWake takes it as stalled. */
  private restoreStallMs() {
    return this.ctx.env.HIBERNATE_ENABLED ? this.ctx.env.HIBERNATE_RESTORE_DEADLINE_MS + RESTORE_WATCH_MARGIN_MS : Infinity;
  }

  /**
   * A `waking` row nothing will bring up, with no start in flight here: `start_lost` = marked LOST_WAKE_AFTER_MS ago and
   * the service still at 0 (control restarted between marking it and the driver call); `restore_stalled` = a restore
   * that came up but never connected, whose watchdog timer went away with the control process that set it.
   */
  private async lostWake(row: InstanceRow): Promise<"" | "start_lost" | "restore_stalled"> {
    if (row.status !== "waking" || this.starting.has(row.userId)) return "";
    const age = this.ctx.clock.now() - row.statusChangedAt.getTime();
    if (age < Math.min(LOST_WAKE_AFTER_MS, this.restoreStallMs())) return "";
    const st = await this.ctx.driver.status(row.serviceName).catch(() => null);
    if (!st) return "";
    if ((st.state === "stopped" || st.state === "missing") && age >= LOST_WAKE_AFTER_MS) return "start_lost";
    if (st.state === "running" && age >= this.restoreStallMs() && !this.restoreWatches.has(row.id)) {
      const watched = await this.ctx.redis.get(restoreMarker(row.id)).catch(() => null);
      if (watched && watched === row.tokenHash) return "restore_stalled";
    }
    return "";
  }

  /**
   * Wakes whose start was lost (control restarted after marking the row `waking`, before the driver call) are started
   * again with their own actor, instead of erroring after WAKING_TIMEOUT_MS and missing a timed wake. Scheduler tick.
   */
  async recoverLostWakes(): Promise<string[]> {
    const before = new Date(this.ctx.clock.now() - Math.min(LOST_WAKE_AFTER_MS, this.restoreStallMs()));
    const rows = await this.ctx.db.select().from(instances).where(and(eq(instances.status, "waking"), lt(instances.statusChangedAt, before)));
    const out: string[] = [];
    for (const r of rows) {
      if (!(await this.lostWake(r))) continue;
      // Its own actor (a scheduler wake keeps its short idle grace), and passive: nobody is asking right now.
      try { await this.wake(r.userId, r.wokeBy ?? RETRY_WAKE_ACTOR, { passive: true }); out.push(r.userId); } catch (err) {
        if (!isCapacity(err)) this.ctx.log.warn({ err: String(err), userId: r.userId }, "lost wake restart failed");
      }
    }
    return out;
  }

  // ---- admission (services/capacity.ts) ----

  private async ownAwake(exceptId?: string) {
    return (await this.ctx.db.select({ id: instances.id, status: instances.status, at: instances.statusChangedAt }).from(instances)
      .where(inArray(instances.status, ["running", "waking", "provisioning", "draining"]))).filter((r) => r.id !== exceptId);
  }

  /** May `row` start now? Paid plans are looked up only when the free rule refuses (as before). */
  private async admission(row: InstanceRow, skipLine = false): Promise<({ ok: true } | { ok: false; reason: RefuseReason }) & { summary: string }> {
    const e = this.ctx.env;
    const rows = await this.ownAwake(row.id);
    const view = await clusterView(this.ctx, rows, e.INSTANCE_MEMORY_RESERVE_BYTES);
    const available = e.ADMIT_MIN_AVAILABLE_BYTES > 0 ? await liveAvailable(e.LIVE_MEMINFO_PATH) : null;
    const summary = (view
      ? `own ${GiB(view.ownReservedBytes)}, other environments ${GiB(view.reservedBytes - view.ownReservedBytes)}, worker ${GiB(view.totalBytes)}, ${rows.length} awake here`
      : `${rows.length} awake here, worker memory unknown`) + (available != null ? `, ${GiB(available)} available` : "");
    const input = { view, ownAwake: rows.length, need: e.INSTANCE_MEMORY_RESERVE_BYTES, env: e, available, minAvailable: e.ADMIT_MIN_AVAILABLE_BYTES };
    let r = admitDecision({ ...input, priority: false });
    if (!r.ok && (await effectivePlan(this.ctx.db, row.userId, this.ctx.clock.now())) !== "free") r = admitDecision({ ...input, priority: true });
    // First come, first served: someone already in line goes before a new arrival (the head of the line is let in).
    // Memory is free here, so this is not a capacity refusal: no eviction, no alert, the head is admitted right away.
    if (r.ok && !skipLine) {
      const order = await this.queueOrder();
      const mine = order.findIndex((q) => q.id === row.id);
      if (order.length && mine !== 0) return { ok: false, reason: "queue", summary: `${summary}, ${order.length} in line` };
    }
    return { ...r, summary };
  }

  /**
   * Not admitted: put `row` in line (from second 0, even if no client ever polls). When the worker is really full, try to
   * make room by sleeping an idle instance and alert at most once per CAPACITY_ALERT_EVERY_MS; when only the line is ahead
   * (`queue`), let its head in instead. A wake throws 429 (the public route answers 202 with the queue); a deferred signup
   * returns the asleep row, so sign-up never fails.
   *
   * An instance that was never created (status provisioning, or no token and never started) always becomes
   * `asleep` + "deferred: capacity", whichever path refused it: a phantom `provisioning` row would be skipped by
   * admitQueued, count as awake against everyone else and be flipped to error by the reaper after WAKING_TIMEOUT_MS.
   * This is how a teammate's lazily provisioned instance starts the first time (deliverTask -> wake -> provisionNow).
   */
  private async refuse(row: InstanceRow, why: RefuseReason, summary: string, mode: "wake" | "provision", asked: boolean): Promise<InstanceRow> {
    const now = this.now();
    const neverCreated = row.status === "provisioning" || (!row.tokenHash && !row.wokeAt);
    // Only a wake someone asked for refreshes the place (a passive retry joining the line still starts it).
    const seen = asked || !row.queuedAt ? { queueSeenAt: now } : {};
    row = await this.set(row.id, { queuedAt: row.queuedAt ?? now, ...seen, ...(neverCreated ? { status: "asleep", error: "deferred: capacity" } : {}) });
    const e = this.ctx.env;
    if (why === "queue") {
      // Memory is free; the people ahead go first. Let the head in once this capacity-guarded call is done.
      void this.track(Promise.resolve().then(() => this.admitQueued())).catch((err) => this.ctx.log.error({ err: String(err) }, "admit queued failed"));
      if (mode === "provision") return row;
      const queue = await this.queueInfo(row);
      throw atCapacity(Math.min(300, Math.max(5, queue?.etaSec ?? 15)), { queue });
    }
    await this.makeRoom(why).catch((err) => this.ctx.log.error({ err: String(err) }, "make room failed"));
    const snap = await this.queueSnapshot();
    const queue = await this.queueInfo(row, snap);
    const first = await this.ctx.redis.set(`${CHANNEL_PREFIX}:capacity:alert`, "1", "PX", e.CAPACITY_ALERT_EVERY_MS, "NX").catch(() => "OK");
    if (first === "OK") {
      const inLine = snap.order.length;
      const message = `capacity reached (${why}: ${summary}); ${inLine} in line, ${mode === "provision" ? "provisioning deferred" : "wake queued"}`;
      // One standing alert while people wait (admitQueued resolves it once the line is empty): refresh the open one
      // instead of adding another every CAPACITY_ALERT_EVERY_MS (a line that never emptied piled up thousands).
      const [open] = await this.ctx.db.select({ id: alerts.id, meta: alerts.meta }).from(alerts)
        .where(and(eq(alerts.kind, "capacity"), isNull(alerts.resolvedAt))).orderBy(desc(alerts.createdAt)).limit(1).catch(() => []);
      if (open) {
        const seen = ((open.meta as { seen?: number } | null)?.seen ?? 1) + 1;
        await this.ctx.db.update(alerts).set({ message, meta: { why, inLine, seen, lastSeenAt: now.toISOString() } }).where(eq(alerts.id, open.id)).catch(() => undefined);
      } else {
        await raiseAlert(this.ctx.db, { kind: "capacity", userId: row.userId, meta: { why, inLine }, message }).catch(() => undefined);
      }
    }
    if (mode === "provision") return row;
    throw atCapacity(Math.min(300, Math.max(5, queue?.etaSec ?? 30)), { queue });
  }

  /**
   * Whether a queue entry is still someone waiting: asked about within CAPACITY_QUEUE_FORGET_MS, or, for a person who can
   * be notified (any push token: "Notify me" on the web, the phone app), within CAPACITY_QUEUE_NOTIFY_FORGET_MS, so the
   * queued screen's "you can close this page" is true.
   */
  private liveInLine(): SQL {
    const now = this.ctx.clock.now();
    const forget = new Date(now - this.ctx.env.CAPACITY_QUEUE_FORGET_MS);
    const keep = new Date(now - Math.max(this.ctx.env.CAPACITY_QUEUE_NOTIFY_FORGET_MS, this.ctx.env.CAPACITY_QUEUE_FORGET_MS));
    const canNotify = sql`exists (select 1 from ${pushTokens} where ${pushTokens.userId} = ${instances.userId})`;
    return and(isNotNull(instances.queueSeenAt), or(gte(instances.queueSeenAt, forget), and(gte(instances.queueSeenAt, keep), canNotify)))!;
  }

  /**
   * Active queue entries in admission order: paid people (and free ones in line over CAPACITY_QUEUE_AGING_MS), then the
   * other free people, then test accounts; by time in line within each.
   */
  private async queueOrder(): Promise<QueueEntry[]> {
    const now = this.ctx.clock.now();
    const live = await this.ctx.db.select({ id: instances.id, userId: instances.userId, queuedAt: instances.queuedAt, email: users.email })
      .from(instances).leftJoin(users, eq(users.id, instances.userId)).where(and(isNotNull(instances.queuedAt), this.liveInLine()));
    const plans = await effectivePlans(this.ctx.db, live.map((r) => r.userId), now);
    const out = live.map((r) => {
      const paid = (plans.get(r.userId) ?? "free") !== "free";
      const rank = isTestAccount(this.ctx.env, r.email) ? 0 : paid || now - r.queuedAt!.getTime() >= this.ctx.env.CAPACITY_QUEUE_AGING_MS ? 2 : 1;
      return { id: r.id, userId: r.userId, queuedAt: r.queuedAt!, paid, rank };
    });
    out.sort((a, b) => b.rank - a.rank || a.queuedAt.getTime() - b.queuedAt.getTime() || a.id.localeCompare(b.id));
    return out.map(({ rank: _r, ...q }) => q);
  }

  /** The line and the eviction times, computed once and shared by every queued person's state in one pass. */
  private async queueSnapshot(): Promise<QueueSnapshot> {
    const [order, cands] = await Promise.all([this.queueOrder(), this.candidates()]);
    return { order, evictable: cands.map((c) => c.evictInMs).sort((a, b) => a - b) };
  }

  /** Position (1 = next) and an honest ETA: null when nothing will become idle on its own (never a made-up number). */
  async queueInfo(row: InstanceRow, snap?: QueueSnapshot): Promise<InstanceQueue | null> {
    if (!row.queuedAt) return null;
    const { order, evictable } = snap ?? (await this.queueSnapshot());
    const i = order.findIndex((q) => q.id === row.id);
    const position = i >= 0 ? i + 1 : order.length + 1;
    const nth = evictable[position - 1];
    const etaSec = nth === undefined ? null : Math.ceil(nth / 1000) + 30 + 15; // + drain + start
    return { position, etaSec, since: row.queuedAt.toISOString() };
  }

  /**
   * This environment's running instances that could be put to sleep for someone waiting: idle at CAPACITY_EVICT_IDLE_MS
   * except for recent activity (busy runs, voice, browser, pins, keep-awake and due crons rule a row out entirely).
   * `evictInMs` is 0 when it may be slept now.
   */
  private async candidates() {
    const e = this.ctx.env;
    const now = this.ctx.clock.now();
    const rows = await this.ctx.db.select({ i: instances, s: settings.data, email: users.email }).from(instances)
      .leftJoin(settings, eq(settings.userId, instances.userId)).leftJoin(users, eq(users.id, instances.userId))
      .where(eq(instances.status, "running"));
    const evaluated = await Promise.all(rows.map(async ({ i, s, email }) => {
      const keep = (s as { keepAwakeUntil?: string | null } | null)?.keepAwakeUntil ?? null;
      const d = await idleDecision(this.ctx, i, keep, now, e.CAPACITY_EVICT_IDLE_MS, "make_room"); // makeRoom's sleep reason
      if (d.reasons.some((r) => r !== "recent_user_activity")) return null;
      const snap = i.lastSnapshot as ActivitySnapshot | null;
      const lastAt = Math.max(snap?.lastUserActivityAt ? Date.parse(snap.lastUserActivityAt) : 0, i.lastForegroundAt?.getTime() ?? 0, i.wokeAt?.getTime() ?? 0);
      return { row: i, evictInMs: d.sleep ? 0 : Math.max(0, lastAt + e.CAPACITY_EVICT_IDLE_MS - now), test: isTestAccount(e, email), lastAt };
    }));
    return evaluated.filter((x): x is NonNullable<typeof x> => x !== null);
  }

  /**
   * Makes room for the people in line by sleeping idle instances of THIS environment (control can't see or drive another
   * environment's). Called from refuse(), i.e. already under capLock. At most one victim per waiting person, minus drains
   * already under way (they free memory within DRAIN_TIMEOUT_MS). Order: test accounts, then free, then paid; least recently
   * active first. A row that is not idle is never evicted: when nothing qualifies, people simply wait.
   */
  private async makeRoom(why: Exclude<RefuseReason, "queue">) {
    const own = await this.ownAwake();
    if (why === "worker_full" && !own.length) return;
    const now = this.ctx.clock.now();
    const pending = own.filter((r) => r.status === "draining" && r.at && now - r.at.getTime() < 90_000).length;
    const want = (await this.queueOrder()).length - pending;
    if (want <= 0) return;
    const ready = (await this.candidates()).filter((c) => c.evictInMs === 0);
    if (!ready.length) return;
    const nonTestIds = ready.filter((c) => !c.test).map((c) => c.row.userId);
    const plans = await effectivePlans(this.ctx.db, nonTestIds, now);
    const ranked = ready.map((c) => ({ ...c, paid: !c.test && (plans.get(c.row.userId) ?? "free") !== "free" }));
    ranked.sort((a, b) => Number(b.test) - Number(a.test) || Number(a.paid) - Number(b.paid) || a.lastAt - b.lastAt);
    for (const v of ranked.slice(0, want)) {
      this.ctx.log.info({ userId: v.row.userId, why, test: v.test }, "capacity: sleeping an idle instance to admit someone waiting");
      await this.sleep(v.row.userId, { force: true, actor: "system:make-room", reason: "make_room" });
    }
  }

  /**
   * Lets people in line in, head first, until one is refused. Runs every SCHEDULER_INTERVAL_MS (job lock), after every
   * drain that freed memory and after each reaper pass. Entries nobody is still waiting on (liveInLine) are dropped first,
   * so a person who left is never woken (or provisioned) for nobody. Its own retries are passive and keep no one in line.
   */
  async admitQueued(): Promise<string[]> {
    // A computer runs a device-held row's agent: it has nothing to wait for (waking it would take the runner back).
    await this.ctx.db.update(instances).set({ queuedAt: null, queueSeenAt: null })
      .where(and(isNotNull(instances.queuedAt), or(isNull(instances.queueSeenAt), not(this.liveInLine()), eq(instances.runnerKind, "device"))));
    const admitted: string[] = [];
    const order = await this.queueOrder();
    if (!order.length) {
      // Nobody in line: capacity alerts raised while people waited are over.
      await resolveAlerts(this.ctx.db, ["capacity"]).catch(() => undefined);
      return admitted; // skip the candidates() scan
    }
    const starts: Promise<unknown>[] = [];
    for (const q of order) {
      const r = await this.serialized(async (): Promise<"skip" | "full" | StartWake> => {
        const row = await this.get(q.userId);
        if (!row?.queuedAt) return "skip"; // deleted, or let in meanwhile
        // Stagger boots: the line waits while MAX_CONCURRENT_WAKING instances are still starting (the next pass lets the
        // next ones in). A start older than STAGGER_BOOT_WINDOW_MS no longer counts: a stuck one must not hold the line.
        const since = this.ctx.clock.now() - STAGGER_BOOT_WINDOW_MS;
        const booting = (await this.ownAwake()).filter((a) => (a.status === "waking" || a.status === "provisioning") && (a.at?.getTime() ?? 0) >= since).length;
        if (booting >= this.ctx.env.MAX_CONCURRENT_WAKING) return "full";
        if (row.runnerKind === "device") { await this.set(row.id, { queuedAt: null, queueSeenAt: null }); return "skip"; }
        if (row.status !== "asleep") { await this.set(row.id, { queuedAt: null, queueSeenAt: null }); return "skip"; }
        try { return await this.wakeNow(q.userId, "system:queue"); } catch (err) {
          if (isCapacity(err)) return "full";
          this.ctx.log.error({ err: String(err), userId: q.userId }, "queued wake failed");
          return "skip";
        }
      });
      if (r === "full") break;
      if (r === "skip") continue;
      admitted.push(q.userId);
      // Admitted and marked: its start runs outside the lock while the next one in line is considered.
      starts.push(this.track(r()).catch((err) => this.ctx.log.error({ err: String(err), userId: q.userId }, "queued wake failed")));
    }
    await Promise.all(starts);
    // Everyone still waiting moved up: push their new position (one snapshot for the whole pass).
    const snap = await this.queueSnapshot();
    for (const q of snap.order) {
      const row = await this.get(q.userId);
      if (row?.queuedAt) await this.ctx.events.presence(q.userId, await this.stateOf(row, snap)).catch(() => undefined);
    }
    return admitted;
  }

  /** Clears the queue fields on admission; a wait of a minute or more earns a "Your Vixi is ready" notice once it connects. */
  private async admitted(row: InstanceRow) {
    if (!row.queuedAt) {
      // Not from the line: a place kept by an earlier admission is no longer this wake's.
      await this.ctx.redis.del(placeKey(row.userId)).catch(() => undefined);
      return {};
    }
    if (this.ctx.clock.now() - row.queuedAt.getTime() >= 60_000) {
      await this.ctx.redis.set(`${CHANNEL_PREFIX}:ready-notify:${row.userId}`, row.queuedAt.toISOString(), "PX", 30 * 60_000).catch(() => undefined);
    }
    // If this start is lost (control restarted before the driver call) and the restart is refused, restorePlace puts the
    // person back where they stood, not at the back of the line they had already reached the front of.
    await this.ctx.redis.set(placeKey(row.userId), JSON.stringify({ q: row.queuedAt.toISOString(), s: row.queueSeenAt?.toISOString() ?? null }), "PX", ADMITTED_PLACE_TTL_MS).catch(() => undefined);
    return { queuedAt: null, queueSeenAt: null };
  }

  /** A lost wake refused on its restart: back to the place in line it was admitted from (admitted()), if any. */
  private async restorePlace(row: InstanceRow): Promise<InstanceRow> {
    if (row.queuedAt) return row;
    const raw = await this.ctx.redis.get(placeKey(row.userId)).catch(() => null);
    if (!raw) return row;
    try {
      const p = JSON.parse(raw) as { q?: string; s?: string | null };
      if (!p.q || Number.isNaN(Date.parse(p.q))) return row;
      return await this.set(row.id, { queuedAt: new Date(p.q), queueSeenAt: p.s ? new Date(p.s) : this.now() });
    } catch { return row; }
  }

  /** Admits and marks the row under capLock, then creates the instance after releasing it (like a wake's start). */
  provision(userId: string): Promise<InstanceRow> {
    return this.serialized(() => this.provisionNow(userId, "provision", true)).then((p) => (p.finish ? p.finish() : p.row));
  }

  /**
   * The part of a provision under capLock: admit and mark the row `provisioning` with a fresh token (a marked row counts
   * as awake and as unplaced reserved memory from now on). Returns the row, plus `finish` (env, driver create) when
   * admitted, which the caller runs after releasing the lock: a create (with the container driver: image pull, holder,
   * sandbox start) must never hold every other wake and signup in line.
   */
  private async provisionNow(userId: string, mode: "wake" | "provision", asked: boolean): Promise<{ row: InstanceRow; finish?: () => Promise<InstanceRow> }> {
    let row = await this.ensure(userId);
    const adm = await this.admission(row);
    // Account still created; the instance is in line and starts as soon as there is room.
    if (!adm.ok) return { row: await this.refuse(row, adm.reason, adm.summary, mode, asked) };
    const token = randomToken(32);
    row = await this.set(row.id, { status: "provisioning", tokenHash: sha256(token), image: this.ctx.env.HERMES_USER_IMAGE, error: null, wokeAt: null, ...(await this.admitted(row)) });
    this.startBegan(userId); // before the lock is released: a racing wake sees a create in flight and does not re-provision
    const marked = row;
    return { row, finish: () => this.provisionStart(marked, token) };
  }

  /** A provision outside capLock, in the instance's driver order: build the env, then create the service. */
  private provisionStart(marked: InstanceRow, token: string): Promise<InstanceRow> {
    const userId = marked.userId;
    const mine = sha256(token);
    return this.perInstance(userId, async () => {
      try {
        const row = await this.get(userId);
        if (!row) throw new AccountGoneError();
        if (row.status !== "provisioning" || row.tokenHash !== mine) return row;
        const env = await this.env(row, token);
        if (!(await this.goAhead(row.id, mine, "provisioning"))) return (await this.get(userId)) ?? row;
        const spec = { userId, instanceId: row.id, serviceName: row.serviceName, volumeName: row.volumeName, image: this.ctx.env.HERMES_USER_IMAGE, env };
        await withRetry(() => this.ctx.driver.create(spec));
        await this.removeIfRowGone(row);
        await writeAudit(this.ctx.db, { userId, actor: "system", action: "instance.provision", target: row.id });
        return row;
      } catch (err) {
        const cur = await this.get(userId);
        if (cur && cur.tokenHash === mine) await this.fail(cur, "provision", err);
        throw err instanceof AccountGoneError ? notFound("Account deleted") : err;
      } finally {
        this.startEnded(userId);
      }
    });
  }

  /** A provision reached through a wake: its create runs after capLock, like a wake's start. */
  private provisionWake(p: { row: InstanceRow; finish?: () => Promise<InstanceRow> }): StartWake {
    const finish = p.finish;
    return finish ? async () => instanceState(await finish()) : settled(instanceState(p.row));
  }

  /**
   * The account can be deleted while a wake/provision is mid-flight: deletion removes the service (not there yet), the cascade
   * removes the row, then the driver call lands and leaves a running service no row points at, holding worker memory and
   * rewriting a volume that was just purged. Look again after the driver call and undo it.
   */
  private async removeIfRowGone(row: InstanceRow) {
    if (await this.get(row.userId)) return;
    this.ctx.log.warn({ userId: row.userId, service: row.serviceName }, "instance row vanished during start: removing the service");
    await this.ctx.driver.destroy(row.serviceName).catch((err) => this.ctx.log.error({ err: String(err), service: row.serviceName }, "remove service of deleted account failed"));
    if (this.ctx.driver.removeVolume) await raiseAlert(this.ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId: row.userId, message: "Account deleted during a start: remove this user's instance data volume.", meta: purgeMeta(this.ctx, { volume: row.volumeName, node: row.node, instanceId: row.id }) });
    throw new AccountGoneError();
  }

  private async fail(row: InstanceRow, op: string, err: unknown) {
    if (err instanceof AccountGoneError) return;
    const message = err instanceof Error ? err.message : String(err);
    await this.set(row.id, { status: "error", error: `${op}: ${message}`.slice(0, 500) });
    await raiseAlert(this.ctx.db, { kind: `instance_${op}_failed`, message: `${op} failed for ${row.serviceName}: ${message}`.slice(0, 500), userId: row.userId });
  }

  /**
   * Idempotent wake (B4 wake procedure step 1). Rotates the instance token on every wake. At capacity it throws 429
   * `instance_unavailable` with `details.queue` (the person is in line; POST /v1/instance/wake turns that into a 202).
   */
  wake(userId: string, actor = "user", opts: { passive?: boolean } = {}): Promise<InstanceState> {
    const askedAt = Date.now();
    return this.track(this.serialized(() => this.wakeNow(userId, actor, askedAt, opts.passive)).then((start) => start()));
  }

  /**
   * A speculative wake (e.g. a computer just left while the person is around): starts an asleep cloud instance only when
   * it is admitted right now. Never joins the line, makes room or alerts; returns null when it did nothing.
   */
  prewake(userId: string, actor: string): Promise<InstanceState | null> {
    return this.track(this.serialized(async (): Promise<StartWake | null> => {
      const row = await this.get(userId);
      if (!row || row.runnerKind === "device" || row.status !== "asleep" || row.error === "deferred: capacity" || row.queuedAt) return null;
      if (!(await this.admission(row)).ok) return null;
      return this.wakeNow(userId, actor);
    }).then((start) => (start ? start() : null)));
  }

  /**
   * The part of a wake under capLock: decide, admit, and mark the row `waking` with a fresh token. Returns the rest
   * (startWoken), which the caller runs after releasing the lock.
   */
  private async wakeNow(userId: string, actor: string, askedAt = Date.now(), passive = false): Promise<StartWake> {
    const t0 = Date.now();
    const asked = !passive && !PASSIVE_WAKES.has(actor);
    let row = await this.ensure(userId);
    let tookOver = false;
    if (row.runnerKind === "device") {
      // A computer runs the agent: nothing to start while it is connected, or while it holds the lease (a fresh claim
      // still starting up, a heartbeat while the tunnel is down, the short grace after a drop). No wake takes the runner
      // back inside the lease, whoever asks (queue, prewarm, a UI wake, the reaper). After that the cloud takes over.
      if (row.runnerOnline) return settled(instanceState(row));
      const leaseLeftMs = (row.runnerSeenAt?.getTime() ?? 0) + RUNNER_GRACE_MS - this.ctx.clock.now();
      if (leaseLeftMs > 0) return settled({ ...instanceState(row), status: "waking" });
      row = await this.runnerTakeover(row, `lost (${actor})`);
      tookOver = true;
    }
    // Marked `waking` but its start never happened (control restarted in between), or a restore that never reconnected
    // and whose watchdog was lost with the process that set it: wake it again like an asleep row.
    const lost = await this.lostWake(row);
    if (lost) {
      this.ctx.log.warn({ userId, instanceId: row.id, wokeBy: row.wokeBy, why: lost }, "lost wake: starting it again");
      row = await this.set(row.id, { status: "asleep", tokenHash: null });
      // The stalled restore still runs (with a revoked token). Removed before anything else this instance does: an
      // admitted restart then creates it cold, and one refused or yielded to a computer leaves no container running
      // behind an asleep row (nothing else would stop it, and it holds memory exactly when memory is short).
      if (lost === "restore_stalled") this.removeStalled(row);
    }
    // The cloud was just put to sleep for a computer's claim, which is about to take the instance: a wake from another
    // app is remembered (the fallbacks serve it if no claim lands) but does not start the container under the claim.
    if (row.status === "asleep" && row.runnerKind === "cloud" && row.lastSleepReason === "runner_device" && row.drainStartedAt
      && !actor.startsWith("system:") && this.ctx.clock.now() - row.drainStartedAt.getTime() < RUNNER_CLAIM_HOLD_MS) {
      row = await this.set(row.id, { wakeRequestedAt: this.now() });
      this.wakeIfUnclaimed(userId, row.drainStartedAt ?? new Date(0)); // no claim in RUNNER_CLAIM_FALLBACK_MS: the cloud serves this wake
      return settled({ ...instanceState(row), status: "waking" });
    }
    if (row.status === "running" || row.status === "waking" || row.status === "provisioning") {
      // A provisioning row that was never created on the driver (e.g. crash before create) is re-provisioned. So is one
      // whose create was lost (control restarted between marking it and the driver call), unless that create is still
      // running here (it runs outside capLock: until it lands the service is `missing`).
      const reprovision = row.status === "provisioning" && (!row.tokenHash
        || (!this.starting.has(userId) && (await this.ctx.driver.status(row.serviceName).catch(() => null))?.state === "missing"));
      if (reprovision) return this.provisionWake(await this.provisionNow(userId, "wake", asked));
      // Its create is still running (after capLock): this wake returns once it has landed, as when the create held the
      // lock, so a caller that wakes and then talks to the instance finds it created. Only this person waits.
      if (row.status === "provisioning" && this.starting.has(userId)) {
        const seen = row;
        return () => this.perInstance(userId, async () => instanceState((await this.get(userId)) ?? seen));
      }
      return settled(instanceState(row));
    }
    if (row.status === "draining") {
      row = await this.set(row.id, { wakeRequestedAt: this.now() });
      return settled(instanceState(row));
    }
    // A signup deferred at capacity has never been created: its first start is a provision (the app shows "creating").
    if (row.status === "asleep" && row.error === "deferred: capacity") return this.provisionWake(await this.provisionNow(userId, "wake", asked));
    // Already let in (a lost wake restarted: this person was admitted, maybe from the line, a minute ago), or the person's
    // agent was running on their computer a moment ago (the cloud picking it up is no new arrival): not to the back of
    // the line. Both still wait when memory is really short.
    const adm = await this.admission(row, tookOver || !!lost);
    if (!adm.ok) {
      // A lost wake refused anyway keeps the place in line it had when it was let in.
      if (lost) row = await this.restorePlace(row);
      await this.refuse(row, adm.reason, adm.summary, "wake", asked); // throws
    }
    const token = randomToken(32);
    row = await this.set(row.id, { status: "waking", tokenHash: sha256(token), error: null, wakeRequestedAt: null, wokeBy: actor, ...(await this.admitted(row)) });
    this.startBegan(userId); // before the lock is released: a racing wake sees `waking` with a start in flight
    const marked = row;
    const lock = { lockMs: t0 - askedAt, admitMs: Date.now() - t0 };
    return () => this.startWoken(marked, token, actor, lock);
  }

  /**
   * The rest of an admitted wake, outside capLock: build the env (plan, LiteLLM key, settings) and scale the service up
   * with the new token. Ordered with the instance's sleeps (perInstance); does nothing if the row was slept, re-woken
   * with another token or deleted after it was marked.
   */
  private startWoken(marked: InstanceRow, token: string, actor: string, lock: { lockMs: number; admitMs: number }): Promise<InstanceState> {
    const userId = marked.userId;
    const mine = sha256(token);
    return this.perInstance(userId, async () => {
      try {
        const row = await this.get(userId);
        if (!row) throw new AccountGoneError();
        if (row.status !== "waking" || row.tokenHash !== mine) return instanceState(row);
        if (row.runnerKind !== "cloud") return this.yieldToComputer(row, mine, false);
        const t0 = Date.now();
        const env = await this.env(row, token);
        const envMs = Date.now() - t0;
        // Go / no-go right before the driver call: the env build takes a while (DB reads, a LiteLLM key call), and a
        // computer's claim or a late tunnel-down report may have changed the row meanwhile.
        if (!(await this.goAhead(row.id, mine, "waking"))) {
          const cur = await this.get(userId);
          if (!cur) throw new AccountGoneError();
          if (cur.status === "waking" && cur.tokenHash === mine && cur.runnerKind !== "cloud") return this.yieldToComputer(cur, mine, false);
          this.ctx.log.info({ userId, instanceId: row.id, status: cur.status, runnerKind: cur.runnerKind }, "wake: row changed before the start; not started");
          return instanceState(cur);
        }
        // A mode left by an earlier wake must never label this one's ready sample.
        this.wakeMode.delete(row.id);
        const t1 = Date.now();
        const how = await withRetry(() => this.startOrCreate(row, env));
        // Wake phases (with instance.ready.timing and instance.boot.timing): where a slow wake spends its time. lockMs:
        // waiting for capLock; admitMs: admission + marking under it; envMs/driverMs: after it; mode: restore | cold
        // (hibernate tier) and whether a restore fell back to a cold boot.
        this.ctx.log.info({ userId, instanceId: row.id, actor, ...lock, envMs, driverMs: Date.now() - t1, ...(how ? { mode: how.mode, fallback: how.fallback } : {}) }, "instance.wake.timing");
        if (how) this.wakeMode.set(row.id, how.mode);
        const after = await this.get(userId);
        if (!after) { await this.removeIfRowGone(row); return instanceState(row); } // throws (account deleted meanwhile)
        // A fast restore connects while the driver still runs its re-key exec: tunnelAuth found no mode then, so the
        // sample is taken here (the entry is still ours only if no ready report consumed it).
        if (how && after.status === "running" && after.tokenHash === mine && this.wakeMode.get(row.id) === how.mode) {
          this.wakeMode.delete(row.id);
          if (after.wokeAt) this.sampleReady(how.mode, after.wokeAt.getTime() - marked.statusChangedAt.getTime());
        }
        if (after.tokenHash === mine) {
          // A computer claimed the instance during the driver call: it runs the agent now, so the container must not
          // (it could not connect, but its gateway would run the same crons and timed wakes).
          if (after.runnerKind !== "cloud") return this.yieldToComputer(after, mine, true);
          // A tunnel-down report about the previous container landed during the start (another control process; here
          // tunnelChanged leaves a waking row with a start in flight alone): this container is starting, so `waking`.
          if (after.status === "asleep") await this.setIf(after.id, mine, ["asleep"], { status: "waking" });
        }
        if (how?.mode === "restore") this.watchRestore(row, mine, env);
        await writeAudit(this.ctx.db, { userId, actor, action: "instance.wake", target: row.id });
        return instanceState(row);
      } catch (err) {
        if (err instanceof AccountGoneError) throw notFound("Account deleted");
        // Only a row still holding this wake's token is ours to mark failed.
        const row = await this.get(userId);
        if (row && row.tokenHash === mine) await this.fail(row, "wake", err);
        return instanceState(await this.get(userId));
      } finally {
        this.startEnded(userId);
      }
    });
  }

  /**
   * The go / no-go of a start (a conditional UPDATE, so it waits for a concurrent claim's row update and sees its result):
   * the row still holds this start's token, has the status the start marked and is run by the cloud.
   */
  private async goAhead(id: string, tokenHash: string, status: "waking" | "provisioning"): Promise<boolean> {
    const where = (s: InstanceRow["status"]) => and(eq(instances.id, id), eq(instances.tokenHash, tokenHash), eq(instances.status, s), eq(instances.runnerKind, "cloud"));
    const [ok] = await this.ctx.db.update(instances).set({ error: null }).where(where(status)).returning({ id: instances.id });
    if (ok || status !== "waking") return !!ok;
    // `asleep` with this start's token: only a tunnel-down report does that (sleeps and the reaper clear the token), and
    // one landing between this wake's mark and its driver call is about the previous container (another control process
    // in a rolling deploy; this one leaves a row with a start in flight alone). The start goes on, as the after-check does.
    const [back] = await this.ctx.db.update(instances).set({ status: "waking", statusChangedAt: this.now(), error: null }).where(where("asleep")).returning();
    if (back) await this.ctx.events.presence(back.userId, instanceState(back));
    return !!back;
  }

  /** driver.start, or create when the driver has no such instance (never created, removed meanwhile). */
  private startOrCreate(row: InstanceRow, env: Record<string, string>, opts?: StartOptions): Promise<StartResult | void> {
    return this.ctx.driver.start(row.serviceName, env, this.ctx.env.HERMES_USER_IMAGE, opts).catch((err) => {
      if (!(err instanceof DriverNotFound)) throw err;
      return this.ctx.driver.create({ userId: row.userId, instanceId: row.id, serviceName: row.serviceName, volumeName: row.volumeName, image: this.ctx.env.HERMES_USER_IMAGE, env });
    });
  }

  /** A stalled restore's container goes, in this instance's driver order (lostWake: restore_stalled). */
  private removeStalled(row: InstanceRow) {
    void this.perInstance(row.userId, async () => {
      await this.ctx.driver.destroy(row.serviceName).catch((err) => { if (!(err instanceof DriverNotFound)) throw err; });
    }).catch((err) => this.ctx.log.error({ err: String(err), userId: row.userId }, "hibernate: removing a stalled restore failed"));
  }

  /** set() only while the row still holds `tokenHash` and one of `from`; null when it no longer does. */
  private async setIf(id: string, tokenHash: string, from: InstanceRow["status"][], patch: Partial<typeof instances.$inferInsert>): Promise<InstanceRow | null> {
    if (patch.status) patch.statusChangedAt = this.now();
    const [row] = await this.ctx.db.update(instances).set(patch)
      .where(and(eq(instances.id, id), eq(instances.tokenHash, tokenHash), inArray(instances.status, from))).returning();
    if (row && patch.status) await this.ctx.events.presence(row.userId, instanceState(row));
    if (row && "tokenHash" in patch) void this.ctx.events.tunnelRecheck(row.userId);
    return row ?? null;
  }

  /** A computer took the instance over while this start was on its way: the container stays (or goes back) to sleep. */
  private async yieldToComputer(row: InstanceRow, mine: string, started: boolean): Promise<InstanceState> {
    this.ctx.log.warn({ userId: row.userId, instanceId: row.id, started, device: row.runnerDeviceId }, "wake: a computer took the instance over during the start; the container sleeps");
    if (started) await this.ctx.driver.stop(row.serviceName).catch((err) => this.ctx.log.error({ err: String(err), userId: row.userId }, "stop after a computer's claim failed"));
    const next = await this.setIf(row.id, mine, ["waking", "running", "provisioning"], { status: "asleep", tokenHash: null, node: null });
    return instanceState(next ?? (await this.get(row.userId)));
  }

  private sampleReady(mode: string, readyMs: number) {
    const a = (readySamples[mode] ??= []);
    a.push(readyMs);
    if (a.length > 200) a.shift();
  }

  /** Restores whose watchdog timer is pending in this process (lostWake leaves those to it). */
  private restoreWatches = new Set<string>();

  /**
   * A restored sandbox normally reconnects within a second or two. One that has not reconnected by
   * HIBERNATE_RESTORE_DEADLINE_MS (a netstack that came back broken, a sidecar stuck on the old state) is booted cold with
   * this wake's env and token, so a bad snapshot costs one deadline, never the person's computer. The timer lives in this
   * process; a Redis marker lets lostWake (recoverLostWakes, any later wake) boot it cold if the process went away first.
   */
  private watchRestore(row: InstanceRow, mine: string, env: Record<string, string>) {
    const deadline = this.ctx.env.HIBERNATE_RESTORE_DEADLINE_MS;
    const marker = restoreMarker(row.id);
    // The marker names this wake by its token (unique per wake): lostWake checks it against the row's.
    void this.ctx.redis.set(marker, mine, "PX", deadline + RESTORE_MARKER_TTL_MS).catch(() => undefined);
    this.restoreWatches.add(row.id);
    setTimeout(() => {
      this.restoreWatches.delete(row.id);
      // A start in flight from now on: lostWake and tunnelChanged leave the row to this cold boot.
      this.startBegan(row.userId);
      void this.perInstance(row.userId, async () => {
        const r = await this.get(row.userId);
        if (!r || r.id !== row.id || r.status !== "waking" || r.tokenHash !== mine) return;
        this.ctx.log.warn({ userId: row.userId, instanceId: row.id }, "hibernate: restored instance did not reconnect, booting it cold");
        this.wakeMode.set(row.id, "cold");
        try {
          // A retry after the cold boot removed the container finds none: create it (as a wake does).
          await withRetry(() => this.startOrCreate(r, env, { cold: true }));
        } catch (err) {
          // `error` with the driver's text: a transient one ("wake: fetch failed") is retried by the reaper.
          const cur = await this.get(row.userId);
          if (cur && cur.status === "waking" && cur.tokenHash === mine) await this.fail(cur, "wake", err);
          throw err;
        }
      }).catch((err) => this.ctx.log.error({ err: String(err), userId: row.userId }, "hibernate: cold boot after a stalled restore failed"))
        .finally(() => {
          this.startEnded(row.userId);
          void this.ctx.redis.del(marker).catch(() => undefined);
        });
    }, deadline).unref();
  }

  /** Sleep procedure (B4): draining → driver.stop (agent flushes on SIGTERM) → asleep. */
  /** `wait`: true waits for the drain to finish; a number waits at most that many ms (the drain goes on in the background). */
  async sleep(userId: string, opts: { force?: boolean; actor?: string; reason?: string; wait?: boolean | number } = {}): Promise<InstanceState> {
    // Mark draining and scale to 0 in order with this instance's wake starts (startWoken), then drain outside that order.
    const begun = await this.perInstance(userId, () => this.beginSleep(userId, opts));
    if ("state" in begun) return begun.state;
    const row = begun.row;
    // The agent flushes (WAL checkpoint, final activity, backup) on SIGTERM; the service is only `asleep` once the
    // driver reports it stopped. Completion runs in the background; the reaper also finishes stuck drains.
    const done = this.finishDrain(userId);
    void done.catch(() => undefined);
    if (opts.wait === true) return done;
    if (typeof opts.wait === "number") {
      let timer: NodeJS.Timeout | undefined;
      const draining = instanceState(row);
      try {
        return await Promise.race([done, new Promise<InstanceState>((r) => { timer = setTimeout(() => r(draining), opts.wait as number); })]);
      } finally { clearTimeout(timer); }
    }
    return instanceState(row);
  }

  private async beginSleep(userId: string, opts: { force?: boolean; actor?: string; reason?: string }): Promise<{ state: InstanceState } | { row: InstanceRow }> {
    let row = await this.get(userId);
    if (!row) throw notFound("No instance");
    if (row.status === "asleep") {
      // Already asleep, but maybe in the wake queue (a deferred signup or a refused wake): sleeping means "do not start
      // me", so leave the line instead of being provisioned later and evicted again.
      if (row.queuedAt || row.queueSeenAt) row = await this.set(row.id, { queuedAt: null, queueSeenAt: null });
      return { state: await this.stateOf(row) };
    }
    if (row.status === "draining") return { state: instanceState(row) };
    const hibernate = sleepHibernates(this.ctx.env, opts.reason);
    if (!opts.force) {
      const busy = busyReasons(row.lastSnapshot as ActivitySnapshot | null, { parkedMaySleep: hibernate });
      if (busy.length) throw conflict(`Vixi is busy (${busy.join(", ")}); pass force to sleep anyway`);
    }
    row = await this.set(row.id, { status: "draining", drainStartedAt: this.now(), lastSleepReason: opts.reason ?? null });
    try {
      // Hibernate tier (HIBERNATE_ENABLED, container driver): checkpoint instead of a plain stop for the sleeps that are
      // likely to be followed by a wake (stale, make_room, user, admin), so that wake is a ~1 s restore.
      await this.ctx.driver.stop(row.serviceName, { hibernate });
    } catch (err) {
      if (!(err instanceof DriverNotFound)) {
        await this.fail(row, "sleep", err);
        return { state: instanceState(await this.get(userId)) };
      }
    }
    await writeAudit(this.ctx.db, { userId, actor: opts.actor ?? "user", action: "instance.sleep", target: row.id, meta: { reason: opts.reason ?? null, force: !!opts.force } });
    return { row };
  }

  /** draining → asleep once the driver reports the service stopped (polls up to `DRAIN_TIMEOUT_MS`). */
  async finishDrain(userId: string, timeoutMs = this.ctx.env.DRAIN_TIMEOUT_MS): Promise<InstanceState> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let row = await this.get(userId);
      if (!row || row.status !== "draining") return instanceState(row!);
      const st = await this.ctx.driver.status(row.serviceName).catch(() => null);
      if (!st || st.state === "stopped" || st.state === "missing" || Date.now() > deadline) {
        // Still plainly running at the deadline: the stop itself was lost (a plain container's stop lives in the control
        // process that asked for it, unlike a swarm scale-to-0). Ask again, the normal way, so it cannot run on unseen.
        // In this instance's driver order (perInstance) and awaited before the row is asleep: a wake can only be marked
        // (and its start queued) after this stop, never overtaken by it (a fire-and-forget stop here scaled a just-woken
        // swarm service back to 0: it queued behind the original stop in the removals chain).
        if (st?.state === "running") {
          const stuck = row;
          await this.perInstance(userId, async () => {
            const cur = await this.get(userId);
            if (cur?.status !== "draining" || cur.drainStartedAt?.getTime() !== stuck.drainStartedAt?.getTime()) return;
            await this.ctx.driver.stop(cur.serviceName);
          }).catch((err) => this.ctx.log.warn({ err: String(err), userId }, "stop after drain timeout failed"));
          row = await this.get(userId);
          if (!row || row.status !== "draining") return instanceState(row!);
        }
        const drainStart = row.drainStartedAt ?? new Date(0);
        row = await this.set(row.id, { status: "asleep", tokenHash: null, node: null });
        if (row.wakeRequestedAt && row.wakeRequestedAt >= drainStart) {
          // Asleep for a computer's claim: the computer serves whatever asked for a wake meanwhile (a UI wake, an edge
          // held request). Waking the cloud here would make the claim find it up again, forever (claim livelock). The
          // claim wakes it itself if it fails; this fallback covers a claim that never comes back.
          if (row.lastSleepReason !== "runner_device") return this.wake(userId, "system:wake-after-drain");
          this.wakeIfUnclaimed(userId, drainStart);
          return instanceState(row);
        }
        // Memory was freed: let the head of the line in now rather than on the next tick.
        void this.track(this.admitQueued()).catch((err) => this.ctx.log.error({ err: String(err) }, "admit queued failed")); // tracked: idle() (and shutdown) wait for it
        return instanceState(row);
      }
      await new Promise((r) => setTimeout(r, this.ctx.env.DRAIN_POLL_MS));
    }
  }

  /** After a drain for a computer's claim: a wake that came in meanwhile still happens if no computer took over in time. */
  private wakeIfUnclaimed(userId: string, since: Date) {
    setTimeout(() => {
      void (async () => {
        const row = await this.get(userId);
        if (row && row.runnerKind === "cloud" && row.status === "asleep" && row.wakeRequestedAt && row.wakeRequestedAt >= since) await this.wake(userId, "system:wake-after-drain");
      })().catch((err) => this.ctx.log.warn({ err: String(err), userId }, "wake after runner drain failed"));
    }, RUNNER_CLAIM_FALLBACK_MS).unref();
  }

  async restart(userId: string, actor: string): Promise<InstanceState> {
    await this.sleep(userId, { force: true, actor, reason: "restart", wait: true });
    // A restart boots: an instance that was already hibernated must not come back from its snapshot.
    const row = await this.get(userId);
    if (row && this.ctx.driver.discardSnapshot) await this.ctx.driver.discardSnapshot(row.serviceName).catch((err) => this.ctx.log.warn({ err: String(err), userId }, "discard snapshot failed"));
    return this.wake(userId, actor);
  }

  /** What the swarm service's env looks like right now (names and value lengths only): the first thing to read when an
   *  instance boots without something it needs (a missing model key looks like "LiteLLM Virtual Key expected"). */
  async envShape(userId: string) {
    const row = await this.get(userId);
    if (!row) throw notFound("No instance");
    try { return (await this.ctx.driver.envShape?.(row.serviceName)) ?? null; } catch (err) {
      if (err instanceof DriverNotFound) return null;
      throw err;
    }
  }

  async logs(userId: string, tail: number) {
    const row = await this.get(userId);
    if (!row) throw notFound("No instance");
    try { return await this.ctx.driver.logs(row.serviceName, tail); } catch (err) {
      if (err instanceof DriverNotFound) return [];
      throw err;
    }
  }

  /** Edge tunnel auth: token → instance. Marks provisioning/waking instances `running`. */
  async tunnelAuth(token: string): Promise<{ userId: string; instanceId: string; deviceId?: string; gen?: number } | null> {
    const h = sha256(token);
    const [row] = await this.ctx.db.select().from(instances).where(or(eq(instances.tokenHash, h), eq(instances.runnerTokenHash, h)));
    if (!row) return null;
    if (row.runnerTokenHash === h) {
      if (row.runnerKind !== "device") return null;
      // deviceId + gen let the edge drop exactly this tunnel on `revoke:<deviceId>` or `runner:<userId>:<newer gen>`.
      return { userId: row.userId, instanceId: `${RUNNER_TUNNEL_PREFIX}${row.id}`, deviceId: row.runnerDeviceId ?? undefined, gen: row.runnerGen };
    }
    // The container while a computer holds the instance (a late boot): it must not take the tunnel back.
    if (row.runnerKind === "device") return null;
    // Up after boot: anything the computer left has been imported (runner_import.py runs before the gateway).
    if (row.runnerCkptPending) await this.ctx.db.update(instances).set({ runnerCkptPending: false }).where(eq(instances.id, row.id));
    if (row.status === "draining") return null; // going to sleep: the edge must not route to it any more
    if (row.status !== "running") {
      const st = await this.ctx.driver.status(row.serviceName).catch(() => null);
      await this.set(row.id, { status: "running", wokeAt: this.now(), error: null, node: st?.node ?? row.node, image: st?.image ?? row.image });
      this.logReady(row);
      this.cameUp(row);
    }
    return { userId: row.userId, instanceId: row.id };
  }

  /**
   * An instance just became `running`: tell someone who waited in line (once; push, plus email only if they left the app),
   * and start their queued teammate/workflow tasks now instead of on the next minutely tick.
   */
  private cameUp(row: InstanceRow) {
    const ctx = this.full;
    if (!ctx) return;
    this.track((async () => {
      // It started after all: a wake that timed out or failed earlier is no longer an open problem.
      await resolveAlerts(ctx.db, ["instance_wake_timeout", "instance_wake_failed"], { userId: row.userId }).catch(() => undefined);
      const waited = await ctx.redis.getdel(`${CHANNEL_PREFIX}:ready-notify:${row.userId}`).catch(() => null);
      await ctx.redis.del(placeKey(row.userId)).catch(() => undefined); // up: no lost wake to put back in line
      if (waited) {
        const fresh = await this.get(row.userId);
        const away = !fresh?.lastForegroundAt || ctx.clock.now() - fresh.lastForegroundAt.getTime() > 2 * 60_000;
        await notifyUser(ctx, row.userId, { kind: "instance_ready", subject: "Your Vixi is ready", text: "Open Vixi AI to start chatting.",
          url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app`, push: true, email: away });
      }
      await deliverQueuedTasks(ctx, 50, { agentUserId: row.userId });
    })().catch((err) => this.ctx.log.warn({ err: String(err), userId: row.userId }, "post-start work failed")));
  }

  /**
   * Edge report of tunnel up/down. Up → running (+wokeAt). Down → asleep only when the driver says the service is
   * scaled to 0 (draining stays draining); otherwise the status is left alone and `waking` presence is published.
   */
  async tunnelChanged(userId: string, instanceId: string, connected: boolean): Promise<InstanceState> {
    if (instanceId.startsWith(RUNNER_TUNNEL_PREFIX)) return this.runnerTunnelChanged(userId, instanceId.slice(RUNNER_TUNNEL_PREFIX.length), connected);
    const row = await this.get(userId);
    if (!row || row.id !== instanceId) throw notFound("No such instance");
    if (connected) {
      if (row.status === "draining") return instanceState(row);
      const st = await this.ctx.driver.status(row.serviceName).catch(() => null);
      // A reconnect of an already-running instance (e.g. edge redeploy) is not a wake: keep wokeAt, which the
      // reaper treats as activity, so redeploys don't postpone everyone's sleep.
      const wokeAt = row.status === "running" && row.wokeAt ? row.wokeAt : this.now();
      const next = await this.set(row.id, { status: "running", wokeAt, error: null, node: st?.node ?? row.node, image: st?.image ?? row.image });
      this.logReady(row);
      if (row.status !== "running") this.cameUp(next);
      return instanceState(next);
    }
    if (row.status === "draining" || row.status === "asleep") return instanceState(row); // expected during sleep
    // A start for this waking row is in flight here (its container may not exist yet): a down report is about the
    // previous container, or comes before the new one is up. The start decides; the row stays `waking`.
    const st = row.status === "waking" && this.starting.has(userId) ? null : await this.ctx.driver.status(row.serviceName).catch(() => null);
    if (st && (st.state === "stopped" || st.state === "missing")) {
      const next = await this.set(row.id, { status: "asleep", node: null });
      this.reclaimExited(userId);
      return instanceState(next);
    }
    if (this.ctx.driver.stopAfterExit && row.tokenHash) this.recheckDown(row, 0);
    const waking = { ...instanceState(row), status: "waking" as const };
    await this.ctx.events.presence(userId, waking);
    return waking;
  }

  /**
   * A tunnel-down report found the container still up: ask the driver again (TUNNEL_DOWN_RECHECK_MS). An instance that
   * exited (a crash: nothing restarts it) goes asleep like a report that saw it stopped; only while the row still holds
   * the same wake's token and no start for it is in flight here.
   */
  private recheckDown(row: InstanceRow, i: number) {
    const ms = TUNNEL_DOWN_RECHECK_MS[i];
    if (ms === undefined || !row.tokenHash) return;
    const mine = row.tokenHash;
    setTimeout(() => {
      void (async () => {
        if (this.starting.has(row.userId)) return;
        const cur = await this.get(row.userId);
        if (!cur || cur.id !== row.id || cur.tokenHash !== mine || (cur.status !== "running" && cur.status !== "waking")) return;
        const st = await this.ctx.driver.status(cur.serviceName).catch(() => null);
        if (!st || (st.state !== "stopped" && st.state !== "missing")) return this.recheckDown(cur, i + 1);
        const next = await this.setIf(cur.id, mine, ["running", "waking"], { status: "asleep", node: null });
        if (!next) return;
        this.ctx.log.warn({ userId: cur.userId, instanceId: cur.id, state: st.state }, "instance exited after its tunnel dropped: asleep");
        this.reclaimExited(cur.userId);
      })().catch((err) => this.ctx.log.warn({ err: String(err), userId: row.userId }, "tunnel-down re-check failed"));
    }, ms).unref();
  }

  /**
   * The instance exited on its own (a crash, a dockerd restart) and its row was just marked asleep: a driver that keeps
   * something for it until a stop (container driver: the netns holder, a leftover snapshot) is asked to stop it, in this
   * instance's driver order and only while the row is still asleep (a wake marked meanwhile must not be stopped).
   */
  reclaimExited(userId: string) {
    if (!this.ctx.driver.stopAfterExit) return;
    void this.perInstance(userId, async () => {
      const cur = await this.get(userId);
      if (cur?.status !== "asleep") return;
      // Still exited: another control process (a rolling deploy) may have started it since this one saw it stopped.
      const st = await this.ctx.driver.status(cur.serviceName).catch(() => null);
      if (!st || st.state === "running" || st.state === "starting") return;
      await this.ctx.driver.stop(cur.serviceName).catch((err) => { if (!(err instanceof DriverNotFound)) throw err; });
    }).catch((err) => this.ctx.log.warn({ err: String(err), userId }, "stop of an exited instance failed"));
  }

  /** Wake (or first start) to ready: the instance connects its tunnel only once a turn can start warm. */
  private logReady(before: InstanceRow) {
    if (before.status !== "waking" && before.status !== "provisioning") return;
    const readyMs = before.statusChangedAt ? this.ctx.clock.now() - before.statusChangedAt.getTime() : null;
    const mode = this.wakeMode.get(before.id);
    this.wakeMode.delete(before.id);
    if (mode && readyMs != null) this.sampleReady(mode, readyMs);
    if (mode === "restore") void this.ctx.redis.del(restoreMarker(before.id)).catch(() => undefined);
    this.ctx.log.info({ userId: before.userId, instanceId: before.id, from: before.status, readyMs, ...(mode ? { mode } : {}) }, "instance.ready.timing");
  }

  /** Of the tunnels an edge holds, the token hashes that still count (the same rules as tunnelAuth, minus its side effects). */
  async tunnelCheck(tunnels: Array<{ userId: string; tokenHash: string }>): Promise<string[]> {
    const hs = [...new Set(tunnels.map((t) => t.tokenHash))];
    if (!hs.length) return [];
    const rows = await this.ctx.db.select({ userId: instances.userId, tokenHash: instances.tokenHash, runnerTokenHash: instances.runnerTokenHash, runnerKind: instances.runnerKind })
      .from(instances).where(or(inArray(instances.tokenHash, hs), inArray(instances.runnerTokenHash, hs)));
    const ok = new Map<string, string>();
    for (const r of rows) {
      if (r.runnerKind === "device") { if (r.runnerTokenHash) ok.set(r.runnerTokenHash, r.userId); } else if (r.tokenHash) ok.set(r.tokenHash, r.userId);
    }
    return tunnels.filter((t) => ok.get(t.tokenHash) === t.userId).map((t) => t.tokenHash);
  }

  /** The instance a token speaks for: the container's own token, or the token of the computer running it now. */
  async byToken(token: string) {
    const h = sha256(token);
    const [row] = await this.ctx.db.select().from(instances).where(or(eq(instances.tokenHash, h), eq(instances.runnerTokenHash, h)));
    if (row && row.runnerTokenHash === h && row.runnerKind !== "device") return undefined;
    return row;
  }

  // ---- on-device runner (services/runner.ts holds the routes' logic; the row lives here) ----

  /** The computer's tunnel went up or down (edge report). Up/down is the lease heartbeat. */
  private async runnerTunnelChanged(userId: string, instanceId: string, connected: boolean): Promise<InstanceState> {
    const row = await this.get(userId);
    if (!row || row.id !== instanceId) throw notFound("No such instance");
    if (row.runnerKind !== "device") return instanceState(row);
    // A down report never shortens a forward-dated lease (runnerAssign's claim lease, a heartbeat's): seen_at is ahead of
    // now only when no tunnel came up since, so this down is a stale tunnel's (an older one of this computer closed after
    // a re-claim), and the computer starting up keeps its lease. An up report is the live signal and sets now.
    const seen = connected ? this.now() : sql`greatest(${instances.runnerSeenAt}, ${this.now().toISOString()}::timestamptz)`;
    const [next] = await this.ctx.db.update(instances).set({ runnerOnline: connected, runnerSeenAt: seen }).where(eq(instances.id, row.id)).returning();
    const st = instanceState(next);
    // Down: clients see "waking" until the computer is back or the cloud took over (the next request wakes it).
    return connected ? st : { ...st, status: "asleep" };
  }

  /** Hand the instance back to the cloud (computer gone or released). Bumps the generation: the computer's token, tunnel
   *  and checkpoints stop counting. The container imports the newest checkpoint at its next wake. */
  async runnerTakeover(row: InstanceRow, why: string): Promise<InstanceRow> {
    const [next] = await this.ctx.db.update(instances).set({ runnerKind: "cloud", runnerGen: row.runnerGen + 1, runnerTokenHash: null, runnerOnline: false, runnerSeenAt: this.now(), runnerHandoffTo: null, drainStartedAt: null })
      .where(and(eq(instances.id, row.id), eq(instances.runnerGen, row.runnerGen))).returning();
    if (!next) return (await this.get(row.userId))!;
    await writeAudit(this.ctx.db, { userId: row.userId, actor: "system", action: "runner.cloud", target: row.id, meta: { why, from: row.runnerDeviceId, gen: next.runnerGen } });
    this.ctx.log.info({ userId: row.userId, instanceId: row.id, why, gen: next.runnerGen }, "runner.takeover");
    // The superseded computer's tunnel may still be open on an edge: tell every edge to drop runner tunnels below this gen.
    await this.ctx.events.runnerKick(row.userId, next.runnerGen);
    return next;
  }

  /** Make `deviceId` the runner (gen+1, new token). The caller made sure the container is asleep and its state saved. */
  async runnerAssign(row: InstanceRow, deviceId: string, token: string): Promise<InstanceRow> {
    // The claim lease is forward-dated like a heartbeat's (routes/runner.ts heartbeatLease): the computer holds the
    // instance for RUNNER_CLAIM_LEASE_MS while it starts up and before its first heartbeat. The row leaves the line: a
    // device-held row waiting there was woken by admitQueued, which took the runner back once the grace lapsed.
    const until = this.ctx.clock.now() + Math.min(RUNNER_CLAIM_LEASE_MS, RUNNER_OFFLINE_MAX_MS) - RUNNER_GRACE_MS;
    // Taking it from the cloud: only if the container is still in the state the claim checked (asleep, its state saved).
    // A wake that marked it `waking` after the claim read it would otherwise start the container under the computer.
    const sameCloud = row.runnerKind === "device" ? undefined : and(eq(instances.runnerKind, row.runnerKind), eq(instances.status, row.status));
    const [next] = await this.ctx.db.update(instances).set({ runnerKind: "device", runnerDeviceId: deviceId, runnerGen: row.runnerGen + 1, runnerTokenHash: sha256(token), runnerOnline: false, runnerSeenAt: new Date(until), runnerHandoffTo: null, queuedAt: null, queueSeenAt: null })
      .where(and(eq(instances.id, row.id), eq(instances.runnerGen, row.runnerGen), sameCloud)).returning();
    if (!next) throw conflict("Another claim won the race; try again");
    await writeAudit(this.ctx.db, { userId: row.userId, actor: `device:${deviceId}`, action: "runner.device", target: row.id, meta: { gen: next.runnerGen } });
    this.ctx.log.info({ userId: row.userId, instanceId: row.id, deviceId, gen: next.runnerGen }, "runner.claim");
    if (row.runnerKind === "device") await this.ctx.events.runnerKick(row.userId, next.runnerGen); // a computer replaced another
    return next;
  }

  async recordSnapshot(row: InstanceRow, s: ActivitySnapshot) {
    const at = new Date(s.at);
    const userAt = s.lastUserActivityAt ? new Date(s.lastUserActivityAt) : null;
    const lastActiveAt = [row.lastActiveAt, userAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    // The instance's boot phases ride on its first snapshot after a boot (hermes_cloud/warmup.py).
    if (s.boot && JSON.stringify(s.boot) !== JSON.stringify((row.lastSnapshot as ActivitySnapshot | null)?.boot)) {
      this.ctx.log.info({ userId: row.userId, instanceId: row.id, ...s.boot }, "instance.boot.timing");
    }
    await this.ctx.db.insert(activity).values({ instanceId: row.id, at, snapshot: s });
    // nextCronFireAt is the earlier of a cron fire and a timed wake_me (the snapshot's nextWakeKind says which).
    await this.ctx.db.update(instances).set({
      lastSnapshot: s, lastSnapshotAt: this.now(), nextCronFireAt: s.nextCronFireAt ? new Date(s.nextCronFireAt) : null, lastActiveAt,
    }).where(eq(instances.id, row.id));
  }

  async seenForeground(userId: string) {
    const row = await this.get(userId);
    if (!row) return;
    const now = this.now();
    // Foreground is its own column (the reaper reads it). lastActiveAt stays "last user activity from the instance's own
    // snapshot": writing it here made a never-started account look like it had been running ("Waking Vixi… resting").
    // An app in front also keeps its place in line (always written while queued). Otherwise at most every
    // SEEN_WRITE_EVERY_MS: every device in front sends a frame a minute, and each chat switch another.
    const recent = !!row.lastForegroundAt && now.getTime() - row.lastForegroundAt.getTime() < SEEN_WRITE_EVERY_MS;
    if (row.queuedAt) await this.ctx.db.update(instances).set({ lastForegroundAt: now, queueSeenAt: now }).where(eq(instances.id, row.id));
    else if (!recent) {
      await this.ctx.db.update(instances).set({ lastForegroundAt: now })
        .where(and(eq(instances.id, row.id), or(isNull(instances.lastForegroundAt), sql`${instances.lastForegroundAt} < ${new Date(now.getTime() - SEEN_WRITE_EVERY_MS).toISOString()}::timestamptz`)));
    }
    // Prewarm (B2.3): an app coming to the foreground wakes a sleeping Hermes before the first request,
    // hiding most of the cold-start time behind app launch. At capacity that just keeps the person in line.
    if (row.status === "asleep" || row.status === "draining") await this.wake(userId, "system:prewarm-foreground").catch((e) => { if (!isCapacity(e)) throw e; });
  }
}
