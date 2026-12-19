import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { getBoss } from "../jobs";
import { opsClient } from "./ops";

/** One check per platform service, each bounded by a timeout so a dead service cannot hang the page. */

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface QueueDepth {
  name: string;
  ready: number;
  deferred: number;
  active: number;
  failed: number;
}

async function timed(name: string, fn: () => Promise<string>): Promise<Check> {
  const start = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, detail, ms: Date.now() - start };
  } catch (err) {
    return { name, ok: false, detail: err instanceof Error ? err.message.slice(0, 200) : "failed", ms: Date.now() - start };
  }
}

async function httpOk(url: URL): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`answered ${res.status}`);
  return `HTTP ${res.status}`;
}

export async function systemChecks(): Promise<Check[]> {
  return Promise.all([
    timed("Database", async () => {
      const r = await getDb().execute<{ v: string }>(sql`select current_setting('server_version') as v`);
      return `Postgres ${r.rows[0]?.v ?? "?"}`;
    }),
    timed("Model proxy (LiteLLM)", () => httpOk(new URL("/health/liveliness", process.env.LITELLM_URL ?? "http://litellm:4000"))),
    timed("Sleep and wake (Sablier)", () => httpOk(new URL("/health", process.env.SABLIER_URL ?? "http://sablier:10000"))),
    timed("Provisioner", async () => {
      const h = await opsClient.health();
      if (!h?.ok) throw new Error("not ready");
      return `Docker ${h.docker}`;
    }),
  ]);
}

export async function queueDepths(): Promise<QueueDepth[]> {
  const boss = await getBoss();
  const queues = await boss.getQueues();
  return queues.map((q) => ({
    name: q.name,
    ready: q.readyCount,
    deferred: q.deferredCount,
    active: q.activeCount,
    failed: q.failedCount,
  }));
}
