// `connection_event` triggers from inbound provider webhooks control already receives (verified by each receiver
// before these are called). Each maps the payload to one Vixi user and emits
// emitPersonal({source:"connection", kind:<event>, data:{connection, payload, id}}); the router matches
// trigger.connection + trigger.event and the dotted `filter` against `payload`.
//
// Covered: slack (Vixi AI Slack app events for a mapped Slack user: mention / message / reaction / command),
// github / linear / notion / jira / confluence / drive (knowledge-source webhooks on a source created from the user's
// own connection, `connection_ref = user:<connection>`, user = created_by), todoist (app webhook, every owner of the project's list).
// Not covered (no per-user mapping or not the user's account): stripe (Vixi billing), telegram manager bot (setup),
// workflow webhooks / teammate mailboxes (org workflows), shopify (no webhook receiver in control).
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connections } from "../../db/schema";
import type { SlackTriggerEvent } from "../../integrations/hooks";
import { emitPersonal } from "./router";

const MAX_PAYLOAD = 20_000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
function trimPayload(p: unknown): unknown {
  const s = JSON.stringify(p ?? {});
  return s.length > MAX_PAYLOAD ? { truncated: true, preview: s.slice(0, MAX_PAYLOAD) } : p;
}

export async function emitConnectionEvent(ctx: Ctx, userId: string, connection: string, kind: string, payload: unknown, id?: string | null) {
  return emitPersonal(ctx, userId, { source: "connection", kind, data: { connection, payload: trimPayload(payload), id: `${connection}:${id ?? hash(JSON.stringify(payload ?? {}))}` } });
}

/** Slack (registered with integrations/hooks onSlackEvent): the mapped user's own mention / message / reaction / command. */
export async function slackConnectionEvent(ctx: Ctx, e: SlackTriggerEvent) {
  if (!e.userId) return;
  const id = (e.raw as { event_id?: string }).event_id ?? `${e.teamId}:${e.channel ?? ""}:${e.ts ?? hash(e.text)}:${e.event}`;
  await emitConnectionEvent(ctx, e.userId, "slack", e.event, { teamId: e.teamId, channel: e.channel, user: e.slackUserId, text: e.text.slice(0, 4000), ts: e.ts, threadTs: e.threadTs }, id);
}

type Headers = Record<string, string | string[] | undefined>;
const h = (headers: Headers, k: string) => { const v = headers[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };

/** Event name + delivery id for one knowledge-source webhook body. */
export function knowledgeEventKind(provider: string, headers: Headers, body: Record<string, unknown>): { kind: string; id: string | null } {
  switch (provider) {
    case "github": return { kind: h(headers, "x-github-event") ?? "event", id: h(headers, "x-github-delivery") ?? null };
    case "linear": return { kind: String(body.type ?? "event").toLowerCase() + (body.action ? `.${String(body.action)}` : ""), id: (body.webhookId as string | undefined) ? `${body.webhookId}:${body.webhookTimestamp}` : null };
    case "notion": return { kind: String(body.type ?? "event"), id: (body.id as string | undefined) ?? null };
    case "jira": case "confluence": return { kind: String(body.webhookEvent ?? body.eventType ?? "event"), id: body.timestamp ? `${body.webhookEvent}:${body.timestamp}` : null };
    case "drive": return { kind: h(headers, "x-goog-resource-state") ?? "change", id: `${h(headers, "x-goog-channel-id") ?? ""}:${h(headers, "x-goog-message-number") ?? ""}` };
    default: return { kind: "event", id: null };
  }
}

/** Knowledge-source webhooks (services/knowledge/webhooks.ts, after the signature check). Personal sources only. */
export async function knowledgeConnectionEvent(ctx: Ctx, src: { provider: string; connectionRef: string | null; createdBy: string | null }, headers: Headers, rawBody: string) {
  const ref = src.connectionRef ?? "";
  if (!ref.startsWith("user:") || !src.createdBy) return; // org connection: not one person's event
  const [c] = await ctx.db.select({ userId: connections.userId }).from(connections)
    .where(and(eq(connections.userId, src.createdBy), eq(connections.connectionId, ref.slice(5)), eq(connections.state, "connected")));
  if (!c) return;
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(rawBody || "{}"); } catch { /* drive: empty body */ }
  const { kind, id } = knowledgeEventKind(src.provider, headers, body);
  await emitConnectionEvent(ctx, c.userId, src.provider, kind, body, id);
}

/** Todoist app webhook (todos/sync.ts): event_name e.g. "item:added", for each owner of the project's list. */
export async function todoistConnectionEvent(ctx: Ctx, userIds: string[], body: { event_name?: string; event_data?: Record<string, unknown> }, rawBody: string) {
  for (const u of new Set(userIds)) await emitConnectionEvent(ctx, u, "todoist", body.event_name ?? "event", body.event_data ?? {}, `${body.event_name}:${(body.event_data?.id as string | undefined) ?? ""}:${hash(rawBody)}`);
}
