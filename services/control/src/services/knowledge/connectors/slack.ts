// Slack: conversations.history for the chosen channels, one document per channel per day (threads inlined).
// ACL: public channels (not externally shared) are org-visible; otherwise the channel members (emails via users.list).
// Slack has no per-user live check, so confidential+ Slack content relies on a sync under 15 minutes old.
// config: { channelIds: string[] }.
import type { SourceAcl } from "../acl";
import { type Connector, ConnectorError, type ConnectorEnv, type SourceItem } from "./types";

export const SLACK_API = "https://slack.com/api";
interface SlackMessage { ts: string; user?: string; text?: string; subtype?: string; reply_count?: number; thread_ts?: string; bot_id?: string; username?: string }
interface SlackChannel { id: string; name?: string; is_private?: boolean; is_ext_shared?: boolean; is_im?: boolean; is_mpim?: boolean }

const day = (ts: string) => new Date(Number(ts) * 1000).toISOString().slice(0, 10);

export function slackConnector(env: ConnectorEnv): Connector {
  const channelIds = ((env.config.channelIds as string[] | undefined) ?? []).filter((x) => typeof x === "string" && /^[A-Z0-9]+$/.test(x));
  let usersCache: Map<string, { email: string | null; name: string }> | null = null;
  const infoCache = new Map<string, SlackChannel>();
  const aclCache = new Map<string, SourceAcl>();

  async function api<T>(method: string, params: Record<string, string | number | undefined>): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
    const token = await env.token();
    const res = await env.fetch(`${SLACK_API}/${method}?${q}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ConnectorError(`Slack ${method} returned ${res.status}`, res.status);
    const body = (await res.json()) as T & { ok: boolean; error?: string };
    if (!body.ok) throw new ConnectorError(`Slack ${method}: ${body.error ?? "error"}`, body.error === "channel_not_found" ? 404 : 400);
    return body;
  }
  async function users() {
    if (usersCache) return usersCache;
    usersCache = new Map();
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const r = await api<{ members: Array<{ id: string; name?: string; real_name?: string; deleted?: boolean; profile?: { email?: string; real_name?: string } }>; response_metadata?: { next_cursor?: string } }>("users.list", { limit: 200, cursor });
      for (const m of r.members) usersCache.set(m.id, { email: m.deleted ? null : m.profile?.email?.toLowerCase() ?? null, name: m.profile?.real_name || m.real_name || m.name || m.id });
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return usersCache;
  }
  async function info(channel: string) {
    if (!infoCache.has(channel)) infoCache.set(channel, (await api<{ channel: SlackChannel }>("conversations.info", { channel })).channel);
    return infoCache.get(channel)!;
  }
  async function channelAcl(channel: string): Promise<SourceAcl> {
    if (aclCache.has(channel)) return aclCache.get(channel)!;
    const ch = await info(channel);
    let acl: SourceAcl;
    if (!ch.is_private && !ch.is_ext_shared && !ch.is_im && !ch.is_mpim) acl = { publicInOrg: true, users: [], groups: [] };
    else {
      const u = await users();
      const emails: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 50; i++) {
        const r = await api<{ members: string[]; response_metadata?: { next_cursor?: string } }>("conversations.members", { channel, limit: 500, cursor });
        for (const id of r.members) { const e = u.get(id)?.email; if (e) emails.push(e); }
        cursor = r.response_metadata?.next_cursor || undefined;
        if (!cursor) break;
      }
      acl = { publicInOrg: false, users: emails.sort(), groups: [] };
    }
    aclCache.set(channel, acl);
    return acl;
  }
  async function history(channel: string, oldest?: string, latest?: string) {
    const out: SlackMessage[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await api<{ messages: SlackMessage[]; has_more?: boolean; response_metadata?: { next_cursor?: string } }>("conversations.history",
        { channel, oldest, latest, inclusive: latest ? 1 : undefined, limit: 200, cursor });
      out.push(...r.messages);
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out;
  }

  return {
    provider: "slack",
    async listChanges(cursor) {
      const state = { channels: { ...((cursor?.channels as Record<string, string> | undefined) ?? {}) } };
      const items: SourceItem[] = [];
      for (const channel of channelIds) {
        const ch = await info(channel);
        const msgs = (await history(channel, state.channels[channel])).filter((m) => m.ts !== state.channels[channel]);
        const days = new Map<string, string>();
        for (const m of msgs) { const d = day(m.ts); if (!days.has(d) || Number(m.ts) > Number(days.get(d))) days.set(d, m.ts); }
        for (const [d, ts] of days) {
          items.push({
            externalId: `${channel}:${d}`, title: `#${ch.name ?? channel} — ${d}`, url: `https://slack.com/app_redirect?channel=${channel}`,
            mime: "text/x-slack", updatedAt: new Date(Number(ts) * 1000), meta: { channel, day: d, name: ch.name ?? channel },
          });
        }
        const max = msgs.reduce((a, m) => (Number(m.ts) > Number(a) ? m.ts : a), state.channels[channel] ?? "0");
        if (max !== "0") state.channels[channel] = max;
      }
      return { items, cursor: state, more: false };
    },
    async fetch(doc) {
      const channel = String(doc.meta?.channel ?? doc.externalId.split(":")[0]);
      const d = String(doc.meta?.day ?? doc.externalId.split(":")[1]);
      const start = Date.parse(`${d}T00:00:00Z`) / 1000;
      const msgs = (await history(channel, String(start), String(start + 86_400 - 0.000001))).sort((a, b) => Number(a.ts) - Number(b.ts));
      const u = await users();
      const name = (id?: string, m?: SlackMessage) => (id ? u.get(id)?.name ?? id : m?.username ?? "bot");
      const fmt = (m: SlackMessage) => (m.text ?? "").replace(/<@([A-Z0-9]+)>/g, (_x, id: string) => `@${name(id)}`).replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)");
      const lines = [`# #${String(doc.meta?.name ?? channel)} — ${d}`, ""];
      for (const m of msgs) {
        if (m.subtype && !["thread_broadcast", "bot_message", "file_share"].includes(m.subtype)) continue;
        lines.push(`${name(m.user, m)} (${new Date(Number(m.ts) * 1000).toISOString().slice(11, 16)}): ${fmt(m)}`);
        if (m.reply_count && m.thread_ts) {
          const r = await api<{ messages: SlackMessage[] }>("conversations.replies", { channel, ts: m.thread_ts, limit: 200 }).catch(() => ({ messages: [] as SlackMessage[] }));
          for (const reply of r.messages.filter((x) => x.ts !== m.ts)) lines.push(`  ↳ ${name(reply.user, reply)}: ${fmt(reply)}`);
        }
        lines.push("");
      }
      return { text: lines.join("\n") };
    },
    acl: (doc) => channelAcl(String(doc.meta?.channel ?? doc.externalId.split(":")[0])),
    async recheck() { return null; },
    async bulkAcl() {
      const out: Array<{ prefix: string; acl: SourceAcl }> = [];
      for (const c of channelIds) out.push({ prefix: `${c}:`, acl: await channelAcl(c) });
      return out;
    },
  };
}
