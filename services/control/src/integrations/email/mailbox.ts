// Teammate mailboxes (E3.2): `<agent>.<org>@<AGENT_EMAIL_DOMAIN>` (agents.mailbox). Outbound mail is sent as the teammate
// through a MailSender: Resend when RESEND_API_KEY is set (same API and key as the email-resend branch's
// ResendTransport), otherwise a log-only sender. Threading uses Message-ID / In-Reply-To / References and Reply-To
// the mailbox, so replies come back through the inbound webhook to the same teammate.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { orgs } from "../../db/schema";
import { AGENT_EMAIL_DOMAIN } from "../../lib/org";
import { upstream } from "../../lib/errors";
import type { AgentRow } from "../../services/agents";
import { writeAudit } from "../../services/audit";
import { verifiedDomains } from "../../services/policy";

export const RESEND_URL = "https://api.resend.com/emails";
export const MAX_RECIPIENTS = 20;

export interface OutboundMail {
  from: string; to: string[]; cc?: string[]; subject: string; text: string; html?: string; replyTo?: string;
  headers?: Record<string, string>; attachments?: Array<{ filename: string; content: string /* base64 */; contentType?: string }>;
}
export interface MailSender { readonly name: string; send(m: OutboundMail): Promise<{ id: string }> }

const mask = (to: string) => { const [l, d] = to.split("@"); return `${(l ?? "").slice(0, 2)}***@${d ?? ""}`; };

export class LogMailSender implements MailSender {
  readonly name = "log";
  constructor(private log: { info: (o: object, m: string) => void }) {}
  async send(m: OutboundMail) {
    this.log.info({ to: m.to.map(mask), transport: this.name }, "teammate email not sent (no email provider configured; body not logged)");
    return { id: `log-${randomUUID()}` };
  }
}

export class MemoryMailSender implements MailSender {
  readonly name = "memory";
  sent: OutboundMail[] = [];
  async send(m: OutboundMail) { this.sent.push(m); return { id: `mem-${this.sent.length}` }; }
}

/** Resend `POST /emails` with a per-message from, reply_to and custom headers. Never logs the key or body. */
export class ResendMailSender implements MailSender {
  readonly name = "resend";
  constructor(private o: { apiKey: string; fetch: typeof fetch; log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }; timeoutMs?: number }) {}
  async send(m: OutboundMail) {
    let res: Response;
    try {
      res = await this.o.fetch(RESEND_URL, {
        method: "POST", headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: m.from, to: m.to, ...(m.cc?.length ? { cc: m.cc } : {}), subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}),
          ...(m.replyTo ? { reply_to: m.replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}),
          ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content, ...(a.contentType ? { content_type: a.contentType } : {}) })) } : {}),
        }),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
      });
    } catch {
      this.o.log.warn({ to: m.to.map(mask), transport: this.name }, "teammate email send failed");
      throw upstream("Couldn't reach the email service; try again");
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; name?: string };
    if (!res.ok) {
      this.o.log.warn({ to: m.to.map(mask), transport: this.name, status: res.status, error: body.name }, "teammate email rejected");
      throw upstream(res.status === 429 ? "Too many emails right now; try again in a minute" : "Couldn't send the email; try again");
    }
    return { id: body.id ?? "" };
  }
}

const registry = new WeakMap<object, MailSender>();
export function setMailSender(ctx: Ctx, s: MailSender) { registry.set(ctx, s); }
export function mailSender(ctx: Ctx): MailSender {
  let s = registry.get(ctx);
  if (!s) {
    s = ctx.env.RESEND_API_KEY ? new ResendMailSender({ apiKey: ctx.env.RESEND_API_KEY, fetch: ctx.fetch, log: ctx.log }) : new LogMailSender(ctx.log);
    registry.set(ctx, s);
  }
  return s;
}

export const newMessageId = () => `<${randomUUID()}@${AGENT_EMAIL_DOMAIN}>`;
const headerSafe = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const ADDR = /^[^\s@<>"(),;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export interface TeammateMail { to: string[]; cc?: string[]; subject: string; text: string; html?: string; inReplyTo?: string | null; references?: string[]; actor: string }

/** Sends as the teammate: From "<Name> (<Org>)" <mailbox>, Reply-To the mailbox, threading headers. */
export async function sendAsTeammate(ctx: Ctx, a: AgentRow, m: TeammateMail): Promise<{ id: string; messageId: string }> {
  if (!a.mailbox) throw new Error("teammate has no mailbox");
  const to = [...new Set(m.to.map((x) => x.trim().toLowerCase()))].filter((x) => ADDR.test(x)).slice(0, MAX_RECIPIENTS);
  if (!to.length) throw new Error("no valid recipients");
  const cc = [...new Set((m.cc ?? []).map((x) => x.trim().toLowerCase()))].filter((x) => ADDR.test(x) && !to.includes(x)).slice(0, Math.max(0, MAX_RECIPIENTS - to.length));
  const [o] = await ctx.db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, a.orgId));
  const display = headerSafe(`${a.name}${o ? ` (${o.name})` : ""}`).replace(/"/g, "'");
  const messageId = newMessageId();
  const headers: Record<string, string> = { "Message-ID": messageId };
  const inReplyTo = m.inReplyTo ? headerSafe(m.inReplyTo) : null;
  if (inReplyTo) headers["In-Reply-To"] = inReplyTo;
  const refs = [...(m.references ?? []).map(headerSafe), ...(inReplyTo ? [inReplyTo] : [])].filter(Boolean);
  if (refs.length) headers.References = [...new Set(refs)].slice(-20).join(" ");
  const subject = headerSafe(inReplyTo && !/^re:/i.test(m.subject) ? `Re: ${m.subject}` : m.subject).slice(0, 300);
  const r = await mailSender(ctx).send({ from: `"${display}" <${a.mailbox}>`, to, ...(cc.length ? { cc } : {}), subject, text: m.text, html: m.html, replyTo: a.mailbox, headers });
  const domains = await verifiedDomains(ctx, a.orgId);
  const external = [...to, ...cc].filter((x) => !domains.includes(x.split("@")[1]!)).length;
  await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor: m.actor, action: "agent.mail.send", target: a.userId, meta: { recipients: to.length + cc.length, external, messageId, inReplyTo, provider: mailSender(ctx).name } });
  return { id: r.id, messageId };
}
