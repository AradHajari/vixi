// "Vixi AI for Work" Microsoft Teams app wiring (E3.7): deps (fetch, Bot Connector client, token verifier, the `teams`
// queue), the notify hook (approval cards, digests) and the task listener (teammate replies in threads). Platform hooks
// are process-wide, so they're registered once (ref-counted) and act on the ctx they're called with.
import type { Ctx } from "../../context";
import { onTaskFinished } from "../../services/agents";
import { addSlackHook } from "../../services/notify";
import { BotFrameworkAuth } from "../chat/jwt";
import { BullChatQueue, type ChatQueue, InlineChatQueue } from "../chat/queue";
import { TeamsApi } from "./api";
import { setTeamsDeps, teamsConfigured } from "./deps";
import { replyInTeams, runTeamsJob } from "./events";
import { teamsNotifyHook } from "./notify";
import { bullPrefix } from "../../lib/redis";

export { teamsRoutes } from "./routes";
export { tdeps } from "./deps";

let refs = 0;
let unregister: Array<() => void> = [];

export function initTeams(ctx: Ctx, o: { jobs: boolean; queue?: ChatQueue; fetch?: typeof fetch }): () => Promise<void> {
  const f = o.fetch ?? ctx.fetch;
  const run = (job: Parameters<typeof runTeamsJob>[1]) => runTeamsJob(ctx, job);
  const queue = o.queue ?? (o.jobs || ctx.env.CHAT_WORK_QUEUE === "bullmq"
    ? new BullChatQueue({ name: "teams", redisUrl: ctx.env.REDIS_URL, queueConn: ctx.bullRedis?.(), run, worker: o.jobs, prefix: bullPrefix(), log: ctx.log })
    : new InlineChatQueue(run, ctx.log));
  const on = teamsConfigured(ctx);
  const now = () => ctx.clock.now();
  setTeamsDeps(ctx, {
    fetch: f, queue,
    api: on ? new TeamsApi({ appId: ctx.env.TEAMS_APP_ID!, password: ctx.env.TEAMS_APP_PASSWORD!, tenantId: ctx.env.TEAMS_APP_TENANT_ID ?? null, fetch: f, now }) : null,
    auth: on ? new BotFrameworkAuth({ appId: ctx.env.TEAMS_APP_ID!, fetch: f, now }) : null,
  });
  if (refs++ === 0) unregister = [addSlackHook((c, m) => teamsNotifyHook(c, m)), onTaskFinished((c, t) => replyInTeams(c, t))];
  return async () => {
    await queue.close();
    if (--refs === 0) { for (const u of unregister) u(); unregister = []; }
  };
}
