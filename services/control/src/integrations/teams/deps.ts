// Per-ctx dependencies of the Teams app (fetch, work queue, Bot Connector client, token verifier).
import type { Ctx } from "../../context";
import type { BotFrameworkAuth } from "../chat/jwt";
import type { ChatQueue } from "../chat/queue";
import type { TeamsApi } from "./api";

export interface TeamsDeps { fetch: typeof fetch; queue: ChatQueue; api: TeamsApi | null; auth: BotFrameworkAuth | null }
const registry = new WeakMap<object, TeamsDeps>();
export function setTeamsDeps(ctx: Ctx, d: TeamsDeps) { registry.set(ctx, d); }
export function tdeps(ctx: Ctx): TeamsDeps {
  const d = registry.get(ctx);
  if (!d) throw new Error("teams integration not initialised");
  return d;
}
export const teamsConfigured = (ctx: Ctx) => !!(ctx.env.TEAMS_APP_ID && ctx.env.TEAMS_APP_PASSWORD);
