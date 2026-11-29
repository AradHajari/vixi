// "Vixi AI for Work" Google Chat app wiring (E3.7): deps (fetch, Chat API client, token verifier, the `gchat` queue), the
// notify hook (approval cards, digests) and the task listener (teammate replies in threads).
import type { Ctx } from "../../context";
import { onTaskFinished } from "../../services/agents";
import { addSlackHook } from "../../services/notify";
import { GoogleChatAuth } from "../chat/jwt";
import { BullChatQueue, type ChatQueue, InlineChatQueue } from "../chat/queue";
import { GChatApi, parseServiceAccount } from "./api";
import { gchatConfigured, setGChatDeps } from "./deps";
import { replyInChat, runGChatJob } from "./events";
import { gchatNotifyHook } from "./notify";
import { bullPrefix } from "../../lib/redis";

export { gchatRoutes } from "./routes";
export { gdeps } from "./deps";

let refs = 0;
let unregister: Array<() => void> = [];

export function initGChat(ctx: Ctx, o: { jobs: boolean; queue?: ChatQueue; fetch?: typeof fetch }): () => Promise<void> {
  const f = o.fetch ?? ctx.fetch;
  const run = (job: Parameters<typeof runGChatJob>[1]) => runGChatJob(ctx, job);
  const queue = o.queue ?? (o.jobs || ctx.env.CHAT_WORK_QUEUE === "bullmq"
    ? new BullChatQueue({ name: "gchat", redisUrl: ctx.env.REDIS_URL, queueConn: ctx.bullRedis?.(), run, worker: o.jobs, prefix: bullPrefix(), log: ctx.log })
    : new InlineChatQueue(run, ctx.log));
  const on = gchatConfigured(ctx);
  const now = () => ctx.clock.now();
  setGChatDeps(ctx, {
    fetch: f, queue,
    api: on ? new GChatApi({ sa: parseServiceAccount(ctx.env.GCHAT_SERVICE_ACCOUNT_JSON)!, fetch: f, now }) : null,
    auth: on ? new GoogleChatAuth({ projectNumber: ctx.env.GCHAT_PROJECT_NUMBER!, fetch: f, now }) : null,
  });
  if (refs++ === 0) unregister = [addSlackHook((c, m) => gchatNotifyHook(c, m)), onTaskFinished((c, t) => replyInChat(c, t))];
  return async () => {
    await queue.close();
    if (--refs === 0) { for (const u of unregister) u(); unregister = []; }
  };
}
