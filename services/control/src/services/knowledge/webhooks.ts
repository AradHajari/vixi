// Provider webhooks for knowledge sources (E1.2): a verified event enqueues an incremental `sync` of the source (the
// cursor makes it cheap; BullMQ's job id collapses bursts). Polling every 10 minutes stays on as the fallback, so a
// missed or forged-and-rejected event never loses data.
//
// One URL per source: POST /v1/hooks/knowledge/:provider/:sourceId. Each source has its own secret,
// HMAC-SHA256(root, "knowledge-hook:" + sourceId), so a leaked secret only reaches one source.
//   drive       changes.watch channel; X-Goog-Channel-Token = the secret (registered by the connector's watch()).
//   github      X-Hub-Signature-256: sha256=HMAC(secret, body) (repo hooks registered by watch()).
//   linear      Linear-Signature: hex HMAC(secret, body) + body.webhookTimestamp within 60 s (registered by watch()).
//   notion      X-Notion-Signature: sha256=HMAC(verification_token, body). The admin pastes the URL into the
//               integration's webhook settings; Notion's handshake call carries a `verification_token`, which is only
//               a candidate (anyone can post one): the admin confirms the one Notion accepted
//               (POST /v1/sources/:id/webhook/notion) and only that token signs events.
//   jira        OAuth dynamic webhooks (watch()): Authorization JWT, HS256 with the OAuth app's client secret, whose
//               `qsh` must be this endpoint's (Atlassian's query string hash), and a delete is applied only once the
//               connected site says the issue is gone (another site's app webhook could point here); or an admin
//               webhook with the source's own secret: X-Hub-Signature: sha256=HMAC(secret, body).
//   confluence  admin/Automation webhook with a secret: X-Hub-Signature: sha256=HMAC(secret, body).
//   slack       app-level Events API, not per source: the Vixi AI Slack app's events endpoint
//               (integrations/slack, signature-checked and deduplicated there) calls slackKnowledgeEvent() per event.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { jwtVerify } from "jose";
import type { Ctx } from "../../context";
import { sources } from "../../db/schema";
type SourceRow = typeof sources.$inferSelect;
import { isUuid } from "./acl";
import { connectorFor } from "./connectors";
import { kdeps } from "./deps";
import { markDeleted } from "./ingest";

export const WEBHOOK_PROVIDERS = ["drive", "github", "linear", "notion", "jira", "confluence"] as const;
const REPLAY_S = 5 * 60;

const hmac = (key: string, body: string) => createHmac("sha256", key).update(body).digest("hex");
function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function webhookRoot(ctx: Ctx) {
  return ctx.env.KNOWLEDGE_WEBHOOK_SECRET ?? hmac(ctx.env.VAULT_MASTER_KEY, "tavix-knowledge-webhooks");
}
export const webhookSecret = (ctx: Ctx, sourceId: string) => hmac(webhookRoot(ctx), `knowledge-hook:${sourceId}`);
export const webhookUrl = (ctx: Ctx, provider: string, sourceId: string) => `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/hooks/knowledge/${provider}/${sourceId}`;

// ---- signature checks (pure)
export const verifyHubSignature = (secret: string, body: string, header: string | undefined) =>
  !!header && same(header, `sha256=${hmac(secret, body)}`);
export const verifyGithub = verifyHubSignature;
export function verifyLinear(secret: string, body: string, header: string | undefined, nowMs: number) {
  if (!header || !same(header, hmac(secret, body))) return false;
  try {
    const ts = Number((JSON.parse(body) as { webhookTimestamp?: number }).webhookTimestamp);
    return Number.isFinite(ts) && Math.abs(nowMs - ts) <= 60_000;
  } catch { return false; }
}
export const verifyNotion = (token: string, body: string, header: string | undefined) => !!header && same(header, `sha256=${hmac(token, body)}`);
/** Atlassian's query string hash: sha256 of `METHOD&path&sorted query` (the `jwt` parameter left out). */
export function atlassianQsh(method: string, url: string) {
  const u = new URL(url, "http://h");
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const keys = [...new Set([...u.searchParams.keys()])].filter((k) => k !== "jwt").sort();
  const query = keys.map((k) => `${enc(k)}=${u.searchParams.getAll(k).map(enc).sort().join(",")}`).join("&");
  return createHash("sha256").update(`${method.toUpperCase()}&${path}&${query}`).digest("hex");
}
/** With `qsh`, the token must carry that query string hash (a token minted for another URL or a context token fails). */
export async function verifyAtlassianJwt(secret: string, authorization: string | undefined, nowMs: number, qsh?: string) {
  const m = /^(?:JWT|Bearer)\s+(\S+)$/i.exec(authorization ?? "");
  if (!m) return false;
  try {
    const { payload } = await jwtVerify(m[1]!, new TextEncoder().encode(secret), { algorithms: ["HS256"], currentDate: new Date(nowMs), clockTolerance: 120 });
    return qsh === undefined || (typeof payload.qsh === "string" && same(payload.qsh, qsh));
  } catch { return false; }
}

type Headers = Record<string, string | string[] | undefined>;
const h = (headers: Headers, k: string) => { const v = headers[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };

export interface HookResult { status: number; body: Record<string, unknown> }

/** Verifies one provider call for one source and enqueues an incremental sync. */
export async function handleKnowledgeWebhook(ctx: Ctx, provider: string, sourceId: string, headers: Headers, body: string, url = ""): Promise<HookResult> {
  if (!(WEBHOOK_PROVIDERS as readonly string[]).includes(provider) || !isUuid(sourceId)) return { status: 404, body: { error: { code: "not_found", message: "Unknown webhook" } } };
  const secret = webhookSecret(ctx, sourceId);
  const now = ctx.clock.now();
  const bad = { status: 401, body: { error: { code: "bad_signature", message: "Invalid webhook signature" } } };
  const [src] = await ctx.db.select().from(sources).where(and(eq(sources.id, sourceId), eq(sources.provider, provider)));
  let ok = false;
  let relevant = true;
  let confirmDeletes = false;
  switch (provider) {
    case "drive": {
      ok = same(h(headers, "x-goog-channel-token") ?? "", secret);
      // The first call after changes.watch is a "sync" handshake, not a change.
      relevant = h(headers, "x-goog-resource-state") !== "sync";
      break;
    }
    case "github": {
      ok = verifyGithub(secret, body, h(headers, "x-hub-signature-256"));
      relevant = h(headers, "x-github-event") !== "ping";
      break;
    }
    case "linear": ok = verifyLinear(secret, body, h(headers, "linear-signature"), now); break;
    case "confluence": ok = verifyHubSignature(secret, body, h(headers, "x-hub-signature")); break;
    case "jira": {
      ok = verifyHubSignature(secret, body, h(headers, "x-hub-signature"));
      if (!ok && ctx.env.KNOWLEDGE_JIRA_JWT_SECRET) {
        // Atlassian hashes the URL it was given (watch()): our public path, with the query this call came with.
        const q = url.includes("?") ? url.slice(url.indexOf("?")) : "";
        ok = await verifyAtlassianJwt(ctx.env.KNOWLEDGE_JIRA_JWT_SECRET, h(headers, "authorization"), now, atlassianQsh("POST", new URL(webhookUrl(ctx, provider, sourceId)).pathname + q));
        confirmDeletes = ok;
      }
      break;
    }
    case "notion": {
      let parsed: { verification_token?: string } = {};
      try { parsed = JSON.parse(body); } catch { /* signed bodies are JSON; fall through to the signature check */ }
      const stored = typeof src?.webhook?.notionToken === "string" ? src.webhook.notionToken : null;
      if (!stored && typeof parsed.verification_token === "string" && src && /^secret_[A-Za-z0-9]{10,200}$/.test(parsed.verification_token)) {
        // Setup handshake: a candidate only (the admin confirms the one Notion accepted). The last few are kept.
        const pending = [...notionWebhookState(ctx, src).pending.filter((p) => p.token !== parsed.verification_token), { token: parsed.verification_token, at: new Date(now).toISOString() }].slice(-NOTION_PENDING);
        await ctx.db.update(sources).set({ webhook: { ...(src.webhook ?? {}), provider: "notion", notionPending: pending } })
          .where(and(eq(sources.id, src.id), sql`coalesce(${sources.webhook} ->> 'notionToken', '') = ''`));
        return { status: 200, body: { ok: true, pending: true } };
      }
      ok = !!stored && verifyNotion(stored, body, h(headers, "x-notion-signature"));
      break;
    }
  }
  if (!ok) return bad;
  if (!src || src.exposureOnly) return { status: 404, body: { error: { code: "not_found", message: "Unknown source" } } };
  if (provider === "jira") {
    // Searches can't see deleted issues: drop them here (the signature proved the event came from the site).
    try {
      const ev = JSON.parse(body) as { webhookEvent?: string; issue?: { key?: string } };
      if (ev.webhookEvent === "jira:issue_deleted" && ev.issue?.key && /^[A-Z][A-Z0-9_]*-\d+$/.test(ev.issue.key)) {
        const externalId = `issue:${ev.issue.key}`;
        if (!confirmDeletes || await siteSaysGone(ctx, src, externalId)) await markDeleted(ctx, { sourceId: src.id, externalId }, new Date(now));
      }
    } catch { /* not JSON: just sync */ }
  }
  if (relevant) await kdeps(ctx).queue.add({ name: "sync", sourceId: src.id });
  if (relevant) await import("../automations/connection-events").then((m) => m.knowledgeConnectionEvent(ctx, src, headers, body)).catch((err) => ctx.log.warn({ err: String(err) }, "connection_event emit failed")); // docs/TIME.md lane B2
  return { status: 202, body: { ok: true, queued: relevant } };
}

/** The connected site's own answer; an error keeps the document (the next sync or reconcile settles it). */
async function siteSaysGone(ctx: Ctx, src: SourceRow, externalId: string) {
  try { return !!(await (await connectorFor(ctx, src)).gone?.(externalId)); } catch (err) {
    ctx.log.warn({ err: String(err), sourceId: src.id }, "jira delete check failed");
    return false;
  }
}

const NOTION_PENDING = 5;
export interface NotionWebhookState { url: string; verified: boolean; pending: Array<{ token: string; at: string }> }
export function notionWebhookState(ctx: Ctx, src: SourceRow): NotionWebhookState {
  const w = src.webhook ?? {};
  const pending = Array.isArray(w.notionPending) ? (w.notionPending as Array<{ token: string; at: string }>) : [];
  return { url: webhookUrl(ctx, "notion", src.id), verified: typeof w.notionToken === "string" && !!w.notionToken, pending: w.notionToken ? [] : pending };
}
/** The admin's setup step: the token they pasted into Notion (one of the candidates Notion's handshake delivered). */
export async function confirmNotionToken(ctx: Ctx, src: SourceRow, token: string): Promise<boolean> {
  const pending = notionWebhookState(ctx, src).pending;
  if (!pending.some((p) => same(p.token, token))) return false;
  const { notionPending: _drop, ...rest } = src.webhook ?? {};
  await ctx.db.update(sources).set({ webhook: { ...rest, provider: "notion", notionToken: token, at: new Date(ctx.clock.now()).toISOString() } }).where(eq(sources.id, src.id));
  return true;
}

/**
 * Hook for the Vixi AI Slack app's events endpoint (integrations/slack/events.ts): any message or membership event in a
 * channel some source indexes queues that source's incremental sync. Returns the number of syncs queued.
 */
export async function slackKnowledgeEvent(ctx: Ctx, event: { type?: string; channel?: string | { id?: string }; item?: { channel?: string } }, orgId: string): Promise<number> {
  const types = ["message", "member_joined_channel", "member_left_channel", "channel_rename", "channel_archive", "channel_unarchive", "channel_shared", "channel_unshared", "group_rename"];
  if (!event.type || !types.includes(event.type)) return 0;
  const channel = typeof event.channel === "string" ? event.channel : event.channel?.id ?? event.item?.channel;
  if (!channel || !/^[A-Z0-9]{1,30}$/.test(channel)) return 0;
  const rows = await ctx.db.select({ id: sources.id }).from(sources)
    .where(and(eq(sources.orgId, orgId), eq(sources.provider, "slack"), eq(sources.exposureOnly, false), sql`${sources.config} -> 'channelIds' ? ${channel}`));
  for (const r of rows) await kdeps(ctx).queue.add({ name: "sync", sourceId: r.id });
  return rows.length;
}

/** Registers (or renews) the provider webhook for a source through its connector; the state lands in sources.webhook. */
export async function registerWebhook(ctx: Ctx, sourceId: string): Promise<Record<string, unknown> | null> {
  const [src] = await ctx.db.select().from(sources).where(eq(sources.id, sourceId));
  if (!src || src.exposureOnly || !(WEBHOOK_PROVIDERS as readonly string[]).includes(src.provider)) return null;
  const connector = await connectorFor(ctx, src);
  if (!connector.watch) return null;
  try {
    const state = await connector.watch({ url: webhookUrl(ctx, src.provider, src.id), secret: webhookSecret(ctx, src.id) });
    const webhook = { ...(src.webhook ?? {}), provider: src.provider, at: new Date(ctx.clock.now()).toISOString(), ...(state ? { state } : { manual: true }) };
    await ctx.db.update(sources).set({ webhook }).where(eq(sources.id, src.id));
    return webhook;
  } catch (err) {
    // Polling keeps working; record why so the admin can see it.
    ctx.log.warn({ err: String(err), sourceId }, "knowledge webhook registration failed");
    await ctx.db.update(sources).set({ webhook: { ...(src.webhook ?? {}), provider: src.provider, error: String((err as Error).message ?? err).slice(0, 300) } }).where(eq(sources.id, src.id));
    return null;
  }
}

/** Sources whose webhook expires within a day (Drive channels last ≤ 7 days, Jira dynamic webhooks 30): re-watch them. */
export async function renewWebhooks(ctx: Ctx): Promise<number> {
  if (!ctx.env.KNOWLEDGE_WEBHOOKS) return 0;
  const soon = new Date(ctx.clock.now() + 24 * 3600_000).toISOString();
  const rows = await ctx.db.select({ id: sources.id }).from(sources)
    .where(and(eq(sources.exposureOnly, false), sql`(${sources.webhook} -> 'state' ->> 'expiresAt') < ${soon}`));
  for (const r of rows) await kdeps(ctx).queue.add({ name: "watch", sourceId: r.id });
  return rows.length;
}
