// Email transport for magic-link codes. Resend (G-7) when RESEND_API_KEY is set, otherwise LogTransport, which records
// that a code was sent but never logs or stores the code itself.
import type { FastifyBaseLogger } from "fastify";
import type { Env } from "../env";
import { upstream } from "../lib/errors";

export interface EmailTransport {
  readonly name: string;
  sendMagicCode(to: string, code: string): Promise<void>;
  /** Vixi AI for Work invite with an accept link (/app/work/join?token=…). */
  sendInvite(to: string, invite: InviteEmail): Promise<void>;
  /** Vixi AI for Work notices (approvals, teammate reports, digests, budget alerts). Optional: transports without it log. */
  sendNotice?(to: string, notice: NoticeEmail): Promise<void>;
}

export interface NoticeEmail { kind: string; subject: string; text: string; url?: string; /** Providers that support it dedupe retried sends (workflow steps). */ idempotencyKey?: string }

export interface InviteEmail { orgName: string; inviterName: string; url: string }

type Log = Pick<FastifyBaseLogger, "info" | "warn">;

/** `ab***@example.com`: enough to correlate, not enough to harvest addresses from logs. */
export const maskEmail = (to: string) => {
  const [local, domain] = to.split("@");
  return `${(local ?? "").slice(0, 2)}***@${domain ?? ""}`;
};

export class LogTransport implements EmailTransport {
  readonly name = "log";
  constructor(private log: Pick<FastifyBaseLogger, "info">) {}
  async sendMagicCode(to: string, _code: string): Promise<void> {
    this.log.info({ to: maskEmail(to), transport: this.name }, "magic code issued (no email provider configured; code not logged)");
  }
  async sendInvite(to: string, invite: InviteEmail): Promise<void> {
    this.log.info({ to: maskEmail(to), org: invite.orgName, transport: this.name }, "org invite issued (no email provider configured; link not logged)");
  }
  async sendNotice(to: string, notice: NoticeEmail): Promise<void> {
    this.log.info({ to: maskEmail(to), kind: notice.kind, transport: this.name }, "notice issued (no email provider configured; body not logged)");
  }
}

/** Test transport: keeps the last code per address in memory. */
export class MemoryTransport implements EmailTransport {
  readonly name = "memory";
  sent = new Map<string, string>();
  invites = new Map<string, InviteEmail>();
  notices: Array<NoticeEmail & { to: string }> = [];
  async sendMagicCode(to: string, code: string) { this.sent.set(to, code); }
  async sendInvite(to: string, invite: InviteEmail) { this.invites.set(to, invite); }
  async sendNotice(to: string, notice: NoticeEmail) { this.notices.push({ to, ...notice }); }
}

/** `203.0.113.x` / `2001:db8:abcd::`: enough to recognise your own network, not a full address in an inbox. */
export function coarseIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.x`;
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(":")) return null;
  return `${ip.split(":").slice(0, 3).filter(Boolean).join(":")}::`;
}

export interface SecurityEvent {
  /** NoticeEmail.kind suffix: new_sign_in, device_paired, password_changed, password_set, passkey_added, passkey_removed. */
  kind: string; subject: string;
  /** One plain sentence saying what happened. Never a secret (no codes, tokens or passwords). */
  what: string;
  device?: string | null; ip?: string | null;
}

/**
 * Tells the account owner about a security-relevant change (short plain text: what, device, time, approximate IP).
 * Fire-and-forget: it never throws and never delays or blocks the action it reports.
 */
export function notifySecurity(
  ctx: { email: EmailTransport; clock: { now(): number }; env: Pick<Env, "HERMES_WEB_URL">; log: Pick<FastifyBaseLogger, "warn"> },
  user: { email: string; kind?: string }, e: SecurityEvent,
): void {
  if ((user.kind ?? "person") !== "person" || user.email.endsWith("@deleted.invalid") || !ctx.email.sendNotice) return;
  const ip = coarseIp(e.ip);
  const text = [
    e.what, "",
    ...(e.device ? [`Device: ${e.device}`] : []),
    `Time: ${new Date(ctx.clock.now()).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    ...(ip ? [`Approximate IP address: ${ip}`] : []),
    "", "If this was you, there is nothing to do. If it wasn't, open Settings in Vixi AI, sign out everywhere and change your password.",
  ].join("\n");
  try {
    void ctx.email.sendNotice(user.email, { kind: `security_${e.kind}`, subject: e.subject, text, url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/settings` })
      .catch((err) => ctx.log.warn({ err: String(err), kind: e.kind }, "security notice failed"));
  } catch (err) { ctx.log.warn({ err: String(err), kind: e.kind }, "security notice failed"); }
}

export interface EmailMessage { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Sign-in email: the 6-digit code (what the apps ask for) plus a link back to the sign-in page. */
export function magicCodeEmail(code: string, webUrl: string, ttlMinutes = 10): EmailMessage {
  const link = `${webUrl.replace(/\/+$/, "")}/signin`;
  const subject = `Your Vixi AI sign-in code: ${code}`;
  const text = [
    `Your Vixi AI sign-in code is ${code}`,
    "",
    `Enter it in the app or at ${link} to finish signing in. It expires in ${ttlMinutes} minutes and works once.`,
    "",
    "If you didn't ask for this, you can ignore this email; nobody can sign in without the code.",
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a">
<div style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px">
<p style="margin:0 0 16px;font-size:16px">Your Vixi AI sign-in code is</p>
<p style="margin:0 0 24px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace">${esc(code)}</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5">Enter it in the app or at <a href="${esc(link)}" style="color:#1a1a1a">${esc(link)}</a> to finish signing in. It expires in ${ttlMinutes} minutes and works once.</p>
<p style="margin:0;font-size:12px;color:#6b6b6b;line-height:1.5">If you didn't ask for this, you can ignore this email; nobody can sign in without the code.</p>
</div></body></html>`;
  return { subject, text, html };
}

/** RFC 2606 / 6761 names never receive mail; staging E2E uses them (hermes.test, example.com). */
const RESERVED = /(\.|^)(test|example|invalid|localhost)$|(^|\.)example\.(com|net|org)$/i;
export const isReservedDomain = (to: string) => RESERVED.test(to.split("@")[1] ?? "");

export interface ResendOptions {
  apiKey: string;
  from: string;
  replyTo?: string;
  webUrl: string;
  log: Log;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export const RESEND_URL = "https://api.resend.com/emails";

export class ResendTransport implements EmailTransport {
  readonly name = "resend";
  private fetch: typeof fetch;
  private timeoutMs: number;
  constructor(private o: ResendOptions) {
    this.fetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.timeoutMs = o.timeoutMs ?? 10_000;
  }

  async sendMagicCode(to: string, code: string): Promise<void> {
    if (isReservedDomain(to)) {
      this.o.log.info({ to: maskEmail(to), transport: this.name }, "magic code issued to a reserved test domain; not sent (code not logged)");
      return;
    }
    await this.send(to, magicCodeEmail(code, this.o.webUrl), "magic_code");
  }

  async sendInvite(to: string, invite: InviteEmail): Promise<void> {
    if (isReservedDomain(to)) {
      this.o.log.info({ to: maskEmail(to), transport: this.name }, "org invite issued to a reserved test domain; not sent (link not logged)");
      return;
    }
    const subject = `${invite.inviterName} invited you to ${invite.orgName} on Vixi AI`;
    const text = [
      `${invite.inviterName} invited you to join ${invite.orgName} on Vixi AI.`,
      "",
      `Accept the invite: ${invite.url}`,
      "",
      "If you weren't expecting this, you can ignore this email.",
    ].join("\n");
    const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a"><div style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px"><p style="margin:0 0 16px;font-size:16px">${esc(invite.inviterName)} invited you to join <b>${esc(invite.orgName)}</b> on Vixi AI.</p><p style="margin:0 0 16px;font-size:14px"><a href="${esc(invite.url)}" style="color:#1a1a1a">Accept the invite</a></p><p style="margin:0;font-size:12px;color:#6b6b6b">If you weren't expecting this, you can ignore this email.</p></div></body></html>`;
    await this.send(to, { subject, text, html }, "org_invite");
  }

  async sendNotice(to: string, notice: NoticeEmail): Promise<void> {
    if (isReservedDomain(to)) {
      this.o.log.info({ to: maskEmail(to), kind: notice.kind, transport: this.name }, "notice issued to a reserved test domain; not sent (body not logged)");
      return;
    }
    const text = notice.url ? `${notice.text}\n\n${notice.url}` : notice.text;
    const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a"><div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px"><p style="margin:0 0 16px;font-size:14px;line-height:1.5;white-space:pre-wrap">${esc(notice.text)}</p>${notice.url ? `<p style="margin:0;font-size:14px"><a href="${esc(notice.url)}" style="color:#1a1a1a">Open in Vixi AI</a></p>` : ""}</div></body></html>`;
    await this.send(to, { subject: notice.subject, text, html }, `notice:${notice.kind}`, notice.idempotencyKey);
  }

  /** Throws a 502 upstream_error on any failure. Never logs the API key or the message body. */
  async send(to: string, msg: EmailMessage, kind: string, idempotencyKey?: string): Promise<string> {
    const log = { to: maskEmail(to), transport: this.name, kind };
    let res: Response;
    try {
      res = await this.fetch(RESEND_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json", ...(idempotencyKey ? { "idempotency-key": idempotencyKey.slice(0, 256) } : {}) },
        body: JSON.stringify({
          from: this.o.from, to: [to], subject: msg.subject, text: msg.text, html: msg.html,
          ...(this.o.replyTo ? { reply_to: this.o.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      this.o.log.warn({ ...log, error: timeout ? "timeout" : err instanceof Error ? err.name : "unknown" }, "email send failed");
      throw upstream(timeout ? "The email service timed out; try again" : "Couldn't reach the email service; try again");
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; name?: string; message?: string };
    if (!res.ok) {
      this.o.log.warn({ ...log, status: res.status, error: body.name, detail: body.message?.slice(0, 200) }, "email send rejected");
      throw upstream(res.status === 429 ? "Too many emails right now; try again in a minute" : "Couldn't send the email; try again");
    }
    this.o.log.info({ ...log, id: body.id }, "email sent");
    return body.id ?? "";
  }
}

/** Resend when RESEND_API_KEY is set, else LogTransport. */
export function makeEmailTransport(env: Pick<Env, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO" | "HERMES_WEB_URL">, log: Log, f?: typeof fetch): EmailTransport {
  if (!env.RESEND_API_KEY) return new LogTransport(log);
  return new ResendTransport({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, replyTo: env.EMAIL_REPLY_TO, webUrl: env.HERMES_WEB_URL, log, fetch: f });
}
