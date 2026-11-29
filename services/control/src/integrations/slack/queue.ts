// BullMQ queue `slack`: every verified Events API callback, slash command and button click is acked at once and
// processed here (Slack wants an answer within 3 s). InlineSlackQueue runs jobs in the background in-process (tests,
// dev, replicas without a worker); `idle()` waits for them.
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { bullPrefix } from "../../lib/redis";

export type SlackJob =
  | { kind: "event"; teamId: string; body: Record<string, unknown> }
  | { kind: "command"; teamId: string; body: Record<string, string> }
  | { kind: "interaction"; teamId: string; body: Record<string, unknown> };

export type SlackRunner = (job: SlackJob) => Promise<unknown>;

export interface SlackQueue {
  add(job: SlackJob): Promise<void>;
  idle(): Promise<void>;
  close(): Promise<void>;
}

type Log = { warn: (o: object, m: string) => void };

export class InlineSlackQueue implements SlackQueue {
  private inflight = new Set<Promise<unknown>>();
  readonly ran: SlackJob[] = [];
  constructor(private run: SlackRunner, private log?: Log) {}
  async add(job: SlackJob) {
    this.ran.push(job);
    const p = this.run(job).catch((err) => this.log?.warn({ err: String(err), job: job.kind }, "slack job failed"));
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }
  async idle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }
  async close() { await this.idle(); }
}

export class BullSlackQueue implements SlackQueue {
  private queue: Queue;
  private worker: Worker | null = null;
  private conns: Redis[] = [];
  constructor(o: { redisUrl: string; queueConn?: Redis; run: SlackRunner; worker: boolean; prefix?: string; concurrency?: number; log?: Log }) {
    const conn = () => { const r = new Redis(o.redisUrl, { maxRetriesPerRequest: null }); this.conns.push(r); return r; };
    const prefix = o.prefix ?? bullPrefix();
    // Retries would re-post answers; handlers are best-effort and report failures to the user instead.
    this.queue = new Queue("slack", { connection: (o.queueConn ?? conn()) as never, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: 500, removeOnFail: 500 } });
    if (o.worker) {
      this.worker = new Worker("slack", async (job) => o.run(job.data as SlackJob), { connection: conn() as never, prefix, concurrency: o.concurrency ?? 4 });
      this.worker.on("failed", (job, err) => o.log?.warn({ err: String(err), job: job?.name }, "slack job failed"));
    }
  }
  async add(job: SlackJob) { await this.queue.add(job.kind, job); }
  async idle() {
    for (let i = 0; i < 400; i++) {
      const c = await this.queue.getJobCounts("waiting", "active", "prioritized", "delayed");
      if (!c.waiting && !c.active && !c.prioritized && !c.delayed) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  async close() {
    await this.worker?.close();
    await this.queue.close();
    for (const c of this.conns) c.disconnect();
  }
}
