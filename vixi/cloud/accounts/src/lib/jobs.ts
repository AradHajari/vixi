import { PgBoss } from "pg-boss";
import { logger } from "./logger";

/**
 * Job queues (pg-boss, in the same Postgres). The web app only sends; the provisioner works them.
 *
 * `instance.sync` converges one user's agent to the state the database describes (create, apply a
 * plan, keep awake, or tear down). It is idempotent, so sending it again is always safe. The queue
 * is FIFO per user (`singletonKey` = user id), so two syncs for one user never run at once.
 */

export const QUEUES = {
  sync: "instance.sync",
  reconcile: "instance.reconcile",
  backup: "instance.backup",
  /** Hourly: diagnostics retention, ended Telegram pairings, old usage-stats package ids. */
  sweep: "maintenance.sweep",
  teamSkills: "org.team-skills",
} as const;

export interface SyncJob {
  userId: string;
  reason: string;
}

/** Write an organization's team skills to its shared volume (provisioner). */
export interface TeamSkillsJob {
  orgId: string;
}

export interface BackupJob {
  instanceId?: string;
}

let boss: PgBoss | undefined;
let starting: Promise<PgBoss> | undefined;

export function createBoss(): PgBoss {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const b = new PgBoss({ connectionString: url, schema: "pgboss", max: 4 });
  b.on("error", (err: unknown) => logger.error({ err }, "pg-boss error"));
  return b;
}

export async function ensureQueues(b: PgBoss): Promise<void> {
  const existing = await b.getQueue(QUEUES.sync);
  if (!existing) {
    await b.createQueue(QUEUES.sync, { policy: "key_strict_fifo", retryLimit: 8, retryDelay: 5, retryBackoff: true });
  }
  if (!(await b.getQueue(QUEUES.reconcile))) await b.createQueue(QUEUES.reconcile, { policy: "singleton" });
  if (!(await b.getQueue(QUEUES.backup))) await b.createQueue(QUEUES.backup, { policy: "singleton" });
  if (!(await b.getQueue(QUEUES.sweep))) await b.createQueue(QUEUES.sweep, { policy: "singleton" });
  if (!(await b.getQueue(QUEUES.teamSkills))) {
    await b.createQueue(QUEUES.teamSkills, { policy: "key_strict_fifo", retryLimit: 8, retryDelay: 5, retryBackoff: true });
  }
}

/** A started pg-boss client for sending (web process). Started once and reused. */
export async function getBoss(): Promise<PgBoss> {
  if (boss) return boss;
  starting ??= (async () => {
    const b = createBoss();
    await b.start();
    await ensureQueues(b);
    boss = b;
    return b;
  })();
  try {
    return await starting;
  } finally {
    starting = undefined;
  }
}

export type JobSender = (job: SyncJob) => Promise<void>;
export type TeamSkillsSender = (job: TeamSkillsJob) => Promise<void>;

let senderOverride: JobSender | undefined;
let teamSkillsOverride: TeamSkillsSender | undefined;

/** Test hook: capture jobs instead of writing them to pg-boss. */
export function setJobSenderForTests(sender: JobSender | undefined, teamSkills?: TeamSkillsSender): void {
  senderOverride = sender;
  teamSkillsOverride = teamSkills;
}

export async function requestTeamSkillsSync(orgId: string): Promise<void> {
  if (teamSkillsOverride) return teamSkillsOverride({ orgId });
  if (senderOverride) return;
  const b = await getBoss();
  await b.send(QUEUES.teamSkills, { orgId } satisfies TeamSkillsJob, { singletonKey: orgId });
}

export async function requestSync(userId: string, reason: string): Promise<void> {
  if (senderOverride) return senderOverride({ userId, reason });
  const b = await getBoss();
  await b.send(QUEUES.sync, { userId, reason } satisfies SyncJob, { singletonKey: userId });
}
