// Credential request flow (B6): instance asks → client fulfils → values go straight to the vault → instance fetches by secretRef.
import { isSocialProvider, type CredentialRequest } from "@hermes/protocol";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../context";
import { credentialRequests } from "../db/schema";
import { conflict, invalid, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { assertSafeTarget } from "../lib/safe-fetch";
import { canvasOrigin } from "./lms/canvas";
import { findDef, MULTI_ITEM, setConnection } from "./connections";

/** The connection a site login saved through a sheet joins (Settings → Connections → Saved site logins). */
export const SITE_LOGINS = "site_logins";
export const SITE_LOGINS_SCOPE = `connection:${SITE_LOGINS}`;
/**
 * `kind: "code"`: a one-time sign-in code the user reads off their phone / email / authenticator app for a page the
 * agent's browser is on (browser_vault enter_code). It rides the ordinary secure sheet (one masked "Verification code"
 * field, so every client already renders it), is stored under this service only until the instance reads it once, and
 * is deleted by that read (internal vault route): a code is never kept.
 */
export const ONE_TIME_CODE = "one_time_code";
export const ONE_TIME_CODE_SCOPE = "this one-time code";
const MAX_CODE_LENGTH = 32;

export const Field = z.object({ name: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/), label: z.string().min(1).max(200), secret: z.boolean() });
export const CreateRequest = z.object({
  service: z.string().trim().min(1).max(80),
  /** Required for a plain secret; a site login's fields are decided here (siteLoginRequest). */
  fields: z.array(Field).min(1).max(10).optional(),
  reason: z.string().trim().min(1).max(500),
  /** Optional: what it will be used for, shown to the user. */
  scope: z.string().trim().max(200).default(""),
  /** The site the login is for (shown to the user, stored on the vault item, checked when the instance reads it). */
  origin: z.string().trim().min(1).max(300).optional(),
  /** `site_login`: a website login saved into Saved site logins (the instance's browser_vault fills it there). */
  kind: z.enum(["secret", "site_login", "code"]).default("secret"),
});
export type CreateRequestBody = z.input<typeof CreateRequest>;
/**
 * The agent proposes which fields are secret, but the server decides: only identifier-like fields (and only when the
 * label doesn't say otherwise) may be shown in plain text or become the item's display name. Everything else is masked.
 */
const PLAIN_FIELD = /^(?:user(?:name)?|email|e-?mail|login|account|handle|site)$/i;
const SECRETISH = /pass|pwd|secret|token|otp|code|cvv|cvc|pin\b|key|2fa|mfa/i;
export const isSecretField = (f: { name: string; label?: string; secret: boolean }) => f.secret || !PLAIN_FIELD.test(f.name) || SECRETISH.test(f.label ?? "");

/**
 * The secret flag a request's field gets. A connection card's request (scope `connection:<id>`) follows the catalog
 * (packages/protocol/connections.json) for the fields the catalog defines: Custom API's name, base URL and header
 * template are plain text there, but the agent-field heuristic masked them (the header's label says "secret") and the
 * connection check then refused a name with a space. Any other field (agent-proposed) goes through isSecretField.
 */
export function fieldSecret(scope: string, f: { name: string; label?: string; secret: boolean }): boolean {
  if (scope.startsWith("connection:")) {
    const known = findDef(scope.slice("connection:".length))?.fields?.find((d) => d.name === f.name);
    if (known) return known.secret;
  }
  return isSecretField(f);
}

/**
 * The vault item / connection account name for stored values: the non-secret fields joined, except a Custom API, which
 * is named by its `name` field alone (its base URL and header template are plain text, but not a name). Both connect
 * paths (the sheet's fulfil and POST /v1/connections/:id) use it: setConnection replaces a multi-item by name, so the
 * same API connected either way must get the same name.
 */
export function connectionItemName(connId: string | null, fields: Array<{ name: string; secret: boolean }>, clean: Record<string, string>): string {
  if (connId === "custom_api" && clean.name) return clean.name;
  return fields.filter((f) => !f.secret).map((f) => clean[f.name]).filter(Boolean).join(" · ");
}

/** `origin` of the page the credential is for: http(s) only, reduced to scheme + host (+ port). */
export function normalizeOrigin(raw: string): string {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
    return u.origin;
  } catch { throw invalid("origin must be a web address like https://accounts.example.com"); }
}
/** Does a page at `page` match an item saved for `saved`? Same host or a subdomain of it. */
export function originMatches(saved: string, page: string): boolean {
  try {
    const a = new URL(saved).hostname, b = new URL(normalizeOrigin(page)).hostname;
    return b === a || b.endsWith(`.${a}`);
  } catch { return false; }
}

/** Shapes the provider's own credentials have, so a typo or a pasted sentence fails here and not on the first real call. */
const FORMATS: Record<string, Record<string, [RegExp, string]>> = {
  stripe: { api_key: [/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}$/, "a Stripe key starting with sk_ or rk_"] },
  sendgrid: { api_key: [/^SG\.[A-Za-z0-9_.-]{10,}$/, "a SendGrid API key starting with SG."] },
  twilio: { account_sid: [/^AC[0-9a-fA-F]{32}$/, "an Account SID starting with AC"] },
  telegram: { bot_token: [/^\d{1,}:[A-Za-z0-9_-]{3,}$/, "a bot token like 123456:ABC-DEF"] },
  zendesk: { email: [/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "an email address"] },
};

/**
 * Trims and checks what a person typed for a secret-type connection. Returns the cleaned values and, for saved site
 * logins, the site's origin (so the instance only hands the login to that site).
 */
/**
 * Network check of a cleaned connection's user-chosen host (cleanConnectionValues only checks its shape): a Canvas
 * domain must resolve to public addresses only (127.0.0.1.example.net passes the regex). 400 otherwise.
 */
export async function assertConnectionTarget(connectionId: string, values: Record<string, string>) {
  if (connectionId !== "canvas" || !values.domain) return;
  try { await assertSafeTarget(canvasOrigin(values.domain), { what: "domain" }); } catch {
    throw invalid("domain should be your school's Canvas address, like school.instructure.com");
  }
}

export function cleanConnectionValues(connectionId: string, fields: Array<{ name: string; secret: boolean }>, raw: Record<string, string>): { values: Record<string, string>; origin: string | null } {
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = (raw[f.name] ?? "").trim();
    if (!v) throw invalid(`Missing fields: ${f.name}`);
    if (/[\u0000-\u001f\u007f]/.test(v)) throw invalid(`${f.name} can't contain line breaks or control characters`);
    // API keys and tokens never contain spaces; passwords may.
    if (f.secret && f.name !== "password" && /\s/.test(v)) throw invalid(`${f.name} looks wrong: it contains spaces. Paste just the key or token.`);
    values[f.name] = v;
  }
  if (connectionId === "zendesk" && values.subdomain) {
    const sub = values.subdomain.replace(/^https?:\/\//i, "").replace(/\.zendesk\.com.*$/i, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9-]{1,63}$/i.test(sub)) throw invalid("subdomain should be the first part of your Zendesk address, like acme for acme.zendesk.com");
    values.subdomain = sub;
  }
  if (connectionId === "canvas" && values.domain) {
    const host = values.domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(host)) throw invalid("domain should be your school's Canvas address, like school.instructure.com");
    values.domain = host;
  }
  if (connectionId === "home_assistant" && values.url) {
    let u: URL;
    try { u = new URL(values.url); } catch { throw invalid("url should be your Home Assistant address, like https://example.ui.nabu.casa"); }
    if (u.protocol !== "https:") throw invalid("url must start with https://");
    values.url = u.origin + u.pathname.replace(/\/+$/, "");
  }
  for (const [name, [re, what]] of Object.entries(FORMATS[connectionId] ?? {})) if (values[name] && !re.test(values[name])) throw invalid(`${name} should be ${what}`);
  if (connectionId === "custom_api") {
    // base URL: https only, no credentials in it; header: `Name: … {secret} …` with the placeholder exactly once.
    let u: URL;
    try { u = new URL(values.base_url ?? ""); } catch { throw invalid("base_url should be the API's address, like https://api.example.com/v1"); }
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) throw invalid("base_url must start with https:// and carry no credentials, query or fragment");
    values.base_url = u.origin + u.pathname.replace(/\/+$/, "");
    const header = values.header ?? "";
    if (!/^[A-Za-z0-9-]{1,64}:\s*\S/.test(header) || header.split("{secret}").length !== 2) throw invalid("header should look like `Authorization: Bearer {secret}` or `X-API-Key: {secret}` (with {secret} exactly once)");
    if (!/^[\w .-]{1,40}$/.test(values.name ?? "")) throw invalid("name: 1-40 letters, digits, spaces, . - or _");
  }
  let origin: string | null = null;
  if (connectionId === "site_logins" && values.site) {
    origin = normalizeOrigin(values.site);
    values.site = new URL(origin).hostname;
  }
  return { values, origin };
}

const REQUEST_TTL_MS = 24 * 3600_000;
/** Requests an instance makes: the plugin waits 10 minutes, so a request never outlives the run that asked. */
export const INSTANCE_REQUEST_TTL_MS = 15 * 60_000;

/**
 * The server-decided shape of a site-login request: the site's host as the service, the Saved site logins scope, and
 * that connection's fields minus `site` (the site is the page the agent is on, filled in at fulfil time).
 */
export function siteLoginRequest(origin: string) {
  const o = normalizeOrigin(origin);
  const def = findDef(SITE_LOGINS);
  const fields = (def?.fields ?? [{ name: "username", label: "Username or email", secret: false }, { name: "password", label: "Password", secret: true }])
    .filter((f) => f.name !== "site").map((f) => ({ name: f.name, label: f.label, secret: f.secret }));
  return { origin: o, service: new URL(o).hostname, scope: SITE_LOGINS_SCOPE, fields };
}

/** The server-decided shape of a one-time-code request: one masked field, and a scope the sheet's note can quote. */
export function oneTimeCodeRequest() {
  return { scope: ONE_TIME_CODE_SCOPE, fields: [{ name: "code", label: "Verification code", secret: true }] };
}
const isOneTimeCode = (r: { scope: string }) => r.scope === ONE_TIME_CODE_SCOPE;

/** A site-login request's fields and values with the site added back from its origin (what Saved site logins stores). */
export function siteLoginValues(origin: string, fields: Array<{ name: string; label?: string; secret: boolean }>, values: Record<string, string>) {
  const site = new URL(normalizeOrigin(origin)).hostname;
  return {
    fields: fields.some((f) => f.name === "site") ? fields : [{ name: "site", label: "Website", secret: false }, ...fields],
    values: { ...values, site },
  };
}

type Row = typeof credentialRequests.$inferSelect;
const isSiteLogin = (r: { scope: string; origin: string | null }) => r.scope === SITE_LOGINS_SCOPE && !!r.origin;
/** A declined / cancelled request resets its connection card, except a multi-item one (one item per site or API). */
export const resetsCard = (scope: string) => scope.startsWith("connection:") && !MULTI_ITEM.has(scope.slice("connection:".length));
/** The person opened this sheet themselves from a Connections card: nothing asked them, so Activity shows no ask or decline. */
const selfOpenedCard = (r: { scope: string; createdBy: string }) => r.scope.startsWith("connection:") && r.createdBy.startsWith("device:");
export const requestDto = (r: Row): CredentialRequest => ({
  id: r.id, service: r.service, fields: (r.fields as Array<{ name: string; label: string; secret: boolean }>).map((f) => ({ ...f, secret: fieldSecret(r.scope, f) })),
  reason: r.reason, scope: r.scope, origin: r.origin, kind: isSiteLogin(r) ? "site_login" : "secret",
  status: r.status, createdAt: r.createdAt.toISOString(),
  ...(r.provider && isSocialProvider(r.provider) ? { provider: r.provider } : {}),
});

export async function createCredentialRequest(ctx: Ctx, userId: string, input: CreateRequestBody, createdBy: string, opts: { ttlMs?: number } = {}) {
  const body = CreateRequest.parse(input);
  let { service, scope } = body;
  let fields = body.fields;
  let origin = body.origin ? normalizeOrigin(body.origin) : null;
  if (body.kind === "site_login") {
    if (!body.origin) throw invalid("origin required for a site login");
    ({ origin, service, scope, fields } = siteLoginRequest(body.origin));
  } else if (body.kind === "code") {
    ({ scope, fields } = oneTimeCodeRequest());
  }
  if (!fields?.length) throw invalid("fields must name at least one value to collect");
  const now = ctx.clock.now();
  const [r] = await ctx.db.insert(credentialRequests).values({
    userId, service, fields: fields.map((f) => ({ ...f, secret: fieldSecret(scope, f) })), reason: body.reason, scope,
    origin, createdBy,
    createdAt: new Date(now), expiresAt: new Date(now + (opts.ttlMs ?? REQUEST_TTL_MS)),
  }).returning();
  if (!selfOpenedCard(r!)) await writeAudit(ctx.db, { userId, actor: createdBy, action: "credential_request.create", target: r!.id, meta: { service, scope } });
  await ctx.events.event(userId, "credential_request", requestDto(r!));
  return r!;
}

async function load(ctx: Ctx, userId: string, id: string) {
  const [r] = await ctx.db.select().from(credentialRequests).where(and(eq(credentialRequests.id, id), eq(credentialRequests.userId, userId)));
  if (!r) throw notFound("Credential request not found");
  if (r.status === "pending" && r.expiresAt.getTime() < ctx.clock.now()) {
    await ctx.db.update(credentialRequests).set({ status: "expired" }).where(eq(credentialRequests.id, r.id));
    r.status = "expired";
  }
  return r;
}

export async function getCredentialRequest(ctx: Ctx, userId: string, id: string) { return load(ctx, userId, id); }

export async function listCredentialRequests(ctx: Ctx, userId: string, status?: string) {
  const rows = await ctx.db.select().from(credentialRequests).where(eq(credentialRequests.userId, userId)).orderBy(desc(credentialRequests.createdAt)).limit(200);
  const now = ctx.clock.now();
  return rows
    .map((r) => (r.status === "pending" && r.expiresAt.getTime() < now ? { ...r, status: "expired" as const } : r))
    .filter((r) => !status || r.status === status)
    .map(requestDto);
}

export async function fulfilCredentialRequest(ctx: Ctx, userId: string, id: string, values: Record<string, string>, actor: string) {
  const r = await load(ctx, userId, id);
  if (r.status !== "pending") throw conflict(`Request is ${r.status}`);
  let fields = (r.fields as Array<{ name: string; label?: string; secret: boolean }>).map((f) => ({ ...f, secret: fieldSecret(r.scope, f) }));
  const missing = fields.filter((f) => typeof values[f.name] !== "string" || values[f.name] === "").map((f) => f.name);
  if (missing.length) throw invalid(`Missing fields: ${missing.join(", ")}`);
  // Connection cards (the Connections tab) get their values checked and normalized before they are stored.
  const connId = r.scope.startsWith("connection:") ? r.scope.slice("connection:".length) : null;
  // A site login asked for by the agent: the site is the page it was on, so it joins Saved site logins for that site only.
  if (connId === SITE_LOGINS && r.origin) ({ fields, values } = siteLoginValues(r.origin, fields, values));
  const cleaned = connId && findDef(connId)?.auth === "secret" ? cleanConnectionValues(connId, fields, values) : null;
  if (cleaned && connId) await assertConnectionTarget(connId, cleaned.values);
  const clean = cleaned?.values ?? Object.fromEntries(fields.map((f) => [f.name, values[f.name]!]));
  if (isOneTimeCode(r)) {
    // A code is short and has no line breaks; the page's own field decides what it accepts, so spaces and dashes the
    // person typed are kept for the instance to strip.
    const code = (clean.code ?? "").trim();
    if (!code || code.length > MAX_CODE_LENGTH || /[\u0000-\u001f\u007f]/.test(code)) throw invalid("Enter the code exactly as it was sent to you");
    clean.code = code;
  }
  // Non-secret fields name the item; for a site login that is "<site> · <username>", which keeps the same username on
  // two sites as two items (setConnection replaces multi-items by name).
  const nonSecret = connectionItemName(connId, fields, clean);
  const secretRef = await ctx.vault.put(userId, { service: connId ?? (isOneTimeCode(r) ? ONE_TIME_CODE : r.service), name: (nonSecret || r.service).slice(0, 120), origin: cleaned?.origin ?? r.origin, values: clean });
  const [done] = await ctx.db.update(credentialRequests).set({ status: "fulfilled", secretRef, resolvedAt: new Date(ctx.clock.now()) })
    .where(and(eq(credentialRequests.id, r.id), eq(credentialRequests.status, "pending"))).returning();
  if (!done) { await ctx.vault.delete(userId, secretRef); throw conflict("Request already handled"); }
  await writeAudit(ctx.db, { userId, actor, action: "credential_request.fulfil", target: r.id, meta: { service: r.service, secretRef } });
  if (r.scope.startsWith("connection:")) {
    await setConnection(ctx, userId, r.scope.slice("connection:".length), { state: "connected", account: nonSecret || null, vaultItemId: secretRef });
  }
  await ctx.events.event(userId, "credential_request", requestDto(done));
  return secretRef;
}

export async function declineCredentialRequest(ctx: Ctx, userId: string, id: string, actor: string) {
  const r = await load(ctx, userId, id);
  if (r.status !== "pending") throw conflict(`Request is ${r.status}`);
  const [done] = await ctx.db.update(credentialRequests).set({ status: "declined", resolvedAt: new Date(ctx.clock.now()) }).where(eq(credentialRequests.id, r.id)).returning();
  // Closing a sheet the person opened themselves is a cancel, not "You declined a login or key request".
  const action = selfOpenedCard(r) && actor.startsWith("device:") ? "credential_request.cancel" : "credential_request.decline";
  await writeAudit(ctx.db, { userId, actor, action, target: r.id });
  // Declining a (re)connect sheet never touches a credential the connection already has.
  await ctx.events.event(userId, "credential_request", requestDto(done!));
}

/**
 * "Continue with Google / Apple" on a website login (QA-160): the user will sign in on the real site themselves in the
 * browser view, so nothing is stored (no password, no token). The instance sees status `social` + the provider and hands
 * the cloud browser tab to the user; the browser session it keeps is the saved sign-in.
 */
export async function socialCredentialRequest(ctx: Ctx, userId: string, id: string, provider: string, actor: string, site?: string) {
  if (!isSocialProvider(provider)) throw invalid("Unknown sign-in provider");
  const r = await load(ctx, userId, id);
  if (r.status !== "pending") throw conflict(`Request is ${r.status}`);
  // The Connections card asks without a page (no origin): the user names the site there.
  const cardAsk = r.scope === SITE_LOGINS_SCOPE && !r.origin;
  if (!isSiteLogin(r) && !(cardAsk && site)) throw invalid("Only a website login can continue with a social account");
  const named = cardAsk && site ? siteLoginRequest(site) : null;
  const [done] = await ctx.db.update(credentialRequests).set({ status: "social", provider, resolvedAt: new Date(ctx.clock.now()), ...(named ? { origin: named.origin, service: named.service } : {}) })
    .where(and(eq(credentialRequests.id, r.id), eq(credentialRequests.status, "pending"))).returning();
  if (!done) throw conflict("Request already handled");
  await writeAudit(ctx.db, { userId, actor, action: "credential_request.social", target: r.id, meta: { service: r.service, provider } });
  await ctx.events.event(userId, "credential_request", requestDto(done));
}

/** The run that asked stopped or gave up waiting: the sheet closes everywhere and the request can't be fulfilled later. */
export async function cancelCredentialRequest(ctx: Ctx, userId: string, id: string, actor: string) {
  const r = await load(ctx, userId, id);
  if (r.status !== "pending") return requestDto(r);
  const [done] = await ctx.db.update(credentialRequests).set({ status: "cancelled", resolvedAt: new Date(ctx.clock.now()) })
    .where(and(eq(credentialRequests.id, r.id), eq(credentialRequests.status, "pending"))).returning();
  if (!done) return requestDto(await load(ctx, userId, id));
  await writeAudit(ctx.db, { userId, actor, action: "credential_request.cancel", target: r.id });
  if (resetsCard(r.scope)) await setConnection(ctx, userId, r.scope.slice("connection:".length), { state: "not_connected" });
  const dto = requestDto(done);
  await ctx.events.event(userId, "credential_request", dto);
  return dto;
}

/** One pending request per connection: a second Connect press declines the first so ghosts never pile up. */
export async function supersedePendingCredentialRequests(ctx: Ctx, userId: string, scope: string, actor: string) {
  const rows = await ctx.db.select().from(credentialRequests)
    .where(and(eq(credentialRequests.userId, userId), eq(credentialRequests.scope, scope), eq(credentialRequests.status, "pending")));
  for (const r of rows) {
    const [done] = await ctx.db.update(credentialRequests).set({ status: "declined", resolvedAt: new Date(ctx.clock.now()) })
      .where(and(eq(credentialRequests.id, r.id), eq(credentialRequests.status, "pending"))).returning();
    if (!done) continue;
    await writeAudit(ctx.db, { userId, actor, action: "credential_request.supersede", target: r.id, meta: { scope } });
    await ctx.events.event(userId, "credential_request", requestDto(done));
  }
}
