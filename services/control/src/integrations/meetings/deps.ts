// Per-ctx dependencies of the meeting teammate: the bot provider (Recall.ai unless replaced), how to tell whether a
// person connected a tracker / CRM, and their Google Calendar token (auto-join). Tests replace any of them.
import type { Ctx } from "../../context";
import { dbTokenSource } from "../../services/workflows/gateway";
import type { MeetingBotProvider } from "./provider";
import { RecallProvider } from "./provider";

export interface MeetingDeps {
  provider: MeetingBotProvider | null;
  /** Whether `userId` has `connectionId` (linear, atlassian, asana, hubspot, salesforce) connected. */
  connected(userId: string, connectionId: string): Promise<boolean>;
  /** A Google Calendar access token for `userId`, or null. */
  calendarToken(userId: string): Promise<string | null>;
}

const registry = new WeakMap<object, MeetingDeps>();
export function defaultMeetingDeps(ctx: Ctx): MeetingDeps {
  const tokens = dbTokenSource(ctx);
  return {
    provider: ctx.env.RECALL_API_KEY
      ? new RecallProvider({ baseUrl: ctx.env.RECALL_API_BASE_URL, apiKey: ctx.env.RECALL_API_KEY, webhookSecret: ctx.env.RECALL_WEBHOOK_SECRET ?? null, fetch: ctx.fetch })
      : null,
    connected: async (userId, connectionId) => !!(await tokens.user(userId, connectionId).catch(() => null)),
    calendarToken: async (userId) => (await tokens.user(userId, "google").catch(() => null))?.access_token ?? null,
  };
}
export function setMeetingDeps(ctx: Ctx, d: Partial<MeetingDeps>) { registry.set(ctx, { ...mdeps(ctx), ...d }); }
export function mdeps(ctx: Ctx): MeetingDeps {
  let d = registry.get(ctx);
  if (!d) { d = defaultMeetingDeps(ctx); registry.set(ctx, d); }
  return d;
}
