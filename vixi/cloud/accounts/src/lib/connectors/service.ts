import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { connectorAccount, connectorAuthRequest } from "@/db/schema/app";
import { ApiError } from "@/lib/api";
import { logger } from "@/lib/logger";
import { ALIAS_ARGUMENT, connectorDef, isOffered, modelSchema, offeredConnectors, rankTools, toolDef, toolkitVersion, toolSchemaWire } from "./catalog";
import { toolContext } from "./http";
import { LINK_TTL_MS, mintLink, type LinkOptions } from "./oauth";
import { connectorAllowed, disabledTools, readPolicy, toolAllowed, type PolicyBody } from "./policy";
import { oauthApp } from "./providers";
import { ConnectorError, ProviderAuthError, type ConnectorDef, type JsonSchema } from "./types";
import { accessToken, GrantExpired, markExpired, openTokens, revokeAtProvider, type ConnectorAccountRow } from "./vault";

/**
 * What the agent's connector client asks of Vixi (hermes `tools/connectors/gateway/client.py` and
 * `tools/connectors/portal/client.py`): the app list, connection links, account status, tool search,
 * schemas and execution, the account inventory, and the user's rules. Every function takes the user
 * id the request was authenticated as; nothing reads another user's rows.
 */

// ── accounts ──────────────────────────────────────────────────────────────────────────────────────

async function accountsOf(userId: string, connector?: string): Promise<ConnectorAccountRow[]> {
  const where = connector
    ? and(eq(connectorAccount.userId, userId), eq(connectorAccount.connector, connector))
    : eq(connectorAccount.userId, userId);
  return getDb().select().from(connectorAccount).where(where).orderBy(desc(connectorAccount.createdAt));
}

/** The account a call runs as when none is named: the most recently connected active one. */
function defaultAccount(rows: readonly ConnectorAccountRow[]): ConnectorAccountRow | undefined {
  return rows
    .filter((r) => r.status === "active" && !r.disabled)
    .sort((a, b) => (b.connectedAt?.getTime() ?? 0) - (a.connectedAt?.getTime() ?? 0))[0];
}

export function accountWire(row: ConnectorAccountRow, defaultId: string | undefined) {
  return {
    connectionId: row.id,
    connector: row.connector,
    status: row.status,
    statusReason: row.statusReason,
    label: row.label || connectorDef(row.connector)?.name || row.connector,
    alias: row.alias,
    active: row.id === defaultId,
    disabled: row.disabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A pending account whose links all lapsed unused reads as expired (the agent's watcher stops on it). */
async function settleLapsed(row: ConnectorAccountRow): Promise<ConnectorAccountRow> {
  if (row.status !== "pending" || Date.now() - row.updatedAt.getTime() < LINK_TTL_MS) return row;
  const reqs = await getDb().select().from(connectorAuthRequest).where(eq(connectorAuthRequest.connectionId, row.id));
  if (reqs.some((r) => !r.usedAt && r.expiresAt.getTime() > Date.now())) return row;
  const [updated] = await getDb()
    .update(connectorAccount)
    .set({ status: "expired", statusReason: "The sign-in link expired before it was used." })
    .where(and(eq(connectorAccount.id, row.id), eq(connectorAccount.status, "pending")))
    .returning();
  return updated ?? row;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownAccount(userId: string, id: string): Promise<ConnectorAccountRow> {
  if (!UUID.test(id)) throw new ApiError(404, "connection_not_found", "No such connector account.");
  const row = (
    await getDb()
      .select()
      .from(connectorAccount)
      .where(and(eq(connectorAccount.id, id), eq(connectorAccount.userId, userId)))
      .limit(1)
  )[0];
  if (!row) throw new ApiError(404, "connection_not_found", "No such connector account.");
  return row;
}

/** GET /v1/connectors/accounts/:id — the row the agent's watcher polls while the user is at the provider. */
export async function accountStatus(userId: string, id: string) {
  const row = await settleLapsed(await ownAccount(userId, id));
  const siblings = await accountsOf(userId, row.connector);
  return accountWire(row, defaultAccount(siblings)?.id);
}

/** GET /api/v1/connectors/accounts — every account in use or being connected. */
export async function listAccounts(userId: string) {
  const rows = await accountsOf(userId);
  const fresh = Date.now() - LINK_TTL_MS;
  const shown = rows.filter((r) => r.connectedAt !== null || (r.status === "pending" && r.createdAt.getTime() > fresh));
  const defaults = new Map<string, string | undefined>();
  for (const r of shown) if (!defaults.has(r.connector)) defaults.set(r.connector, defaultAccount(rows.filter((x) => x.connector === r.connector))?.id);
  return { accounts: shown.map((r) => accountWire(r, defaults.get(r.connector))) };
}

const ALIAS = /^[\p{L}\p{N}][\p{L}\p{N} ._@+'-]{0,63}$/u;

export async function renameAccount(userId: string, id: string, alias: string) {
  const row = await ownAccount(userId, id);
  const name = alias.trim();
  if (!ALIAS.test(name)) throw new ApiError(400, "invalid_alias", "Names are 1 to 64 letters, digits, spaces and . _ @ + ' -");
  const taken = (await accountsOf(userId, row.connector)).some((r) => r.id !== row.id && !r.disabled && r.alias === name);
  if (taken) throw new ApiError(409, "alias_taken", "Another account of this app already has that name.");
  await getDb().update(connectorAccount).set({ alias: name }).where(eq(connectorAccount.id, row.id));
  const rows = await accountsOf(userId, row.connector);
  return accountWire({ ...row, alias: name }, defaultAccount(rows)?.id);
}

/** Disconnect: revoke at the provider where it can be, then delete the account and its tokens. */
export async function removeAccount(userId: string, id: string) {
  const row = await ownAccount(userId, id);
  // One provider account behind several apps (Gmail and Google Calendar) can share one grant at the
  // provider: revoking it would cut the others off too, so it is revoked with the last of them.
  const shared =
    row.providerAccountId !== null &&
    (await accountsOf(userId)).some(
      (r) => r.id !== row.id && r.provider === row.provider && r.providerAccountId === row.providerAccountId && !r.disabled && r.status === "active",
    );
  if (!shared) await revokeAtProvider(row);
  await getDb().delete(connectorAccount).where(eq(connectorAccount.id, row.id));
  return { connectionId: row.id, connector: row.connector, status: "removed" as const };
}

// ── the app list ──────────────────────────────────────────────────────────────────────────────────

export function catalogWire() {
  return {
    connectors: offeredConnectors().map((c) => ({ slug: c.slug, name: c.name, description: c.description, category: c.category, logoUrl: null })),
  };
}

/** GET /v1/connectors — one row per offered app: allowed by the rules, connected, its account's state. */
export async function listConnectors(userId: string, limit = 50, cursor?: string | null) {
  const policy = (await readPolicy(userId)).body;
  const rows = await accountsOf(userId);
  const offset = Math.max(0, Number.parseInt(cursor ?? "0", 10) || 0);
  const apps = offeredConnectors();
  const page = apps.slice(offset, offset + Math.min(Math.max(limit, 1), 100));
  const items = page.map((c) => {
    const mine = rows.filter((r) => r.connector === c.slug && !r.disabled && (r.connectedAt !== null || r.status === "pending"));
    const current = defaultAccount(mine) ?? mine[0];
    return {
      connector: c.slug,
      enabled: connectorAllowed(policy, c.slug),
      connected: mine.some((r) => r.status === "active"),
      ...(current ? { connectionStatus: current.status, statusReason: current.statusReason } : {}),
      disabledTools: disabledTools(policy, c.slug),
    };
  });
  const next = offset + page.length;
  return { items, nextCursor: next < apps.length ? String(next) : null };
}

export function toolsListing(slug: string) {
  const def = connectorDef(slug);
  if (!def || !isOffered(slug)) throw new ApiError(404, "connector_not_found", "No such connector.");
  const version = toolkitVersion(def);
  return {
    etag: `"${version}"`,
    body: {
      connector: def.slug,
      toolkitVersion: version,
      etag: `"${version}"`,
      tools: def.tools.map((t) => ({
        slug: t.slug,
        name: t.name,
        description: t.description,
        facet: t.facet,
        hints: [],
        categories: [def.category],
        noAuth: false,
        deprecated: false,
      })),
    },
  };
}

// ── connecting ────────────────────────────────────────────────────────────────────────────────────

export interface ConnectRequest extends LinkOptions {
  connectors: string[];
  reinitiate: boolean;
  alias?: string | null;
  connectionId?: string | null;
}

/** Drop connections that were started and never finished, once their links are long gone. */
async function sweepAbandoned(userId: string, connector: string): Promise<void> {
  await getDb()
    .delete(connectorAccount)
    .where(
      and(
        eq(connectorAccount.userId, userId),
        eq(connectorAccount.connector, connector),
        isNull(connectorAccount.connectedAt),
        inArray(connectorAccount.status, ["pending", "failed", "expired"]),
        lt(connectorAccount.createdAt, new Date(Date.now() - 4 * LINK_TTL_MS)),
      ),
    );
}

async function newAccount(userId: string, def: ConnectorDef, alias: string | null): Promise<ConnectorAccountRow> {
  await sweepAbandoned(userId, def.slug);
  // A started-but-unfinished connection of the same name is replaced, so its name is free again.
  if (alias) {
    await getDb()
      .delete(connectorAccount)
      .where(
        and(
          eq(connectorAccount.userId, userId),
          eq(connectorAccount.connector, def.slug),
          eq(connectorAccount.alias, alias),
          isNull(connectorAccount.connectedAt),
        ),
      );
  }
  const rows = await getDb()
    .insert(connectorAccount)
    .values({ userId, connector: def.slug, provider: def.provider, status: "pending", label: def.name, alias })
    .returning();
  const row = rows[0];
  if (!row) throw new Error("connector account insert returned nothing");
  return row;
}

async function connectOne(userId: string, slug: string, req: ConnectRequest, policy: PolicyBody) {
  const def = connectorDef(slug);
  if (!def || !isOffered(slug)) {
    return { connector: slug, status: "failed" as const, instruction: `Vixi does not offer an app called '${slug}'.` };
  }
  if (!connectorAllowed(policy, def.slug)) {
    return { connector: def.slug, status: "failed" as const, instruction: `${def.name} is turned off in your connector rules.` };
  }
  const rows = (await accountsOf(userId, def.slug)).filter((r) => !r.disabled);
  const alias = req.alias?.trim() || null;
  let target: ConnectorAccountRow | undefined;
  if (req.connectionId) {
    target = rows.find((r) => r.id === req.connectionId);
    if (!target) return { connector: def.slug, status: "failed" as const, statusReason: "That account no longer exists." };
  } else if (alias) {
    target = rows.find((r) => r.alias === alias) ?? rows.find((r) => !r.alias && r.label === alias && r.connectedAt);
  } else if (!req.reinitiate) {
    target = defaultAccount(rows);
  }
  if (target && target.status === "active" && !req.reinitiate) {
    return { connector: def.slug, status: "active" as const, connectionId: target.id, alias: target.alias };
  }
  const reinitiated = Boolean(target && req.reinitiate);
  if (target && target.status !== "active") {
    // The watcher reads this row: a repair starts from pending, not from the state it is repairing.
    [target] = await getDb()
      .update(connectorAccount)
      .set({ status: "pending", statusReason: null })
      .where(eq(connectorAccount.id, target.id))
      .returning();
  }
  const account = target ?? (await newAccount(userId, def, alias));
  const connectUrl = await mintLink(account, req);
  return {
    connector: def.slug,
    status: "initiated" as const,
    connectUrl,
    connectionId: account.id,
    alias: account.alias,
    instruction: `Open the link to let Vixi use ${def.name}.`,
    reinitiated,
  };
}

/** POST /v1/connectors/connections — a link per app, or `active` when the app is already connected. */
export async function connect(userId: string, req: ConnectRequest) {
  const policy = (await readPolicy(userId)).body;
  const results = [];
  for (const slug of req.connectors) results.push(await connectOne(userId, slug.toLowerCase(), req, policy));
  return {
    results,
    summary: {
      total: results.length,
      active: results.filter((r) => r.status === "active").length,
      initiated: results.filter((r) => r.status === "initiated").length,
      failed: results.filter((r) => r.status === "failed").length,
    },
  };
}

// ── tools ─────────────────────────────────────────────────────────────────────────────────────────

export interface SearchQuery {
  useCase: string;
  knownFields?: string | null;
}

/** POST /v1/connectors/search — the best tools for each use case, with their schemas and whether each app is connected. */
export async function search(userId: string, queries: SearchQuery[]) {
  const policy = (await readPolicy(userId)).body;
  const apps = offeredConnectors().filter((c) => connectorAllowed(policy, c.slug));
  const rows = await accountsOf(userId);
  const found: Record<string, ReturnType<typeof toolSchemaWire>> = {};
  const seen = new Set<string>();
  const results = queries.map((q, index) => {
    const hits = rankTools(`${q.useCase} ${q.knownFields ?? ""}`, apps).filter((h) => toolAllowed(policy, h.connector.slug, h.tool.slug));
    for (const h of hits) {
      found[h.tool.slug] = toolSchemaWire(h.connector, h.tool);
      seen.add(h.connector.slug);
    }
    return {
      index,
      useCase: q.useCase,
      tools: hits.map((h) => h.tool.slug),
      relatedTools: [],
      connectors: [...new Set(hits.map((h) => h.connector.slug))],
    };
  });
  const connections = [...seen].map((slug) => ({
    connector: slug,
    connected: rows.some((r) => r.connector === slug && r.status === "active" && !r.disabled),
    description: connectorDef(slug)?.description ?? "",
  }));
  const nextSteps = connections.some((c) => !c.connected)
    ? ["A call to an app that is not connected answers CONNECTION_REQUIRED; connect it with manage_connections, then call again."]
    : [];
  return { results, schemas: found, connections, nextSteps };
}

/** POST /v1/connectors/schemas */
export async function toolSchemas(userId: string, slugs: string[]) {
  const policy = (await readPolicy(userId)).body;
  const out: Record<string, ReturnType<typeof toolSchemaWire>> = {};
  const notFound: string[] = [];
  for (const slug of slugs) {
    const found = toolDef(slug);
    if (found && isOffered(found.connector.slug) && toolAllowed(policy, found.connector.slug, slug)) out[slug] = toolSchemaWire(found.connector, found.tool);
    else notFound.push(slug);
  }
  return { schemas: out, notFound, suggestions: {} };
}

/** Problems with `args` against a tool's schema: missing required fields and wrong types. */
export function argumentProblems(schema: { properties: Record<string, JsonSchema>; required?: string[] }, args: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const name of schema.required ?? []) {
    const v = args[name];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) problems.push(`${name} is required`);
  }
  for (const [name, v] of Object.entries(args)) {
    const prop = schema.properties[name];
    if (!prop || v === undefined || v === null) continue;
    const ok: Record<string, (x: unknown) => boolean> = {
      string: (x) => typeof x === "string" || typeof x === "number",
      integer: (x) => (typeof x === "number" && Number.isInteger(x)) || (typeof x === "string" && /^-?\d+$/.test(x)),
      number: (x) => typeof x === "number" || (typeof x === "string" && x.trim() !== "" && !Number.isNaN(Number(x))),
      boolean: (x) => typeof x === "boolean" || x === "true" || x === "false",
      array: (x) => Array.isArray(x) || typeof x === "string",
      object: (x) => typeof x === "object" && !Array.isArray(x),
    };
    if (prop.type && !ok[prop.type]?.(v)) problems.push(`${name} must be ${prop.type === "integer" ? "an integer" : `a ${prop.type}`}`);
    else if (prop.enum && !prop.enum.includes(v as string | number)) problems.push(`${name} must be one of ${prop.enum.join(", ")}`);
  }
  return problems;
}

export interface ExecuteCall {
  connector: string;
  tool: string;
  arguments: Record<string, unknown>;
}

async function reconnectError(userId: string, row: ConnectorAccountRow, def: ConnectorDef, link: LinkOptions): Promise<ConnectorError> {
  const connectUrl = await mintLink(row, link);
  return new ConnectorError("CONNECTION_EXPIRED", `The ${def.name} connection${row.alias ? ` '${row.alias}'` : ""} expired and must be reconnected.`, {
    connector: def.slug,
    connectUrl,
    connectionId: row.id,
  });
}

async function chooseAccount(userId: string, def: ConnectorDef, alias: string | undefined, link: LinkOptions): Promise<ConnectorAccountRow> {
  const rows = (await accountsOf(userId, def.slug)).filter((r) => !r.disabled && r.connectedAt !== null);
  const active = rows.filter((r) => r.status === "active");
  if (alias) {
    const named = rows.find((r) => r.alias === alias) ?? rows.find((r) => !r.alias && r.label === alias);
    if (named?.status === "active") return named;
    if (named) throw await reconnectError(userId, named, def, link);
    if (active.length) {
      throw new ConnectorError("ALIAS_UNKNOWN", `No ${def.name} account is called '${alias}'.`, {
        connector: def.slug,
        details: { kind: "account_choice", accounts: active.map((r) => r.alias ?? r.label) },
      });
    }
  }
  const chosen = defaultAccount(rows);
  if (chosen) return chosen;
  const lapsed = rows.find((r) => ["expired", "revoked", "inactive", "failed"].includes(r.status));
  if (lapsed) throw await reconnectError(userId, lapsed, def, link);
  const fresh = await newAccount(userId, def, alias ?? null);
  throw new ConnectorError("CONNECTION_REQUIRED", `${def.name} is not connected for this account.`, {
    connector: def.slug,
    connectUrl: await mintLink(fresh, link),
    connectionId: fresh.id,
  });
}

/** POST /v1/connectors/execute — run one tool as one of the user's accounts. */
export async function execute(userId: string, call: ExecuteCall, link: LinkOptions) {
  const found = toolDef(call.tool);
  if (!found || found.connector.slug !== call.connector.toLowerCase() || !isOffered(found.connector.slug)) {
    throw new ConnectorError("TOOL_NOT_FOUND", `${call.connector} has no tool ${call.tool}.`, { connector: call.connector });
  }
  const { connector: def, tool } = found;
  const policy = (await readPolicy(userId)).body;
  if (!toolAllowed(policy, def.slug, tool.slug)) {
    throw new ConnectorError("TOOL_NOT_ALLOWED", `${tool.name} in ${def.name} is turned off in your connector rules.`, { connector: def.slug });
  }
  const { [ALIAS_ARGUMENT]: rawAlias, ...args } = call.arguments ?? {};
  const problems = argumentProblems(modelSchema(tool), args);
  if (problems.length) throw new ConnectorError("INVALID_ARGUMENTS", `Invalid arguments: ${problems.join("; ")}.`, { connector: def.slug });
  const alias = typeof rawAlias === "string" && rawAlias.trim() ? rawAlias.trim() : undefined;
  const account = await chooseAccount(userId, def, alias, link);
  const app = oauthApp(account.provider);
  if (!app) throw new ConnectorError("TOOL_NOT_FOUND", `Vixi does not offer ${def.name} right now.`, { connector: def.slug });

  const runAs = async (force: boolean) => tool.run(toolContext(await accessToken(account.id, { force }), app.apiOrigins, def.name), args);
  let data: unknown;
  try {
    try {
      data = await runAs(false);
    } catch (err) {
      if (!(err instanceof ProviderAuthError)) throw err;
      // The provider rejected the token: refresh once and try again.
      data = await runAs(true);
    }
  } catch (err) {
    if (err instanceof ProviderAuthError || err instanceof GrantExpired) {
      if (err instanceof ProviderAuthError) await markExpired(account.id, "The app no longer accepts this connection.");
      throw await reconnectError(userId, account, def, link);
    }
    if (err instanceof ConnectorError) throw err;
    logger.warn({ err: err instanceof Error ? err.message : err, tool: tool.slug }, "connector: tool failed");
    throw new ConnectorError("PROVIDER_ERROR", `${def.name} could not complete ${tool.name}.`, { connector: def.slug });
  }
  await getDb().update(connectorAccount).set({ lastUsedAt: new Date() }).where(eq(connectorAccount.id, account.id));
  return { result: { connector: def.slug, tool: tool.slug, data, account: account.alias } };
}

// ── tokens for the agent's own tools ──────────────────────────────────────────────────────────────

/**
 * Services the agent's plugins call with a raw access token (`vixi_planner` connectors.py, the study
 * plugin's token provider): the connector whose account serves it, and the scopes the token must carry.
 */
const TOKEN_SERVICES: Record<string, { connector: string; needs: string[] }> = {
  "google-calendar": { connector: "googlecalendar", needs: ["calendar"] },
  "google-tasks": { connector: "googletasks", needs: ["tasks"] },
  gmail: { connector: "gmail", needs: ["gmail.readonly"] },
  "google-classroom": { connector: "googleclassroom", needs: ["classroom.courses.readonly", "classroom.coursework.me.readonly"] },
  "microsoft-calendar": { connector: "outlook", needs: ["calendars.readwrite"] },
  "outlook-mail": { connector: "outlook", needs: ["mail.read"] },
  todoist: { connector: "todoist", needs: ["data:read_write"] },
  // Development only: offered when CONNECTORS_MOCK_URL is set.
  mockapp: { connector: "mockapp", needs: ["notes"] },
};
const TOKEN_SERVICE_ALIASES: Record<string, string> = { google_classroom: "google-classroom" };

/** Granted scopes that include a needed one. */
const IMPLIED: Record<string, string[]> = {
  "gmail.readonly": ["gmail.modify", "https://mail.google.com/"],
  "mail.read": ["mail.readwrite"],
  "calendars.read": ["calendars.readwrite"],
};

const normScope = (scope: string) =>
  scope
    .replace(/^https:\/\/www\.googleapis\.com\/auth\//, "")
    .replace(/^https:\/\/graph\.microsoft\.com\//, "")
    .toLowerCase();

export function scopesCover(granted: readonly string[], needs: readonly string[]): boolean {
  const have = new Set(granted.map(normScope));
  return needs.every((n) => have.has(n) || (IMPLIED[n] ?? []).some((alt) => have.has(alt)));
}

/** GET /api/internal/connectors/:service/token — a fresh access token for one of the user's accounts. */
export async function serviceToken(userId: string, rawService: string, accountName: string | null) {
  const service = TOKEN_SERVICE_ALIASES[rawService] ?? rawService;
  const spec = TOKEN_SERVICES[service];
  const def = spec ? connectorDef(spec.connector) : undefined;
  if (!spec || !def || !isOffered(def.slug)) throw new ApiError(404, "not_connected", `Vixi does not connect '${rawService}'.`);
  if (!connectorAllowed((await readPolicy(userId)).body, def.slug)) {
    throw new ApiError(403, "connector_disabled", `${def.name} is turned off in your connector rules.`);
  }
  const rows = (await accountsOf(userId, def.slug)).filter((r) => !r.disabled && r.connectedAt !== null);
  const named = accountName ? rows.filter((r) => r.alias === accountName || r.label === accountName) : rows;
  const account = defaultAccount(named);
  if (!account) {
    if (named.length) throw new ApiError(409, "reconnect_required", `The ${def.name} connection expired; reconnect it.`);
    throw new ApiError(404, "not_connected", `${def.name} is not connected.`);
  }
  if (!scopesCover(account.scopes, spec.needs)) {
    throw new ApiError(409, "reconnect_required", `The ${def.name} connection lacks a permission this needs; reconnect it.`);
  }
  let token: string;
  try {
    token = await accessToken(account.id);
  } catch (err) {
    if (err instanceof GrantExpired) throw new ApiError(409, "reconnect_required", `The ${def.name} connection expired; reconnect it.`);
    throw err;
  }
  const [fresh] = await getDb().update(connectorAccount).set({ lastUsedAt: new Date() }).where(eq(connectorAccount.id, account.id)).returning();
  const expiresAt = fresh ? openTokens(fresh)?.expiresAt : undefined;
  return {
    service,
    connectionId: account.id,
    body: {
      access_token: token,
      ...(expiresAt ? { expires_at: Math.floor(expiresAt / 1000) } : {}),
      account: account.alias ?? account.label,
    },
  };
}
