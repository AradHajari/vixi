import type { Logger } from "pino";
import type { Db } from "@/db";
import { sweepDiagnostics } from "@/lib/diagnostics";
import { sweepTelegramPairings } from "@/lib/telegram-pairing";
import { sweepTelemetryPackages } from "@/lib/telemetry";

/**
 * Hourly retention (queue `maintenance.sweep`): diagnostics bundles past 30 days (object, then row)
 * and abandoned uploads, Telegram pairings that ended a day ago, usage-stats package ids past 30 days.
 * Each part runs even if another fails.
 */
export async function runSweep({ db, log }: { db: Db; log: Logger }): Promise<void> {
  const parts: [string, () => Promise<number>][] = [
    ["diagnostics", () => sweepDiagnostics({ db })],
    ["telegram pairings", () => sweepTelegramPairings(db)],
    ["telemetry package ids", () => sweepTelemetryPackages(db)],
  ];
  for (const [what, run] of parts) {
    try {
      const removed = await run();
      if (removed > 0) log.info({ removed }, `sweep: ${what}`);
    } catch (err) {
      log.error({ err }, `sweep: ${what} failed`);
    }
  }
}
