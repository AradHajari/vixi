// Work queues for the Teams and Google Chat apps (same pattern as the Slack app's `slack` queue): a verified callback
// is acked at once and its job runs here. Inline (tests, dev, replicas without a worker) or BullMQ (`teams` / `gchat`).
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { bullPrefix } from "../../lib/redis";

export interface ChatJob { kind: string; body: Record<string, unknown> }
export type ChatRunner = (job: ChatJob) => Promise<unknown>;
export interface ChatQueue { add(job: ChatJob): Promise<void>; idle(): Promise<void>; close(): Promise<void> }
type Log = { warn: (o: object, m: string) => void };

export class InlineChatQueue implements ChatQueue {
  private inflight = new Set<Promise<unknown>>();
  constructor(private run: ChatRunner, private log?: Log) {}
  async add(job: ChatJob) {
    const p = this.run(job).catch((err) => this.log?.warn({ err: String(err), job: job.kind }, "chat job failed"));
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }
  async idle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }
  async close() { await this.idle(); }
}

export class BullChatQueue implements ChatQueue {
  private queue: Queue;
  private worker: Worker | null = null;
  private conns: Redis[] = [];
  constructor(o: { name: string; redisUrl: string; queueConn?: Redis; run: ChatRunner; worker: boolean; prefix?: string; log?: Log }) {
    const conn = () => { const r = new Redis(o.redisUrl, { maxRetriesPerRequest: null }); this.conns.push(r); return r; };
    const prefix = o.prefix ?? bullPrefix();
    // No retries: a retried job would post the answer twice.
    this.queue = new Queue(o.name, { connection: (o.queueConn ?? conn()) as never, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: 500, removeOnFail: 500 } });
    if (o.worker) {
      this.worker = new Worker(o.name, async (job) => o.run(job.data as ChatJob), { connection: conn() as never, prefix, concurrency: 4 });
      this.worker.on("failed", (job, err) => o.log?.warn({ err: String(err), job: job?.name }, "chat job failed"));
    }
  }
  async add(job: ChatJob) { await this.queue.add(job.kind, job); }
  async idle() {
    for (let i = 0; i < 400; i++) {
      const c = await this.queue.getJobCounts("waiting", "active", "prioritized", "delayed");
      if (!c.waiting && !c.active && !c.prioritized && !c.delayed) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  async close() { await this.worker?.close(); await this.queue.close(); for (const c of this.conns) c.disconnect(); }
}
