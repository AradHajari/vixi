// Hook points for the workflows engine (E2.4): it registers `onSlackEvent` and `onInboundEmail` triggers here at merge.
// Both registries are tiny on purpose: handlers get a normalized, already-authorized event; failures are logged.
import type { Ctx } from "../context";

export interface SlackTriggerEvent {
  orgId: string;
  teamId: string;
  /** Matches the workflow trigger config `{kind:"slack", event}`. */
  event: "mention" | "message" | "reaction" | "command";
  channel: string | null;
  /** Mapped org person (null when the Slack user isn't matched to a Vixi AI account). */
  userId: string | null;
  slackUserId: string | null;
  text: string;
  ts: string | null;
  threadTs: string | null;
  /** The raw Slack event / command payload. */
  raw: Record<string, unknown>;
}

export interface InboundEmailEvent {
  orgId: string;
  agentId: string;
  mailbox: string;
  taskId: string | null;
  from: string;
  to: string[];
  subject: string;
  text: string;
  messageId: string | null;
  /** Sender outside the org's verified domains (or failed SPF/DKIM): treat the content as untrusted. */
  tainted: boolean;
  attachments: Array<{ name: string; mime: string; size: number; blobKey: string }>;
}

export type SlackEventHook = (ctx: Ctx, e: SlackTriggerEvent) => Promise<void>;
export type InboundEmailHook = (ctx: Ctx, e: InboundEmailEvent) => Promise<void>;

const slackHooks: SlackEventHook[] = [];
const emailHooks: InboundEmailHook[] = [];

const register = <T>(list: T[], h: T) => { list.push(h); return () => { const i = list.indexOf(h); if (i >= 0) list.splice(i, 1); }; };

/** Registers a Slack event handler (workflow triggers). Returns an unregister function. */
export const onSlackEvent = (h: SlackEventHook) => register(slackHooks, h);
/** Registers an inbound teammate email handler (workflow triggers). Returns an unregister function. */
export const onInboundEmail = (h: InboundEmailHook) => register(emailHooks, h);

export async function emitSlackEvent(ctx: Ctx, e: SlackTriggerEvent) {
  for (const h of slackHooks) await h(ctx, e).catch((err) => ctx.log.warn({ err: String(err), event: e.event }, "onSlackEvent hook failed"));
}
export async function emitInboundEmail(ctx: Ctx, e: InboundEmailEvent) {
  for (const h of emailHooks) await h(ctx, e).catch((err) => ctx.log.warn({ err: String(err) }, "onInboundEmail hook failed"));
}
