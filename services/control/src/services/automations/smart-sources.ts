// Data sources for smart conditions (pollers.ts checkSmart): `connection` = one GET to the provider's API with the
// user's own token (dbTokenSource, refreshed like the workflow gateway). The token only ever goes to that
// connection's own API hosts: a base URL per provider + the hosts its OAuth profile call and its catalog write rules
// (packages/protocol connections.json `rules[].h`) already use. `search` has no backing API in control (no search key in
// env), so it is refused with a clear message (the automation pauses and says why).
import { CONNECTIONS } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { OAUTH_PROVIDERS } from "../connections";
import { dbTokenSource } from "../workflows/gateway";

export class UnsupportedSource extends Error {}

/** Relative paths resolve against these. */
export const API_BASE: Record<string, string> = {
  google: "https://www.googleapis.com", youtube: "https://www.googleapis.com/youtube/v3", microsoft: "https://graph.microsoft.com/v1.0",
  github: "https://api.github.com", gitlab: "https://gitlab.com/api/v4", slack: "https://slack.com/api", notion: "https://api.notion.com/v1",
  todoist: "https://api.todoist.com/api/v1", spotify: "https://api.spotify.com/v1", strava: "https://www.strava.com/api/v3",
  dropbox: "https://api.dropboxapi.com/2", zoom: "https://api.zoom.us/v2", atlassian: "https://api.atlassian.com", figma: "https://api.figma.com/v1",
  reddit: "https://oauth.reddit.com", box: "https://api.box.com/2.0", x: "https://api.x.com/2", airtable: "https://api.airtable.com/v0",
  calendly: "https://api.calendly.com", hubspot: "https://api.hubapi.com", oura: "https://api.ouraring.com/v2", asana: "https://app.asana.com/api/1.0",
  clickup: "https://api.clickup.com/api/v2", discord: "https://discord.com/api", typeform: "https://api.typeform.com", intercom: "https://api.intercom.io",
  miro: "https://api.miro.com/v2", canva: "https://api.canva.com/rest/v1", stripe: "https://api.stripe.com/v1",
};
const EXTRA_HOSTS: Record<string, string[]> = { google: ["gmail.googleapis.com", "tasks.googleapis.com", "people.googleapis.com", "sheets.googleapis.com", "docs.googleapis.com"] };

const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };

/** The API hosts a connection's token may be sent to. */
export function connectionHosts(connection: string): Set<string> {
  const out = new Set<string>();
  const add = (u?: string | null) => { const h = u ? hostOf(u) : null; if (h) out.add(h); };
  add(API_BASE[connection]);
  add((OAUTH_PROVIDERS[connection] as { profile?: { url?: string } } | undefined)?.profile?.url);
  for (const h of EXTRA_HOSTS[connection] ?? []) out.add(h);
  const def = CONNECTIONS.find((c) => c.id === connection) as { access?: Array<{ rules?: Array<{ h?: string }> }> } | undefined;
  for (const a of def?.access ?? []) for (const r of a.rules ?? []) if (r.h) out.add(r.h.toLowerCase());
  return out;
}

/** Absolute https URL for a source path, or a refusal (unknown connection / host outside its allowlist). */
export function connectionUrl(connection: string, path: string): string {
  const hosts = connectionHosts(connection);
  if (!hosts.size) throw new UnsupportedSource(`Smart checks can't read from "${connection}" yet`);
  let url: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) url = path; // absolute: must still be https on an allowed host
  else {
    const base = API_BASE[connection];
    if (!base) throw new UnsupportedSource(`Give the full https:// API URL for ${connection}`);
    url = `${base}${path.startsWith("/") ? "" : "/"}${path}`;
  }
  const u = new URL(url);
  if (u.protocol !== "https:" || !hosts.has(u.hostname.toLowerCase())) throw new UnsupportedSource(`${u.hostname} is not one of ${connection}'s API hosts`);
  if (u.username || u.password) throw new UnsupportedSource("credentials in the URL are not allowed");
  return u.toString();
}

const MAX_BODY = 1_000_000;

/** GET the source with the user's token; returns the response text (JSON as text). */
export async function fetchConnectionSource(ctx: Ctx, userId: string, src: { connection?: string; path?: string; url?: string }): Promise<{ text: string; label: string }> {
  const connection = src.connection?.trim().toLowerCase();
  if (!connection) throw new UnsupportedSource("This smart check has no connection");
  const url = connectionUrl(connection, src.path ?? src.url ?? "");
  const v = (await dbTokenSource(ctx).user(userId, connection)) as Record<string, string> | null;
  const tok = v?.access_token ?? v?.token ?? v?.api_key;
  if (!tok) throw new Error(`${connection} is not connected`);
  const headers: Record<string, string> = { authorization: `Bearer ${tok}`, accept: "application/json", "user-agent": "VixiAI-Automation/1.0" };
  if (connection === "notion") headers["notion-version"] = "2022-06-28";
  if (connection === "github") headers.accept = "application/vnd.github+json";
  const r = await ctx.fetch(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (r.status === 401 || r.status === 403) throw new Error(`${connection} refused the request (${r.status}); reconnect it or check the path`);
  if (!r.ok) throw new Error(`${connection} ${r.status}`);
  return { text: (await r.text()).slice(0, MAX_BODY), label: `${connection} ${new URL(url).pathname}` };
}

export function searchUnsupported(): never {
  throw new UnsupportedSource("Smart checks on web search results need a search API, and none is set up yet. Use a web page URL or a connected app as the source.");
}
