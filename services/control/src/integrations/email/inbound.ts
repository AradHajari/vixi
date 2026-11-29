// Inbound teammate mail (E3.2): provider adapters (Resend inbound via Svix-signed webhooks, Postmark inbound with HTTP
// Basic auth, and a generic HMAC-signed JSON form), normalized to one shape, then: resolve the teammate by recipient,
// store attachments as knowledge blobs, create an agent_tasks row (source 'email'), and call the onInboundEmail hooks.
//
// Taint: mail is trusted only when the sender's domain is one of the org's verified domains AND the message carries an
// SPF or DKIM pass. Anything else is marked `tainted` in the task input, so the runtime treats it as untrusted data.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Ctx } from "../../context";
import { bumpCounter } from "../../lib/counter";
import { agents, memberships, orgs, users } from "../../db/schema";
import { createTask, type AgentRow } from "../../services/agents";
import { writeAudit } from "../../services/audit";
import { kdeps } from "../../services/knowledge/deps";
import { orgKilled, verifiedDomains } from "../../services/policy";
import { emitInboundEmail } from "../hooks";
import { redisKey } from "../../lib/redis";

export const REPLAY_WINDOW_S = 5 * 60;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
const DEDUP_TTL_S = 7 * 86400;

export type Provider = "resend" | "postmark" | "generic";

export interface NormalizedMail {
  provider: Provider;
  providerId: string | null;
  from: { email: string; name: string | null };
  to: string[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** Lowercased header names. */
  headers: Record<string, string>;
  auth: { spf?: string; dkim?: string };
  attachments: Array<{ name: string; mime: string; content: Buffer }>;
}

// ---------------------------------------------------------------- signatures

export function detectProvider(headers: Record<string, string | string[] | undefined>, hint?: string): Provider | null {
  if (hint === "resend" || hint === "postmark" || hint === "generic") return hint;
  if (headers["svix-signature"]) return "resend";
  if (headers["x-tavix-signature"]) return "generic";
  if (typeof headers.authorization === "string" && headers.authorization.startsWith("Basic ")) return "postmark";
  return null;
}

const eqSafe = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const h1 = (headers: Record<string, string | string[] | undefined>, k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v; };

/** Svix (Resend webhooks): base64 HMAC-SHA256 of `${id}.${ts}.${body}` with the `whsec_` secret; 5-minute window. */
export function verifySvix(secret: string, headers: Record<string, string | string[] | undefined>, body: string, nowMs: number): boolean {
  const id = h1(headers, "svix-id"); const ts = h1(headers, "svix-timestamp"); const sig = h1(headers, "svix-signature");
  if (!id || !ts || !sig || !/^\d{1,12}$/.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > REPLAY_WINDOW_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return sig.split(" ").some((part) => { const [v, s] = part.split(","); return v === "v1" && !!s && eqSafe(s, expected); });
}
export function signSvix(secret: string, id: string, ts: string, body: string) {
  return `v1,${createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
}

/** Generic: `x-tavix-signature: v1=hex(HMAC-SHA256(secret, ts + "." + body))`, `x-tavix-timestamp` within 5 minutes. */
export function verifyGeneric(secret: string, headers: Record<string, string | string[] | undefined>, body: string, nowMs: number): boolean {
  const ts = h1(headers, "x-tavix-timestamp"); const sig = h1(headers, "x-tavix-signature");
  if (!ts || !sig || !/^\d{1,12}$/.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > REPLAY_WINDOW_S) return false;
  return eqSafe(sig, `v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`);
}
export const signGeneric = (secret: string, ts: string, body: string) => `v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;

/** Postmark: the webhook URL carries Basic auth; the password is the secret. */
export function verifyBasic(secret: string, headers: Record<string, string | string[] | undefined>): boolean {
  const a = h1(headers, "authorization");
  if (!a?.startsWith("Basic ")) return false;
  const [, pass = ""] = Buffer.from(a.slice(6), "base64").toString("utf8").split(/:(.*)/s);
  return eqSafe(pass, secret);
}

export function verifyInbound(provider: Provider, secret: string, headers: Record<string, string | string[] | undefined>, body: string, nowMs: number) {
  if (provider === "resend") return verifySvix(secret, headers, body, nowMs);
  if (provider === "postmark") return verifyBasic(secret, headers);
  return verifyGeneric(secret, headers, body, nowMs);
}

// ---------------------------------------------------------------- adapters

/** `"Ann Lee" <ann@x.com>` → {email, name}. */
export function parseAddress(s: string): { email: string; name: string | null } {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(s);
  if (m) return { email: m[2]!.trim().toLowerCase(), name: m[1]?.trim() || null };
  return { email: s.trim().toLowerCase(), name: null };
}
const addrList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => (typeof x === "string" ? parseAddress(x).email : typeof (x as { Email?: string; email?: string }).Email === "string" ? (x as { Email: string }).Email.toLowerCase() : String((x as { email?: string }).email ?? "").toLowerCase())).filter(Boolean);
const ids = (s: string | undefined | null) => (s ?? "").match(/<[^<>\s]+>/g) ?? [];

/**
 * SPF/DKIM verdicts from the receiving server's headers. Only the topmost Authentication-Results / Received-SPF (the
 * receiving MTA writes its own last, so it sits first; `putHeader` keeps that one) and only a pass whose domain aligns
 * with the From domain (DMARC-relaxed) counts: a message that passes for the attacker's own domain proves nothing about
 * the address it claims to be from. ARC headers are written by intermediaries and are not read.
 */
function aligned(domain: string | undefined, from: string) {
  const d = (domain ?? "").toLowerCase().replace(/^.*@/, "").replace(/[>;"\s].*$/, "");
  return !!d && (d === from || from.endsWith(`.${d}`) || d.endsWith(`.${from}`));
}
function authFrom(headers: Record<string, string>, fromDomain: string): { spf?: string; dkim?: string } {
  const out: { spf?: string; dkim?: string } = {};
  const ar = headers["authentication-results"] ?? "";
  const from = fromDomain.toLowerCase();
  for (const part of ar.split(";").slice(1)) {
    const m = /^\s*(spf|dkim)=(\w+)/i.exec(part);
    if (!m) continue;
    const kind = m[1]!.toLowerCase() as "spf" | "dkim";
    const domain = kind === "dkim" ? /header\.d=([^\s;]+)/i.exec(part)?.[1] : /smtp\.mailfrom=([^\s;]+)/i.exec(part)?.[1];
    const verdict = m[2]!.toLowerCase() === "pass" && aligned(domain, from) ? "pass" : m[2]!.toLowerCase() === "pass" ? "unaligned" : m[2]!.toLowerCase();
    if (out[kind] !== "pass") out[kind] = verdict;
  }
  const rs = headers["received-spf"] ?? "";
  if (!out.spf && /^\s*pass\b/i.test(rs)) out.spf = aligned(/(?:envelope-from|smtp\.mailfrom)=\s*"?([^\s;"]+)/i.exec(rs)?.[1], from) ? "pass" : "unaligned";
  return out;
}
const AUTH_HEADERS = new Set(["authentication-results", "received-spf"]);
/** Header map: later duplicates win, except the auth headers (the topmost one is the receiving server's). */
function putHeader(headers: Record<string, string>, name: string, value: string) {
  const k = name.toLowerCase();
  if (AUTH_HEADERS.has(k) && k in headers) return;
  headers[k] = value;
}
function finish(n: Omit<NormalizedMail, "auth" | "inReplyTo" | "references"> & { inReplyTo?: string | null; references?: string[]; auth?: { spf?: string; dkim?: string } }): NormalizedMail {
  const auth = { ...authFrom(n.headers, n.from.email.split("@")[1] ?? ""), ...(n.auth ?? {}) };
  return { ...n, auth, inReplyTo: n.inReplyTo ?? ids(n.headers["in-reply-to"])[0] ?? null, references: n.references ?? ids(n.headers.references), messageId: n.messageId ?? ids(n.headers["message-id"])[0] ?? null };
}
const b64 = (s: unknown) => (typeof s === "string" ? Buffer.from(s, "base64") : Buffer.alloc(0));

export function adaptPostmark(p: Record<string, unknown>): NormalizedMail {
  const headers: Record<string, string> = {};
  for (const h of (p.Headers as Array<{ Name: string; Value: string }> | undefined) ?? []) putHeader(headers, h.Name, h.Value);
  const fromFull = p.FromFull as { Email?: string; Name?: string } | undefined;
  const to = [...addrList(p.ToFull ?? p.To), ...addrList(p.CcFull ?? p.Cc), ...(typeof p.OriginalRecipient === "string" ? [p.OriginalRecipient.toLowerCase()] : [])];
  const mid = typeof p.MessageID === "string" && p.MessageID ? (p.MessageID.startsWith("<") ? p.MessageID : null) : null;
  return finish({
    provider: "postmark", providerId: typeof p.MessageID === "string" ? p.MessageID : null,
    from: fromFull?.Email ? { email: fromFull.Email.toLowerCase(), name: fromFull.Name || null } : parseAddress(String(p.From ?? "")),
    to: [...new Set(to)], subject: String(p.Subject ?? ""), text: String(p.TextBody ?? p.StrippedTextReply ?? ""), html: typeof p.HtmlBody === "string" ? p.HtmlBody : null,
    messageId: mid, headers,
    attachments: ((p.Attachments as Array<{ Name: string; Content: string; ContentType: string }> | undefined) ?? []).map((a) => ({ name: a.Name, mime: a.ContentType || "application/octet-stream", content: b64(a.Content) })),
  });
}

/** Resend `email.received`: the webhook carries metadata; bodies (and attachments) may need a fetch by id. */
export function adaptResend(p: Record<string, unknown>): NormalizedMail & { needsFetch: boolean } {
  const d = (p.data ?? {}) as Record<string, unknown>;
  const headers: Record<string, string> = {};
  const hs = d.headers;
  if (Array.isArray(hs)) for (const h of hs as Array<{ name: string; value: string }>) putHeader(headers, h.name, h.value);
  else if (hs && typeof hs === "object") for (const [k, v] of Object.entries(hs as Record<string, string>)) headers[k.toLowerCase()] = String(v);
  const n = finish({
    provider: "resend", providerId: typeof d.email_id === "string" ? d.email_id : null, from: parseAddress(String(d.from ?? "")),
    to: [...new Set([...addrList(d.to), ...addrList(d.cc)])], subject: String(d.subject ?? ""), text: typeof d.text === "string" ? d.text : "",
    html: typeof d.html === "string" ? d.html : null, messageId: typeof d.message_id === "string" ? d.message_id : null, headers,
    attachments: ((d.attachments as Array<{ filename: string; content_type?: string; content?: string }> | undefined) ?? []).filter((a) => a.content)
      .map((a) => ({ name: a.filename, mime: a.content_type || "application/octet-stream", content: b64(a.content) })),
  });
  return { ...n, needsFetch: typeof d.text !== "string" && typeof d.html !== "string" && !!n.providerId };
}

/** Generic JSON: {from, to[], cc?, subject, text, html?, messageId?, inReplyTo?, references?, headers?, auth?{spf,dkim}, attachments?[{name, mime, contentBase64}]} */
export function adaptGeneric(p: Record<string, unknown>): NormalizedMail {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((p.headers as Record<string, string> | undefined) ?? {})) headers[k.toLowerCase()] = String(v);
  return finish({
    provider: "generic", providerId: typeof p.id === "string" ? p.id : null, from: parseAddress(String(p.from ?? "")),
    to: [...new Set([...addrList(p.to), ...addrList(p.cc)])], subject: String(p.subject ?? ""), text: String(p.text ?? ""), html: typeof p.html === "string" ? p.html : null,
    messageId: typeof p.messageId === "string" ? p.messageId : null, inReplyTo: typeof p.inReplyTo === "string" ? p.inReplyTo : undefined,
    references: Array.isArray(p.references) ? (p.references as string[]) : undefined, headers, auth: (p.auth as { spf?: string; dkim?: string } | undefined) ?? {},
    attachments: ((p.attachments as Array<{ name: string; mime?: string; contentBase64: string }> | undefined) ?? []).map((a) => ({ name: a.name, mime: a.mime || "application/octet-stream", content: b64(a.contentBase64) })),
  });
}

/** Fetches a received Resend email's body by id (RESEND_API_KEY). Endpoint per Resend's receiving API; verify at go-live. */
export async function fetchResendBody(ctx: Ctx, n: NormalizedMail): Promise<NormalizedMail> {
  if (!ctx.env.RESEND_API_KEY || !n.providerId) return n;
  const res = await ctx.fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(n.providerId)}`, { headers: { authorization: `Bearer ${ctx.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok) return n;
  const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const merged = adaptResend({ data: { ...d, email_id: n.providerId } });
  return { ...n, text: merged.text || n.text, html: merged.html ?? n.html, headers: { ...n.headers, ...merged.headers }, auth: { ...n.auth, ...merged.auth },
    messageId: n.messageId ?? merged.messageId, inReplyTo: n.inReplyTo ?? merged.inReplyTo, references: n.references.length ? n.references : merged.references,
    attachments: n.attachments.length ? n.attachments : merged.attachments };
}

// ---------------------------------------------------------------- processing

export type InboundOutcome =
  | { status: "accepted"; taskId: string; agentId: string; tainted: boolean }
  | { status: "ignored"; reason: "unknown_recipient" | "teammate_retired" | "no_sender" | "rate_limited" | "org_paused" }
  | { status: "duplicate" };

const safeName = (s: string) => (s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 120) || "attachment");
const authPass = (a: { spf?: string; dkim?: string }) => a.spf === "pass" || a.dkim === "pass";

const SENDER_PER_HOUR_EXTERNAL = 10;
const SENDER_PER_HOUR_INTERNAL = 60;
const MAILBOX_EXTERNAL_PER_HOUR = 60;

export async function processInbound(ctx: Ctx, n: NormalizedMail): Promise<InboundOutcome> {
  if (!n.from.email.includes("@")) return { status: "ignored", reason: "no_sender" };
  const recipients = n.to.filter((x) => x.includes("@"));
  const rows = recipients.length ? await ctx.db.select().from(agents).where(inArray(agents.mailbox, recipients)) : [];
  const a: AgentRow | undefined = rows[0];
  if (!a) {
    await writeAudit(ctx.db, { actor: `mail:${n.provider}`, action: "mail.inbound.unknown", target: null, meta: { recipients: recipients.length, provider: n.provider } });
    return { status: "ignored", reason: "unknown_recipient" };
  }
  if (a.stage === "retired") return { status: "ignored", reason: "teammate_retired" };
  const [killedOrg] = await ctx.db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, a.orgId));
  if (killedOrg && orgKilled(killedOrg.settings)) return { status: "ignored", reason: "org_paused" };
  const dedupKey = createHash("sha256").update(n.messageId ?? n.providerId ?? `${n.from.email}|${n.subject}|${n.text.slice(0, 2000)}`).digest("hex").slice(0, 40);
  const claimKey = redisKey("mail", "in", a.userId, dedupKey);
  if (!(await ctx.redis.set(claimKey, "1", "EX", DEDUP_TTL_S, "NX"))) return { status: "duplicate" };
  // The claim only stands when the email was turned into a task: a failure releases it so the provider's retry is processed.
  try { return await acceptInbound(ctx, n, a, recipients); }
  catch (err) { await ctx.redis.del(claimKey).catch(() => undefined); throw err; }
}

async function acceptInbound(ctx: Ctx, n: NormalizedMail, a: AgentRow, recipients: string[]): Promise<InboundOutcome> {

  const domains = (await verifiedDomains(ctx, a.orgId)).map((d) => d.toLowerCase());
  const senderDomain = n.from.email.split("@")[1] ?? "";
  const internalDomain = domains.includes(senderDomain);
  const taintReasons: string[] = [];
  if (!internalDomain) taintReasons.push("email_external_sender");
  else if (!authPass(n.auth)) taintReasons.push("email_unauthenticated_sender");
  const tainted = taintReasons.length > 0;
  // Anyone can email a teammate's address: cap what one sender, and all outside senders together, can queue per hour.
  const bump = (key: string, ttl: number) => bumpCounter(ctx.redis, key, ttl);
  const hour = Math.floor(ctx.clock.now() / 3_600_000);
  const overSender = (await bump(redisKey("mail", "rl", "s", a.userId, createHash("sha256").update(n.from.email).digest("hex").slice(0, 16), hour), 7200)) > (tainted ? SENDER_PER_HOUR_EXTERNAL : SENDER_PER_HOUR_INTERNAL);
  const overExternal = tainted && (await bump(redisKey("mail", "rl", "x", a.userId, hour), 7200)) > MAILBOX_EXTERNAL_PER_HOUR;
  if (overSender || overExternal) {
    await writeAudit(ctx.db, { orgId: a.orgId, actor: `mail:${n.provider}`, action: "mail.inbound.rate_limited", target: a.userId, meta: { senderDomain, scope: overSender ? "sender" : "mailbox" } });
    return { status: "ignored", reason: "rate_limited" };
  }
  let requestedBy: string | null = null;
  if (!tainted) {
    const [p] = await ctx.db.select({ id: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
      .where(and(eq(users.email, n.from.email), eq(users.kind, "person"), eq(memberships.orgId, a.orgId), eq(memberships.status, "active")));
    requestedBy = p?.id ?? null;
  }

  const stored: Array<{ name: string; mime: string; size: number; blobKey: string }> = [];
  for (const att of n.attachments.slice(0, MAX_ATTACHMENTS)) {
    if (!att.content.length || att.content.length > MAX_ATTACHMENT_BYTES) continue;
    const blobKey = `mail/${a.orgId}/${a.userId}/${randomBytes(8).toString("hex")}/${safeName(att.name)}`;
    await kdeps(ctx).blobs.putBlob(blobKey, new Uint8Array(att.content), att.mime);
    stored.push({ name: att.name.slice(0, 200), mime: att.mime, size: att.content.length, blobKey });
  }

  const details = n.text.trim() || (n.html ? n.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "");
  const task = await createTask(ctx, a, {
    title: (n.subject.trim() || "(no subject)").slice(0, 200),
    input: {
      details: `Email from ${n.from.name ? `${n.from.name} <${n.from.email}>` : n.from.email}:\n\n${details.slice(0, 20_000)}`,
      email: { from: n.from.email, fromName: n.from.name, to: recipients.slice(0, 20), subject: n.subject.slice(0, 300), messageId: n.messageId, inReplyTo: n.inReplyTo, references: n.references.slice(-20), provider: n.provider },
      attachments: stored, tainted, taintReasons,
    },
    source: "email", requestedBy, actor: `mail:${n.provider}`,
  });
  await writeAudit(ctx.db, { userId: requestedBy, orgId: a.orgId, actor: `mail:${n.provider}`, action: "mail.inbound", target: task.id,
    meta: { agentId: a.userId, tainted, taintReasons, attachments: stored.length, senderDomain, provider: n.provider } });
  await emitInboundEmail(ctx, {
    orgId: a.orgId, agentId: a.userId, mailbox: a.mailbox!, taskId: task.id, from: n.from.email, to: recipients, subject: n.subject, text: details.slice(0, 20_000),
    messageId: n.messageId, tainted, attachments: stored,
  });
  return { status: "accepted", taskId: task.id, agentId: a.userId, tainted };
}
