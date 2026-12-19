import { closeDb, getDb } from "@/db";
import { provisionerEnv } from "@/lib/env";
import { createBoss, ensureQueues, QUEUES, type SyncJob, type TeamSkillsJob } from "@/lib/jobs";
import { logger as rootLogger } from "@/lib/logger";
import { Backups } from "./backup";
import { DockerRuntime } from "./docker";
import { DockerAgentOps, startOpsApi } from "./ops-api";
import { LiteLLMAdmin } from "@/lib/litellm";
import { applyContainerEvent, reconcileAll } from "./reconcile";
import { runSweep } from "./sweep";
import { backupSettingsFromEnv, specSettingsFromEnv } from "./settings";
import { syncUser, type SyncDeps } from "./sync";
import { writeTeamSkills } from "./team-skills";

/**
 * The provisioner worker: owns the Docker socket, works the job queues, follows container events
 * for status, and reconciles the fleet at startup and on a schedule. The web app never touches
 * Docker. (Both hold the LiteLLM master key server-side; agents and desktops only get virtual keys.)
 */
async function main(): Promise<void> {
  const env = provisionerEnv();
  const log = rootLogger.child({ service: "provisioner" });
  const db = getDb();
  const runtime = new DockerRuntime();
  const keys = new LiteLLMAdmin(env.LITELLM_URL, env.LITELLM_MASTER_KEY);
  const backupSettings = backupSettingsFromEnv(env);
  const backups = backupSettings ? new Backups(runtime, backupSettings, log) : null;

  const boss = createBoss();
  await boss.start();
  await ensureQueues(boss);

  const sablierBase = env.VIXI_SABLIER_URL_FOR_TRAEFIK;
  const deps: SyncDeps = {
    db,
    runtime,
    keys,
    settings: specSettingsFromEnv(env),
    planOverrides: { dailyUsd: env.VIXI_PLAN_DAILY_USD, models: env.VIXI_PLAN_MODELS },
    log,
    registerSession: async (name) => {
      // The dynamic strategy answers at once and opens a session, so the idle timer starts now.
      const url = new URL("/api/strategies/dynamic", sablierBase);
      url.searchParams.set("names", name);
      url.searchParams.set("session_duration", env.VIXI_AGENT_SESSION_DURATION);
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`Sablier answered ${res.status}`);
    },
    ...(backups ? { forgetBackups: (slug: string) => backups.forgetInstance(slug) } : {}),
  };

  await boss.work<SyncJob>(QUEUES.sync, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const result = await syncUser(job.data.userId, deps);
      log.debug({ userId: job.data.userId, reason: job.data.reason, result }, "sync job done");
    }
  });

  await boss.work<TeamSkillsJob>(QUEUES.teamSkills, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const result = await writeTeamSkills(job.data.orgId, { db, runtime, image: deps.settings.image, log });
      log.debug({ orgId: job.data.orgId, result }, "team skills job done");
    }
  });

  const enqueue = async (userId: string, reason: string) => {
    await boss.send(QUEUES.sync, { userId, reason } satisfies SyncJob, { singletonKey: userId });
  };
  await boss.work(QUEUES.reconcile, async () => {
    await reconcileAll({ db, runtime, log, enqueue });
  });
  await boss.schedule(QUEUES.reconcile, env.VIXI_RECONCILE_CRON);

  await boss.work(QUEUES.sweep, async () => {
    await runSweep({ db, log });
  });
  await boss.schedule(QUEUES.sweep, "7 * * * *");

  if (backups) {
    await boss.work(QUEUES.backup, async () => {
      await backups.runAll(db);
    });
    await boss.schedule(QUEUES.backup, env.VIXI_BACKUP_CRON);
    log.info({ cron: env.VIXI_BACKUP_CRON }, "backups scheduled");
  } else {
    await boss.unschedule(QUEUES.backup).catch(() => undefined);
    log.warn("backups disabled: set RESTIC_REPOSITORY and RESTIC_PASSWORD to enable them");
  }

  const stopEvents = await runtime.events(({ name, action }) => {
    applyContainerEvent(db, name, action).catch((err: unknown) => log.error({ err, name, action }, "status update failed"));
  });

  await reconcileAll({ db, runtime, log, enqueue });
  // Internal ops API for the admin console (logs, stats, restart, sleep).
  const opsServer = startOpsApi(new DockerAgentOps(), env.VIXI_OPS_PORT, log);
  log.info("provisioner ready");

  const shutdown = async (signal: string) => {
    log.info({ signal }, "provisioner stopping");
    stopEvents();
    opsServer.close();
    await boss.stop({ graceful: true, timeout: 30_000 });
    await closeDb();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  rootLogger.fatal({ err }, "provisioner failed to start");
  process.exit(1);
});
