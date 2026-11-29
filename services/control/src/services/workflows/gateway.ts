// Server-side connector gateway for workflow fetch/tool steps (CONTRACT §4): simple steps call the connected API
// straight from control, with the org's token (Slack app) or the workflow owner's own connection, instead of waking
// an instance. Only an allowlist of operations is served; each one has its own entry in packages/protocol/risk.json
// (`slack.post_message`, `gmail.send`, ...) so policy + DLP evaluate it like any tool (the engine gates it before the
// call). Anything else, and any op whose token is missing, falls back to delivering the step to the teammate (or the
// owner's Vixi) as before (`GatewayFallback`).
//
// Operations (tool `connected_api` with {provider, action}, the op name as the tool, or a fetch `source`):
//   slack.post_message      {channel, text, threadTs?}                  org Slack app bot token, else owner's Slack
//   sheets.read (fetch)     {spreadsheetId, range}                      owner's Google token
//   sheets.append           {spreadsheetId, range, values: [[...]]}     owner's Google token
//   gmail.send              {to, subject, body, cc?}                    owner's Google token
//   linear.create_issue     {teamId, title, description?}               owner's Linear token
//   jira.create_issue       {projectKey, summary, description?, issueType?, site?}   owner's Atlassian token
//   asana.create_task       {projectGid, name, notes?}                  owner's Asana token
//   hubspot.update_record   {objectType?, id, properties}               owner's HubSpot token
//   salesforce.update_record {sobject, id, fields}                      owner's Salesforce token (+ instance_url)
//   quickbooks.create_bill / xero.create_bill: stubs ("not configured": no accounting OAuth app is set up yet)
// Aliases: provider tracker → linear|jira|asana, crm → hubspot|salesforce, accounting → quickbooks|xero (first connected).
// Every call carries the step's idempotency key as `Idempotency-Key`; the engine's effects ledger makes it once.
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connections, orgConnections } from "../../db/schema";
import { freshOAuthValues } from "../connections";
import { googleDisabledMessage, googleDisabledService } from "../google-errors";
import { type ConnectorGateway, GatewayFallback, type GatewayRequest, StepError } from "./deps";

export { GatewayFallback };

export type TokenValues = Record<string, string>;
export interface TokenSource {
  /** OAuth values of a person's connection (refreshed when near expiry), or null when it isn't connected. */
  user(userId: string, connectionId: string): Promise<TokenValues | null>;
  /** The org's Slack app bot token (provider slack_work), or null. */
  slackBot(orgId: string): Promise<string | null>;
}

type Kind = "fetch" | "tool";
interface OpCtx { r: GatewayRequest; args: Record<string, unknown>; f: typeof fetch; tokens: TokenSource }
interface Op { name: string; kind: Kind; run(o: OpCtx): Promise<unknown>; /** Set when the op can't run at all yet. */ unavailable?: string }
const notConfigured = (p: "quickbooks" | "xero") => {
  const label = p === "quickbooks" ? "QuickBooks" : "Xero";
  return `${label} bills aren't configured yet: Vixi AI has no ${label} app set up, so this step can't run. Ask your admin, or have a teammate do it.`;
};

const SAFE_ID = /^[A-Za-z0-9_.:@-]{1,200}$/;
const str = (v: unknown, what: string, max = 10_000): string => {
  if (typeof v !== "string" || !v.trim()) throw new StepError(`${what} is required`, { fault: "their" });
  return v.slice(0, max);
};
const id = (v: unknown, what: string): string => {
  const s = str(v, what, 200);
  if (!SAFE_ID.test(s)) throw new StepError(`${what} has unexpected characters`, { fault: "their" });
  return s;
};
const header = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : []).map((x) => String(x).trim()).filter(Boolean);
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");

async function http(o: OpCtx, what: string, url: string, init: { method: string; token?: string; auth?: string; body?: unknown; form?: boolean }): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json", "idempotency-key": o.r.idemKey };
  if (init.auth) headers.authorization = init.auth;
  else if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await o.f(url, { method: init.method, headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  } catch {
    throw new StepError(`Couldn't reach ${what}`, { transient: true, fault: "their" });
  }
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text.slice(0, 500); }
  if (res.status === 429 || res.status >= 500) throw new StepError(`${what} answered ${res.status}`, { transient: true, fault: "their" });
  if (res.status === 403) {
    const svc = googleDisabledService(body);
    if (svc) throw new StepError(googleDisabledMessage(svc), { fault: "our" });
  }
  if (res.status === 401 || res.status === 403) throw new StepError(`${what} refused the workflow owner's connection (${res.status}); reconnect it in Vixi AI`, { fault: "their" });
  if (!res.ok) {
    const msg = (body as { error?: { message?: string } | string; message?: string; errorMessages?: string[] } | null);
    const detail = typeof msg?.error === "string" ? msg.error : msg?.error?.message ?? msg?.message ?? msg?.errorMessages?.[0] ?? "";
    throw new StepError(`${what} rejected the request (${res.status})${detail ? `: ${String(detail).slice(0, 200)}` : ""}`, { fault: "their" });
  }
  return body;
}

async function userToken(o: OpCtx, connectionId: string, label: string): Promise<TokenValues> {
  const v = await o.tokens.user(o.r.ownerId, connectionId);
  if (!v) throw new GatewayFallback(`${label} isn't connected for the workflow's owner`);
  return v;
}
const bearer = (v: TokenValues, label: string) => {
  const t = v.access_token || v.token || v.api_key;
  if (!t) throw new GatewayFallback(`${label} connection has no token`);
  return t;
};

const OPS: Op[] = [
  {
    name: "slack.post_message", kind: "tool",
    async run(o) {
      const channel = id(o.args.channel ?? o.args.channelId, "channel");
      const text = str(o.args.text ?? o.args.body, "text", 40_000);
      let token = await o.tokens.slackBot(o.r.orgId);
      if (!token) {
        const v = await o.tokens.user(o.r.ownerId, "slack");
        let authed: { access_token?: string } = {};
        try { authed = v?.authed_user ? JSON.parse(v.authed_user) : {}; } catch { /* plain token */ }
        token = authed.access_token ?? v?.access_token ?? null;
      }
      if (!token) throw new GatewayFallback("Slack isn't connected for this organization or the workflow's owner");
      const threadTs = typeof o.args.threadTs === "string" ? o.args.threadTs : undefined;
      const r = (await http(o, "Slack", "https://slack.com/api/chat.postMessage", { method: "POST", token, body: { channel, text, unfurl_links: false, ...(threadTs ? { thread_ts: threadTs } : {}) } })) as { ok?: boolean; error?: string; ts?: string; channel?: string };
      if (!r?.ok) throw new StepError(`Slack rejected the message: ${r?.error ?? "error"}`, { fault: "their", transient: r?.error === "ratelimited" });
      return { posted: true, channel: r.channel ?? channel, ts: r.ts ?? null };
    },
  },
  {
    name: "sheets.read", kind: "fetch",
    async run(o) {
      const t = bearer(await userToken(o, "google", "Google"), "Google");
      const sheet = id(o.args.spreadsheetId, "spreadsheetId");
      const range = str(o.args.range ?? "A1:Z1000", "range", 200);
      const r = (await http(o, "Google Sheets", `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheet)}/values/${encodeURIComponent(range)}`, { method: "GET", token: t })) as { values?: unknown[][]; range?: string };
      return { range: r?.range ?? range, values: r?.values ?? [], rows: (r?.values ?? []).length };
    },
  },
  {
    name: "sheets.append", kind: "tool",
    async run(o) {
      const t = bearer(await userToken(o, "google", "Google"), "Google");
      const sheet = id(o.args.spreadsheetId, "spreadsheetId");
      const range = str(o.args.range ?? "A1", "range", 200);
      const values = Array.isArray(o.args.values) ? (o.args.values as unknown[]).map((row) => (Array.isArray(row) ? row : [row])) : null;
      if (!values?.length) throw new StepError("values must be a list of rows", { fault: "their" });
      const r = (await http(o, "Google Sheets", `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheet)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: "POST", token: t, body: { values } })) as { updates?: { updatedRange?: string; updatedRows?: number } };
      return { appended: r?.updates?.updatedRows ?? values.length, range: r?.updates?.updatedRange ?? null };
    },
  },
  {
    name: "gmail.send", kind: "tool",
    async run(o) {
      const t = bearer(await userToken(o, "google", "Google"), "Google");
      const to = list(o.args.to);
      if (!to.length) throw new StepError("to is required", { fault: "their" });
      const cc = list(o.args.cc);
      const lines = [`To: ${header(to.join(", "))}`, ...(cc.length ? [`Cc: ${header(cc.join(", "))}`] : []), `Subject: ${header(str(o.args.subject, "subject", 300))}`,
        "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", str(o.args.body ?? o.args.text, "body", 200_000)];
      const r = (await http(o, "Gmail", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", token: t, body: { raw: b64url(lines.join("\r\n")) } })) as { id?: string; threadId?: string };
      return { sent: true, id: r?.id ?? null, threadId: r?.threadId ?? null, to: to.length + cc.length };
    },
  },
  {
    name: "linear.create_issue", kind: "tool",
    async run(o) {
      const v = await userToken(o, "linear", "Linear");
      const auth = v.access_token ? `Bearer ${v.access_token}` : v.api_key ? v.api_key : null;
      if (!auth) throw new GatewayFallback("Linear connection has no token");
      const input = { teamId: id(o.args.teamId, "teamId"), title: str(o.args.title, "title", 255), ...(typeof o.args.description === "string" ? { description: o.args.description.slice(0, 50_000) } : {}) };
      const r = (await http(o, "Linear", "https://api.linear.app/graphql", {
        method: "POST", auth, body: { query: "mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }", variables: { input } },
      })) as { data?: { issueCreate?: { success?: boolean; issue?: { id: string; identifier: string; url: string } } }; errors?: Array<{ message?: string }> };
      if (r?.errors?.length || !r?.data?.issueCreate?.success) throw new StepError(`Linear rejected the issue: ${r?.errors?.[0]?.message ?? "error"}`, { fault: "their" });
      return { created: true, ...r.data.issueCreate.issue };
    },
  },
  {
    name: "jira.create_issue", kind: "tool",
    async run(o) {
      const v = await userToken(o, "atlassian", "Jira");
      const t = bearer(v, "Jira");
      let cloudId = v.cloud_id ?? v.cloudId;
      if (!cloudId) {
        const sites = (await http(o, "Atlassian", "https://api.atlassian.com/oauth/token/accessible-resources", { method: "GET", token: t })) as Array<{ id: string; url?: string; name?: string }> | null;
        const want = typeof o.args.site === "string" ? o.args.site.toLowerCase() : null;
        const site = (sites ?? []).find((s) => !want || s.url?.toLowerCase().includes(want) || s.name?.toLowerCase() === want) ?? null;
        if (!site) throw new StepError("No Jira site is available on the workflow owner's Atlassian connection", { fault: "their" });
        cloudId = site.id;
      }
      const description = typeof o.args.description === "string"
        ? { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: o.args.description.slice(0, 30_000) }] }] } : undefined;
      const fields = { project: { key: id(o.args.projectKey, "projectKey") }, summary: str(o.args.summary ?? o.args.title, "summary", 255), issuetype: { name: typeof o.args.issueType === "string" ? o.args.issueType : "Task" }, ...(description ? { description } : {}) };
      const r = (await http(o, "Jira", `https://api.atlassian.com/ex/jira/${encodeURIComponent(id(cloudId, "cloudId"))}/rest/api/3/issue`, { method: "POST", token: t, body: { fields } })) as { id?: string; key?: string; self?: string };
      return { created: true, id: r?.id ?? null, key: r?.key ?? null };
    },
  },
  {
    name: "asana.create_task", kind: "tool",
    async run(o) {
      const t = bearer(await userToken(o, "asana", "Asana"), "Asana");
      const data = { name: str(o.args.name ?? o.args.title, "name", 1024), projects: [id(o.args.projectGid ?? o.args.project, "projectGid")], ...(typeof o.args.notes === "string" ? { notes: o.args.notes.slice(0, 30_000) } : typeof o.args.description === "string" ? { notes: o.args.description.slice(0, 30_000) } : {}) };
      const r = (await http(o, "Asana", "https://app.asana.com/api/1.0/tasks", { method: "POST", token: t, body: { data } })) as { data?: { gid?: string; permalink_url?: string } };
      return { created: true, id: r?.data?.gid ?? null, url: r?.data?.permalink_url ?? null };
    },
  },
  {
    name: "hubspot.update_record", kind: "tool",
    async run(o) {
      const t = bearer(await userToken(o, "hubspot", "HubSpot"), "HubSpot");
      const type = id(o.args.objectType ?? "contacts", "objectType");
      const props = o.args.properties;
      if (!props || typeof props !== "object" || Array.isArray(props)) throw new StepError("properties must be an object", { fault: "their" });
      const r = (await http(o, "HubSpot", `https://api.hubapi.com/crm/v3/objects/${encodeURIComponent(type)}/${encodeURIComponent(id(o.args.id, "id"))}`, { method: "PATCH", token: t, body: { properties: props } })) as { id?: string; updatedAt?: string };
      return { updated: true, id: r?.id ?? String(o.args.id), updatedAt: r?.updatedAt ?? null };
    },
  },
  {
    name: "salesforce.update_record", kind: "tool",
    async run(o) {
      const v = await userToken(o, "salesforce", "Salesforce");
      const t = bearer(v, "Salesforce");
      const base = v.instance_url;
      if (!base || !/^https:\/\/[A-Za-z0-9.-]+$/.test(base.replace(/\/$/, ""))) throw new GatewayFallback("Salesforce connection has no instance URL");
      const fields = o.args.fields;
      if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new StepError("fields must be an object", { fault: "their" });
      await http(o, "Salesforce", `${base.replace(/\/$/, "")}/services/data/v61.0/sobjects/${encodeURIComponent(id(o.args.sobject ?? "Opportunity", "sobject"))}/${encodeURIComponent(id(o.args.id, "id"))}`, { method: "PATCH", token: t, body: fields });
      return { updated: true, id: String(o.args.id) };
    },
  },
  ...(["quickbooks", "xero"] as const).map((p): Op => ({
    name: `${p}.create_bill`, kind: "tool", unavailable: notConfigured(p),
    async run() { throw new StepError(notConfigured(p), { fault: "their" }); },
  })),
];
const BY_NAME = new Map(OPS.map((o) => [o.name, o]));

/** connected_api {provider, action} → candidate ops (first one with a token wins for aliases). */
const ALIASES: Record<string, Record<string, string[]>> = {
  slack: { post_message: ["slack.post_message"], post: ["slack.post_message"], "chat.postMessage": ["slack.post_message"] },
  google_sheets: { read: ["sheets.read"], append: ["sheets.append"], append_rows: ["sheets.append"] },
  sheets: { read: ["sheets.read"], append: ["sheets.append"], append_rows: ["sheets.append"] },
  gmail: { send: ["gmail.send"], send_email: ["gmail.send"] },
  google: { send_email: ["gmail.send"], gmail_send: ["gmail.send"], sheets_append: ["sheets.append"], sheets_read: ["sheets.read"] },
  linear: { create_issue: ["linear.create_issue"] },
  jira: { create_issue: ["jira.create_issue"] },
  atlassian: { create_issue: ["jira.create_issue"] },
  asana: { create_task: ["asana.create_task"], create_issue: ["asana.create_task"] },
  tracker: { create_issue: ["linear.create_issue", "jira.create_issue", "asana.create_task"], create_issues: ["linear.create_issue", "jira.create_issue", "asana.create_task"] },
  hubspot: { update_record: ["hubspot.update_record"] },
  salesforce: { update_record: ["salesforce.update_record"] },
  crm: { update_record: ["hubspot.update_record", "salesforce.update_record"], update_opportunity: ["salesforce.update_record", "hubspot.update_record"] },
  quickbooks: { create_bill: ["quickbooks.create_bill"], create_draft_bill: ["quickbooks.create_bill"] },
  xero: { create_bill: ["xero.create_bill"], create_draft_bill: ["xero.create_bill"] },
  accounting: { create_bill: ["quickbooks.create_bill", "xero.create_bill"], create_draft_bill: ["quickbooks.create_bill", "xero.create_bill"] },
};
const FETCH_SOURCES: Record<string, string> = { sheets: "sheets.read", google_sheets: "sheets.read", "sheets.read": "sheets.read" };
const CONNECTION_OF: Record<string, string> = { linear: "linear", jira: "atlassian", asana: "asana", hubspot: "hubspot", salesforce: "salesforce", quickbooks: "quickbooks", xero: "xero" };
const META_KEYS = new Set(["provider", "action", "connection", "tool", "source"]);

function candidates(kind: Kind, name: string, args: Record<string, unknown> | undefined): string[] {
  if (kind === "fetch") return FETCH_SOURCES[name] ? [FETCH_SOURCES[name]!] : [];
  if (BY_NAME.get(name)?.kind === "tool") return [name];
  if (name !== "connected_api" || !args) return [];
  const provider = String(args.provider ?? args.connection ?? "").toLowerCase();
  const action = String(args.action ?? "");
  return ALIASES[provider]?.[action] ?? [];
}

export class HttpConnectorGateway implements ConnectorGateway {
  constructor(private o: { fetch: typeof fetch; tokens: TokenSource }) {}

  handles(kind: Kind, name: string, args?: Record<string, unknown>) { return candidates(kind, name, args).length > 0; }

  /** A message when every candidate op is a stub that can't run (checked before policy). */
  unavailable(kind: Kind, name: string, args?: Record<string, unknown>) {
    const ops = candidates(kind, name, args).map((n) => BY_NAME.get(n)!);
    return ops.length && ops.every((o) => o.unavailable) ? ops[0]!.unavailable! : null;
  }

  /** The risk.json tool the engine evaluates for this op (aliases share one risk profile). */
  riskTool(kind: Kind, name: string, args?: Record<string, unknown>) { return candidates(kind, name, args)[0] ?? null; }

  private async pick(kind: Kind, name: string, args: Record<string, unknown>, r: GatewayRequest): Promise<Op> {
    const names = candidates(kind, name, args);
    if (!names.length) throw new GatewayFallback(`No server-side connector for ${name}`);
    if (names.length === 1) return BY_NAME.get(names[0]!)!;
    // Aliases: the first provider the owner has connected.
    for (const n of names) {
      const conn = CONNECTION_OF[n.split(".")[0]!];
      if (!conn || n.endsWith("create_bill")) return BY_NAME.get(n)!;
      if (await this.o.tokens.user(r.ownerId, conn)) return BY_NAME.get(n)!;
    }
    throw new GatewayFallback(`None of ${names.map((n) => n.split(".")[0]).join(", ")} is connected for the workflow's owner`);
  }

  private clean(args: Record<string, unknown>) { return Object.fromEntries(Object.entries(args).filter(([k]) => !META_KEYS.has(k))); }

  async fetch(r: GatewayRequest & { source: string; config: Record<string, unknown> }) {
    const op = await this.pick("fetch", r.source, r.config, r);
    return { data: await op.run({ r, args: this.clean(r.config), f: this.o.fetch, tokens: this.o.tokens }), costCents: 0 };
  }

  async call(r: GatewayRequest & { tool: string; args: Record<string, unknown> }) {
    const op = await this.pick("tool", r.tool, r.args, r);
    return { result: { op: op.name, ...(await op.run({ r, args: this.clean(r.args), f: this.o.fetch, tokens: this.o.tokens }) as Record<string, unknown>) }, costCents: 0 };
  }
}

/** Tokens from the DB: user connections (vault, refreshed) and the org Slack app's bot token (system agent vault). */
export function dbTokenSource(ctx: Ctx): TokenSource {
  return {
    async user(userId, connectionId) {
      const [c] = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, connectionId), eq(connections.state, "connected")));
      if (!c?.vaultItemId) return null;
      const item = await ctx.vault.get(userId, c.vaultItemId, { kinds: ["user"] }).catch(() => null);
      if (!item) return null;
      return freshOAuthValues(ctx, userId, c.vaultItemId, item).catch(() => item.values);
    },
    async slackBot(orgId) {
      const [c] = await ctx.db.select().from(orgConnections).where(and(eq(orgConnections.orgId, orgId), eq(orgConnections.provider, "slack_work"), eq(orgConnections.status, "active")));
      if (!c?.vaultItemId) return null;
      // The item must belong to an agent user of this org (the system agent), never to a person.
      const rows = await ctx.db.execute<{ user_id: string }>(sql`select v.user_id from vault_items v join users u on u.id = v.user_id where v.id = ${c.vaultItemId} and u.kind = 'agent' and u.org_id = ${orgId}`);
      const owner = rows[0]?.user_id;
      if (!owner) return null;
      const item = await ctx.vault.get(owner, c.vaultItemId, { kinds: ["system"] }).catch(() => null);
      return item?.values.bot_token ?? null;
    },
  };
}
