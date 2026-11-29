// "Vixi AI for Work" Slack app wiring (E3.1): deps (fetch + the `slack` queue), the notify hook (approval DMs, digests)
// and the task listener (teammate replies in threads). The platform hooks are process-wide, so they're registered once
// (ref-counted) and always act on the ctx they're called with.
import type { Ctx } from "../../context";
import { onTaskFinished } from "../../services/agents";
import { addSlackHook } from "../../services/notify";
import { runSlackJob } from "./events";
import { slackNotifyHook } from "./notify";
import { BullSlackQueue, InlineSlackQueue, type SlackQueue } from "./queue";
import { setSlackDeps } from "./store";
import { replyInThread } from "./teammates";
import { bullPrefix } from "../../lib/redis";

export { slackRoutes } from "./routes";
export { slackSender, type SlackSender } from "./notify";
export { sdeps } from "./store";

let refs = 0;
let unregister: Array<() => void> = [];

export function initSlack(ctx: Ctx, o: { jobs: boolean; queue?: SlackQueue; fetch?: typeof fetch }): () => Promise<void> {
  const run = (job: Parameters<typeof runSlackJob>[1]) => runSlackJob(ctx, job);
  const queue = o.queue ?? (o.jobs || ctx.env.SLACK_WORK_QUEUE === "bullmq"
    ? new BullSlackQueue({ redisUrl: ctx.env.REDIS_URL, queueConn: ctx.bullRedis?.(), run, worker: o.jobs, prefix: bullPrefix(), log: ctx.log })
    : new InlineSlackQueue(run, ctx.log));
  setSlackDeps(ctx, { fetch: o.fetch ?? ctx.fetch, queue });
  if (refs++ === 0) {
    unregister = [
      addSlackHook((c, m) => slackNotifyHook(c, m)),
      onTaskFinished((c, t) => replyInThread(c, t)),
    ];
  }
  return async () => {
    await queue.close();
    if (--refs === 0) { for (const u of unregister) u(); unregister = []; }
  };
}
