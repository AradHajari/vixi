// BullMQ queue `knowledge`: source syncs, upload ingests, Space ACL refreshes, conflict scans, and a 10-minute
// incremental sync of every source. InlineQueue runs jobs immediately (tests, and control with JOBS_ENABLED=0 needs no
// worker for a dev box); BullKnowledgeQueue is the production path (one worker per control replica with jobs on).
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { bullPrefix } from "../../lib/redis";

export type KnowledgeJob =
  | { name: "sync"; sourceId: string }
  | { name: "ingest"; documentId: string }
  | { name: "space-acl"; spaceId: string }
  | { name: "conflicts"; orgId: string }
  | { name: "sync-all" }
  /** E1.7: scan one source for overshared content (exposure_findings). */
  | { name: "exposure-scan"; sourceId: string; requestedBy?: string | null }
  /** E1.2: register / renew the provider webhook for a source (polling stays as the fallback). */
  | { name: "watch"; sourceId: string };

export type JobRunner = (job: KnowledgeJob) => Promise<unknown>;

export interface KnowledgeQueue {
  add(job: KnowledgeJob): Promise<void>;
  close(): Promise<void>;
}

export const SYNC_EVERY_MS = 10 * 60_000;

export class InlineQueue implements KnowledgeQueue {
  readonly ran: KnowledgeJob[] = [];
  constructor(private run: JobRunner, private log?: { warn: (o: object, m: string) => void }) {}
  async add(job: KnowledgeJob) {
    this.ran.push(job);
    try { await this.run(job); } catch (err) { this.log?.warn({ err: String(err), job: job.name }, "knowledge job failed"); }
  }
  async close() {}
}

const jobId = (j: KnowledgeJob) =>
  j.name === "sync" ? `sync-${j.sourceId}` : j.name === "ingest" ? `ingest-${j.documentId}` : j.name === "space-acl" ? `acl-${j.spaceId}` : j.name === "conflicts" ? `conflicts-${j.orgId}`
    : j.name === "exposure-scan" ? `exposure-${j.sourceId}` : j.name === "watch" ? `watch-${j.sourceId}` : undefined;

export class BullKnowledgeQueue implements KnowledgeQueue {
  private queue: Queue;
  private worker: Worker | null = null;
  private conns: Redis[] = [];
  constructor(o: { redisUrl: string; queueConn?: Redis; run: JobRunner; worker: boolean; prefix?: string; concurrency?: number; log?: { warn: (o: object, m: string) => void } }) {
    const conn = () => { const r = new Redis(o.redisUrl, { maxRetriesPerRequest: null }); this.conns.push(r); return r; };
    const prefix = o.prefix ?? bullPrefix();
    this.queue = new Queue("knowledge", { connection: (o.queueConn ?? conn()) as never, prefix, defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: 200, removeOnFail: 500 } });
    if (o.worker) {
      this.worker = new Worker("knowledge", async (job) => o.run(job.data as KnowledgeJob), { connection: conn() as never, prefix, concurrency: o.concurrency ?? 2 });
      this.worker.on("failed", (job, err) => o.log?.warn({ err: String(err), job: job?.name }, "knowledge job failed"));
      void this.queue.upsertJobScheduler("sync-all", { every: SYNC_EVERY_MS }, { name: "sync-all", data: { name: "sync-all" } })
        .catch((err: unknown) => o.log?.warn({ err: String(err) }, "knowledge scheduler failed"));
    }
  }
  async add(job: KnowledgeJob) {
    const id = jobId(job);
    // Finished jobs keep their id for a while; drop it so the same source can sync again.
    if (id) {
      const prev = await this.queue.getJob(id);
      if (prev && (await prev.isCompleted() || await prev.isFailed())) await prev.remove().catch(() => {});
    }
    await this.queue.add(job.name, job, id ? { jobId: id } : {});
  }
  /** Waits until nothing is waiting or active (tests). */
  async drain(timeoutMs = 10_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      // (The repeating sync-all scheduler always keeps one delayed job.)
      const c = await this.queue.getJobCounts("waiting", "active", "prioritized");
      if (!c.waiting && !c.active && !c.prioritized) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("knowledge queue did not drain");
  }
  async close() {
    await this.worker?.close();
    await this.queue.close();
    for (const c of this.conns) c.disconnect();
  }
}
