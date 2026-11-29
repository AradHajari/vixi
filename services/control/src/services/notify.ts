// Vixi AI for Work notifications: email (EmailTransport.sendNotice), the realtime user channel (edge → open apps), and
// a push hook. There is no push service in control yet: setPushSender() lets one be plugged in (mobile E3.5), and a
// Slack hook (E3.1) can register the same way for digests and approvals.
import { eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { users } from "../db/schema";
import type { NoticeEmail } from "./email";

export interface PushMessage { userId: string; title: string; body: string; url: string; kind: string; data?: Record<string, unknown>;
  /** Only these devices (the ones the person is at: notify-prefs.ts attendedDevices). Omitted = every device. */
  deviceIds?: string[] }
export type PushSender = (ctx: Ctx, m: PushMessage) => Promise<void>;
export type SlackHook = (ctx: Ctx, m: { userId: string; kind: string; subject?: string; text: string; url?: string; data?: Record<string, unknown> }) => Promise<void>;

let pushSender: PushSender | null = null;
const slackHooks: SlackHook[] = [];
/** Plugs in a push provider (APNs/FCM/Expo). null = none (the default). */
export function setPushSender(s: PushSender | null) { pushSender = s; }
/** Slack delivery for digests/notices (E3.1). Returns an unregister function. */
export function addSlackHook(h: SlackHook) { slackHooks.push(h); return () => { const i = slackHooks.indexOf(h); if (i >= 0) slackHooks.splice(i, 1); }; }

export const workUrl = (ctx: Ctx, path: string) => `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/${path.replace(/^\//, "")}`;

/** `email: false` skips the email (e.g. "Your Vixi is ready" while the app is open); default true. */
export interface Notice extends NoticeEmail { push?: boolean; slack?: boolean; email?: boolean; data?: Record<string, unknown> }

/** Email + push (+ Slack when asked) for one person. Failures are logged, never thrown. */
export async function notifyUser(ctx: Ctx, userId: string, n: Notice): Promise<{ email: boolean; push: boolean; slack: number }> {
  const out = { email: false, push: false, slack: 0 };
  const [u] = await ctx.db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
  if (!u || u.kind !== "person") return out;
  try {
    if (n.email === false) { /* caller asked for push only */ }
    else if (ctx.email.sendNotice) { await ctx.email.sendNotice(u.email, { kind: n.kind, subject: n.subject, text: n.text, url: n.url }); out.email = true; }
    else ctx.log.info({ kind: n.kind }, "notice not emailed: transport has no sendNotice");
  } catch (err) { ctx.log.warn({ err: String(err), kind: n.kind }, "notice email failed"); }
  if (n.push !== false && pushSender) {
    try { await pushSender(ctx, { userId, title: n.subject, body: n.text.slice(0, 180), url: n.url ?? workUrl(ctx, ""), kind: n.kind, data: n.data }); out.push = true; }
    catch (err) { ctx.log.warn({ err: String(err), kind: n.kind }, "push failed"); }
  }
  if (n.slack) {
    for (const h of slackHooks) {
      try { await h(ctx, { userId, kind: n.kind, subject: n.subject, text: n.text, url: n.url, data: n.data }); out.slack++; } catch (err) { ctx.log.warn({ err: String(err) }, "slack hook failed"); }
    }
  }
  return out;
}
