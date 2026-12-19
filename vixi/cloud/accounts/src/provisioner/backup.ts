import { eq, ne } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db";
import { instance } from "@/db/schema/app";
import type { ContainerRuntime } from "./docker";

/**
 * Restic backups of agent volumes to S3-compatible storage (Cloudflare R2 in production).
 *
 * A sleeping agent's volume has no writers, so its files are copied as they are. A running agent
 * first writes a consistent archive with upstream's own `hermes backup` (SQLite-safe) into its
 * volume, so a restore always has a clean copy even if a live database file was caught mid-write.
 * Snapshots are tagged per instance (`--host <slug>`) and pruned with a daily/weekly policy.
 */

export interface BackupSettings {
  image: string;
  repository: string;
  password: string;
  awsAccessKeyId?: string | undefined;
  awsSecretAccessKey?: string | undefined;
  keepDaily: number;
  keepWeekly: number;
}

export const ARCHIVE_PATH = "/opt/data/backups/vixi-latest.zip";
const RESTIC_REPO_MISSING = 10;

function resticEnv(s: BackupSettings): Record<string, string> {
  const env: Record<string, string> = { RESTIC_REPOSITORY: s.repository, RESTIC_PASSWORD: s.password };
  if (s.awsAccessKeyId) env.AWS_ACCESS_KEY_ID = s.awsAccessKeyId;
  if (s.awsSecretAccessKey) env.AWS_SECRET_ACCESS_KEY = s.awsSecretAccessKey;
  return env;
}

export class Backups {
  constructor(
    private readonly runtime: ContainerRuntime,
    private readonly settings: BackupSettings,
    private readonly log: Logger,
  ) {}

  private restic(cmd: string[], binds: string[] = []) {
    return this.runtime.runOnce({
      image: this.settings.image,
      cmd,
      env: resticEnv(this.settings),
      binds,
      labels: { "vixi.role": "backup" },
    });
  }

  async ensureRepository(): Promise<void> {
    const probe = await this.restic(["cat", "config"]);
    if (probe.exitCode === 0) return;
    if (probe.exitCode !== RESTIC_REPO_MISSING && !/does not exist|not found|no such file/i.test(probe.output)) {
      throw new Error(`restic repository check failed (${probe.exitCode}): ${probe.output.slice(-500)}`);
    }
    const init = await this.restic(["init"]);
    if (init.exitCode !== 0) throw new Error(`restic init failed: ${init.output.slice(-500)}`);
    this.log.info("backup: restic repository initialised");
  }

  async backupInstance(row: { id: string; slug: string; containerName: string; volumeName: string }): Promise<void> {
    const container = await this.runtime.inspect(row.containerName);
    if (container?.state === "running") {
      const res = await this.runtime.exec(row.containerName, ["hermes", "backup", "-o", ARCHIVE_PATH]);
      if (res.exitCode !== 0) {
        this.log.warn({ slug: row.slug, output: res.output.slice(-300) }, "backup: hermes backup failed; copying files only");
      }
    }
    const res = await this.restic(
      ["backup", "/data", "--host", row.slug, "--tag", "vixi", "--exclude-caches", "--exclude", "/data/.cache"],
      [`${row.volumeName}:/data:ro`],
    );
    if (res.exitCode !== 0 && res.exitCode !== 3) {
      // 3 = some files could not be read; the snapshot still exists.
      throw new Error(`restic backup for ${row.slug} failed (${res.exitCode}): ${res.output.slice(-500)}`);
    }
  }

  async prune(): Promise<void> {
    const res = await this.restic([
      "forget",
      "--tag",
      "vixi",
      "--group-by",
      "host",
      "--keep-daily",
      String(this.settings.keepDaily),
      "--keep-weekly",
      String(this.settings.keepWeekly),
      "--prune",
    ]);
    if (res.exitCode !== 0) throw new Error(`restic forget failed: ${res.output.slice(-500)}`);
  }

  /** Delete every snapshot of one instance (account deletion). */
  async forgetInstance(slug: string): Promise<void> {
    const list = await this.restic(["snapshots", "--host", slug, "--json"]);
    if (list.exitCode === RESTIC_REPO_MISSING) return;
    if (list.exitCode !== 0) throw new Error(`restic snapshots failed: ${list.output.slice(-500)}`);
    const start = list.output.indexOf("[");
    const snapshots = start >= 0 ? (JSON.parse(list.output.slice(start)) as { id: string }[]) : [];
    if (!snapshots.length) return;
    const res = await this.restic(["forget", "--prune", ...snapshots.map((s) => s.id)]);
    if (res.exitCode !== 0) throw new Error(`restic forget for ${slug} failed: ${res.output.slice(-500)}`);
    this.log.info({ slug, snapshots: snapshots.length }, "backup: instance snapshots deleted");
  }

  /** Back up every instance; one failure does not stop the others. */
  async runAll(db: Db): Promise<{ ok: number; failed: number }> {
    await this.ensureRepository();
    const rows = await db.select().from(instance).where(ne(instance.status, "deleting"));
    let ok = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        await this.backupInstance(row);
        await db.update(instance).set({ lastBackupAt: new Date() }).where(eq(instance.id, row.id));
        ok++;
      } catch (err) {
        failed++;
        this.log.error({ err, slug: row.slug }, "backup: instance failed");
      }
    }
    await this.prune();
    this.log.info({ ok, failed }, "backup: run finished");
    return { ok, failed };
  }
}
