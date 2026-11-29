// W3.6 connections: registry, OAuth (PKCE) start/callback, Codex device code, Claude Code paste token, secrets, coding engine.
import { accessState, chooseCodingEngine, isLimited, type BrowserPresence, type Connection } from "@hermes/protocol";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { connectionFlows, connections, devices, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { bumpCounter } from "../lib/counter";
import { pkce, randomToken, safeEqual, sha256 } from "../lib/crypto";
import { conflict, HttpError, invalid, notConfigured, notFound } from "../lib/errors";
import { CHANNEL_PREFIX } from "../lib/events";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";
import { accountFromAccessToken, codexPoll, codexStart, decodeJwtClaims } from "../services/codex";
import { assertConnectionTarget, cleanConnectionValues, connectionItemName, createCredentialRequest, SITE_LOGINS_SCOPE, supersedePendingCredentialRequests } from "../services/credentials";
import { browserMatches, connectionsForCallback, DOCUSIGN_HOST, findDef, grantedScopes, isConfigured, listConnections, OAUTH_PROVIDERS, oauthScopes, oauthAccountLabel, oauthCredentials, oauthRedirectUri, pick, QR_LINK_MESSAGES, QR_LINK_PATHS, revokeCredential, setConnection, tokenRequest } from "../services/connections";
import { devicesOnline } from "../services/device-presence";
import { disconnectConnection } from "../services/disconnect";
import { maskEmail } from "../services/email";
import { notifyUser } from "../services/notify";
import { BOTFATHER_URL, checkOwnBotToken, findOwnStart, handleManagerUpdate, managedLinks, managerInfo, releasePreviousBot, suggestUsername, tg, WELCOME, webhookSecretOk, type TgUpdate } from "../services/telegram-manager";
import { getSettings } from "../services/settings";

/** The published Chrome Web Store item (live since 2026-11-21, 0.8.2); the same link as `CHROME_STORE_URL` in packages/ui lib/downloads.ts. */
export const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj";
const FLOW_TTL_MS = 15 * 60_000;
const NODE_PAIR_MESSAGE = "Open the Vixi AI app on your computer and sign in with this account. It connects by itself. If it shows a code, enter it under Settings → Add a computer.";
/** Install steps for auth "extension" (docs/BROWSER.md); clients render them as a numbered list. */
export const EXTENSION_STEPS: Record<"chrome" | "safari", string[]> = {
  chrome: [
    `On your computer, add Vixi AI for Chrome from the Chrome Web Store: ${CHROME_STORE_URL} (Edge, Brave and Arc work the same).`,
    "No Web Store? Download it from <site>/downloads, unzip it, open chrome://extensions, turn on Developer mode and click Load unpacked.",
    "Click the Vixi AI icon in the toolbar → Connect, then Allow in the tab that opens, or enter the code it shows here.",
  ],
  safari: [
    "Get Vixi AI for Mac from <site>/downloads and open it. Sign in with this account. It connects by itself.",
    "In the Vixi AI app on your Mac, open Connections → Safari and switch on Let Vixi use Safari.",
    "In Safari: Settings → Advanced → turn on \"Show features for web developers\", then Develop → \"Allow JavaScript from Apple Events\".",
    "The first time Vixi uses Safari, macOS asks to let Vixi AI Computer Use control Safari: click OK.",
  ],
};

type FlowRow = typeof connectionFlows.$inferSelect;

/** Claude Code token: `claude setup-token` (sk-ant-oat…) or an Anthropic API key (sk-ant-api…). */
export function classifyClaudeToken(token: string): { env: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"; account: string } | null {
  const t = token.trim();
  if (/^sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}$/.test(t)) return { env: "CLAUDE_CODE_OAUTH_TOKEN", account: "Claude subscription" };
  if (/^sk-ant-api\d{2}-[A-Za-z0-9_-]{20,}$/.test(t)) return { env: "ANTHROPIC_API_KEY", account: "Anthropic API key" };
  return null;
}

const stringify = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));

/** The OAuth flow's browser-binding cookie (set by POST /v1/connections/:id/start, read by the callback only). */
const OAUTH_BIND_COOKIE = "vixi_oauth_bind";
function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function closePage(title: string, ok: boolean, detail = "You can close this window and return to Vixi AI.") {
  const esc = title.replace(/[<>&"]/g, "");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc}</title>
<body style="font-family:system-ui;padding:32px;text-align:center;color:#14141f"><p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#6b6b80;margin:0 0 18px">Vixi AI</p><h2>${esc}</h2><p>${detail.replace(/[<>&"]/g, "")}</p>
<script>try{window.opener&&window.opener.postMessage({type:"hermes-oauth",ok:${ok}},"*")}catch(e){};setTimeout(function(){window.close()},800)</script></body>`;
}

/** Before anything is linked (OAUTH_CONNECT_CONFIRM): names the Vixi account the provider account is about to be linked to. No auto-close. */
function confirmPage(name: string, vixiAccount: string, continueUrl: string) {
  const esc = (t: string) => t.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect ${esc(name)}?</title>
<body style="font-family:system-ui;padding:32px;text-align:center;color:#14141f"><p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#6b6b80;margin:0 0 18px">Vixi AI</p><h2>Connect ${esc(name)}?</h2>
<p>The ${esc(name)} account you just signed in to will be linked to the Vixi account <b>${esc(vixiAccount)}</b>.</p><p>Continue only if that is your Vixi account. If someone sent you this link, close this window.</p>
<p><a href="${esc(continueUrl)}" style="display:inline-block;padding:10px 22px;border-radius:10px;background:#14141f;color:#fff;text-decoration:none">Continue</a></p></body>`;
}

/**
 * S9 (owner PDF p2-3): a paired browser stays "connected" while its pairing exists, even when its extension has not been
 * online for days ("Chrome is connected ✓ Chrome on Mac" for a stale pairing). Each paired browser gets its own online
 * state (the edge's presence key, else the last_seen window) and when it was last seen, so a client can say "not
 * connected right now" and offer Reconnect. The card's own state is unchanged: the pairing is still there.
 */
export async function withBrowserPresence(ctx: Ctx, userId: string, list: Connection[]): Promise<Connection[]> {
  if (!list.some((c) => c.kind === "extension" && c.state === "connected")) return list;
  const rows = await ctx.db.select({ id: devices.id, name: devices.name, os: devices.os, lastSeenAt: devices.lastSeenAt }).from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.platform, "browser"), isNull(devices.revokedAt)));
  const online = await devicesOnline(ctx, rows);
  return list.map((c) => {
    if (c.kind !== "extension" || c.state !== "connected") return c;
    const browsers: BrowserPresence[] = rows.filter((b) => browserMatches(c.id, b.os))
      .map((b) => ({ id: b.id, name: b.name, online: online.get(b.id) === true, lastSeenAt: b.lastSeenAt?.toISOString() ?? null }));
    return { ...c, browsers };
  });
}

export function connectionRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const now = () => ctx.clock.now();

  async function loadFlow(userId: string, connectionId: string, flowId: string): Promise<FlowRow> {
    const [f] = await ctx.db.select().from(connectionFlows)
      .where(and(eq(connectionFlows.id, flowId), eq(connectionFlows.userId, userId), eq(connectionFlows.connectionId, connectionId)));
    if (!f) throw notFound("Flow not found");
    if (f.state === "pending" && f.expiresAt.getTime() < now()) {
      await ctx.db.update(connectionFlows).set({ state: "expired" }).where(eq(connectionFlows.id, f.id));
      f.state = "expired";
    }
    return f;
  }

  app.get("/v1/connections", auth, async (req) => withBrowserPresence(ctx, userAuth(req).user.id, await listConnections(ctx, userAuth(req).user.id)));

  app.get("/v1/coding/engine", auth, async (req) => {
    const userId = userAuth(req).user.id;
    const conns = await listConnections(ctx, userId);
    const st = (id: string) => conns.find((c) => c.id === id)?.state ?? "not_connected";
    const has = (id: string) => st(id) === "connected" || st(id) === "needs_attention";
    const broken = (["claude_code", "codex"] as const).filter((id) => st(id) === "needs_attention");
    const settings = await getSettings(ctx.db, userId);
    const r = chooseCodingEngine({ claudeCode: has("claude_code"), codex: has("codex"), saved: settings.codingDefaultEngine, broken });
    return { engine: r.engine, needsChoice: r.needsChoice, connected: { claude_code: has("claude_code"), codex: has("codex") }, ...(r.fallbackFrom ? { fallbackFrom: r.fallbackFrom } : {}) };
  });

  app.post<{ Params: { id: string } }>("/v1/connections/:id/start", auth, async (req, reply) => {
    const userId = userAuth(req).user.id;
    const def = findDef(req.params.id);
    if (!def) throw notFound("Unknown connection");
    const body = parse(z.object({ access: z.string().max(40).optional() }), req.body);
    const expiresAt = new Date(now() + FLOW_TTL_MS);
    switch (def.auth) {
      case "oauth": {
        const provider = OAUTH_PROVIDERS[def.id];
        const creds = provider && oauthCredentials(ctx.env, provider);
        if (!provider || !creds) throw notConfigured(`${def.name} isn't available on this Vixi AI server yet.`);
        const [row] = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, def.id)));
        const want = body.access;
        const cap = want ? def.access?.find((a) => a.id === want) : undefined;
        if (want && !cap) throw invalid(`${def.name} has no access called "${want}"`);
        // An upgrade adds access to a working connection (UX-CONN-6): the card keeps working while the user decides, and
        // a cancelled or denied consent changes nothing. A needs_attention card is a full reconnect (E16).
        const held = row?.state === "connected" && !!row.vaultItemId;
        const limited = held && !!def.access?.length && isLimited(accessState(def, row!.scopes));
        const upgrade = held && (!!cap || limited) ? (want ?? "base") : null;
        const { verifier, challenge } = pkce();
        const state = randomToken(24);
        // Browser binding (security audit 2026-11-11): an HttpOnly cookie only this browser holds, checked at the callback.
        // A callback without it (the apps' system browser, or someone sent another person's connect link) gets a page
        // naming the Vixi account first (OAUTH_CONNECT_CONFIRM).
        const bind = randomToken(24);
        const [flow] = await ctx.db.insert(connectionFlows).values({
          userId, connectionId: def.id, kind: "oauth", oauthState: state, expiresAt,
          data: upgrade ? { verifier, upgrade, account: row!.account ?? null, bind: sha256(bind) } : { verifier, bind: sha256(bind) },
        }).returning({ id: connectionFlows.id });
        reply.header("set-cookie", `${OAUTH_BIND_COOKIE}=${bind}; Path=/v1/oauth/callback; Max-Age=${Math.floor(FLOW_TTL_MS / 1000)}; HttpOnly; Secure; SameSite=Lax`);
        const u = new URL(provider.authUrl);
        u.search = new URLSearchParams({
          client_id: creds.clientId, redirect_uri: oauthRedirectUri(ctx.env, def.id), response_type: "code", state,
          code_challenge: challenge, code_challenge_method: "S256", ...(provider.extra ?? {}),
          ...(upgrade && provider.incremental === "dropbox" ? { include_granted_scopes: "user" } : {}),
        }).toString();
        // First connect: read access only (just the asked-for read capability when the provider takes incremental consent, QA-078). Upgrade: the new capability (incremental providers) or read + writes already
        // on + the new one, so a re-consent never drops access the user gave before. A reconnect keeps the writes too.
        const scopes = oauthScopes(def, provider, upgrade ? { add: upgrade, granted: row!.scopes } : { add: want, granted: row?.vaultItemId ? row.scopes : null, only: cap && !cap.write ? cap.id : undefined });
        if (scopes.length) u.searchParams.set(provider.scopeParam ?? "scope", scopes.join(provider.scopeSep));
        // The card keeps its stored state (a working credential stays usable during a reconnect or an upgrade);
        // "Connecting…" is the client's own while its dialog is open. flowId lets it poll this flow's outcome and /cancel it.
        return { kind: "oauth", url: u.toString(), flowId: flow!.id, ...(upgrade ? { upgrade: true } : {}) };
      }
      case "telegram_bot": {
        // Guided Telegram bot (UX-CONN-7): no token paste with a manager bot, never a pairing code. A working bot keeps
        // working until the new one is claimed (the claim releases it).
        const code = randomToken(12);
        const manager = await managerInfo(ctx);
        if (manager) {
          const suggested = suggestUsername();
          const [f] = await ctx.db.insert(connectionFlows).values({ userId, connectionId: def.id, kind: "telegram_bot", data: { mode: "managed", code, suggested }, expiresAt }).returning({ id: connectionFlows.id });
          return { kind: "telegram_bot", mode: "managed", flowId: f!.id, suggested, expiresIn: FLOW_TTL_MS / 1000, ...managedLinks(manager.username, suggested, code) };
        }
        const [f] = await ctx.db.insert(connectionFlows).values({ userId, connectionId: def.id, kind: "telegram_bot", data: { mode: "own", code, offset: 0 }, expiresAt }).returning({ id: connectionFlows.id });
        return { kind: "telegram_bot", mode: "own", flowId: f!.id, botFatherUrl: BOTFATHER_URL, expiresIn: FLOW_TTL_MS / 1000 };
      }
      case "device_code": {
        if (def.id !== "codex") throw notConfigured(`${def.name} device-code login is not implemented`);
        // Each start opens a real device-authorization request at OpenAI: a few per person per 10 minutes is plenty.
        const rlKey = `${CHANNEL_PREFIX}:codex-start:${userId}`;
        const n = await bumpCounter(ctx.redis, rlKey, 600).catch(() => 0);
        if (n > 5) throw new HttpError(429, "rate_limited", "Too many sign-in attempts. Wait a few minutes and try again.", { retryAfterSec: 120 });
        const s = await codexStart(ctx);
        const [f] = await ctx.db.insert(connectionFlows).values({
          userId, connectionId: def.id, kind: "device_code", data: { deviceAuthId: s.deviceAuthId, userCode: s.userCode, interval: s.interval },
          expiresAt: new Date(now() + s.expiresIn * 1000),
        }).returning();
        return { kind: "device_code", userCode: s.userCode, verificationUri: s.verificationUri, flowId: f!.id, expiresIn: s.expiresIn, interval: s.interval };
      }
      case "paste_token": {
        const [f] = await ctx.db.insert(connectionFlows).values({ userId, connectionId: def.id, kind: "paste_token", expiresAt }).returning();
        return { kind: "paste_token", flowId: f!.id, fields: def.fields };
      }
      case "secret": {
        await supersedePendingCredentialRequests(ctx, userId, `connection:${def.id}`, `device:${userAuth(req).deviceId}`);
        const r = await createCredentialRequest(ctx, userId, {
          service: def.id, fields: def.fields ?? [{ name: "secret", label: def.name, secret: true }], reason: def.help ? `Connect ${def.name}. ${def.help}` : `Connect ${def.name}`, scope: `connection:${def.id}`,
        }, `device:${userAuth(req).deviceId}`);
        return { kind: "secret", requestId: r.id, fields: def.fields, ...(def.help ? { help: def.help } : {}) };
      }
      case "site_account": {
        // A shopping/food/rides/marketplace account (docs/SHOPPING.md): the same secure sheet as an agent's site login,
        // locked to the store's sign-in origin; fulfilled, it joins Saved site logins (filled on every site of the store).
        const origin = def.sites?.[0];
        if (!origin) throw invalid(`${def.name} has no site`);
        const r = await createCredentialRequest(ctx, userId, {
          kind: "site_login", origin, service: def.id, fields: [{ name: "username", label: "Username or email", secret: false }],
          reason: `Sign in to ${def.name} so Vixi can shop there for you.${def.help ? ` ${def.help}` : ""}`, scope: SITE_LOGINS_SCOPE,
        }, `device:${userAuth(req).deviceId}`);
        const fields = (r.fields as Array<{ name: string; label: string; secret: boolean }>);
        return { kind: "secret", requestId: r.id, fields, ...(def.help ? { help: def.help } : {}) };
      }
      case "shop_install":
        // Shopify Store Ops (docs/SHOPIFY.md): the client asks for the store address (POST /v1/shopify/connect/start) or a custom-app token.
        return {
          kind: "shop_install", oauthConfigured: !!(ctx.env.SHOPIFY_CLIENT_ID && ctx.env.SHOPIFY_CLIENT_SECRET),
          message: "Enter your store address (yourstore.myshopify.com) to install Vixi AI, or paste an Admin API access token from a custom app.",
        };
      case "node_pair":
        return { kind: "node_pair", message: NODE_PAIR_MESSAGE };
      case "extension": {
        const browser = def.id === "safari" ? "safari" : "chrome";
        const site = ctx.env.HERMES_WEB_URL.replace(/\/$/, "");
        return { kind: "extension", browser, installUrl: `${site}/downloads#${browser}`, steps: EXTENSION_STEPS[browser].map((s) => s.replace("<site>", site)) };
      }
      case "qr_link": {
        const path = QR_LINK_PATHS[def.id];
        if (!path || !isConfigured(ctx.env, def)) throw notConfigured(`${def.name} linking is not available on Vixi AI yet`);
        // The QR comes from the user's own instance; it reports the linked account back (/internal/instance/connections/:id/state).
        return { kind: "qr_link", via: "edge", path, message: QR_LINK_MESSAGES[def.id] ?? "" };
      }
      default:
        throw invalid(`${def.name} is managed on your phone`);
    }
  });

  app.post<{ Params: { id: string } }>("/v1/connections/:id/poll", auth, async (req) => {
    const userId = userAuth(req).user.id;
    const b = parse(z.object({ flowId: z.string().uuid() }), req.body);
    const f = await loadFlow(userId, req.params.id, b.flowId);
    // The flow's own outcome (not the card's state, which reads "connected" during a reconnect or an upgrade).
    if (f.state === "complete") {
      // A Telegram flow names the bot it connected (the row may still hold a previous one).
      const bot = f.kind === "telegram_bot" ? (f.data as { bot?: string }).bot : undefined;
      if (bot) return { state: "connected", account: `@${bot}` };
      const [row] = await ctx.db.select({ account: connections.account }).from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, req.params.id)));
      return { state: "connected", account: row?.account ?? undefined };
    }
    if (f.state === "claiming") return { state: "connecting" }; // a Telegram bot being stored: not connected until it is
    if (f.state !== "pending") { await dropOwnBotToken(userId, f); return { state: "not_connected", error: f.error ?? f.state }; }
    if (f.kind === "telegram_bot") return pollTelegram(userId, f);
    if (f.kind !== "device_code") return { state: "connecting" };
    const data = f.data as { deviceAuthId: string; userCode: string; interval: number };
    if (f.lastPolledAt && now() - f.lastPolledAt.getTime() < data.interval * 1000) return { state: "connecting" };
    await ctx.db.update(connectionFlows).set({ lastPolledAt: new Date(now()) }).where(eq(connectionFlows.id, f.id));
    const r = await codexPoll(ctx, data);
    if (r.state === "pending") return { state: "connecting" };
    if (r.state === "failed") {
      await ctx.db.update(connectionFlows).set({ state: "failed", error: r.error }).where(eq(connectionFlows.id, f.id));
      return { state: "not_connected", error: r.error };
    }
    const [claimed] = await ctx.db.update(connectionFlows).set({ state: "complete", data: {} })
      .where(and(eq(connectionFlows.id, f.id), eq(connectionFlows.state, "pending"))).returning();
    if (!claimed) return { state: "connected" };
    const account = r.account.email ?? (r.account.plan ? `ChatGPT ${r.account.plan}` : "ChatGPT");
    const ref = await ctx.vault.put(userId, { service: "codex", name: account, values: { "auth.json": r.authJson } });
    await setConnection(ctx, userId, "codex", { state: "connected", account, vaultItemId: ref });
    await writeAudit(ctx.db, { userId, actor: `device:${userAuth(req).deviceId}`, action: "connection.connect", target: "codex" });
    return { state: "connected", account };
  });

  app.post<{ Params: { id: string } }>("/v1/connections/:id/cancel", auth, async (req) => {
    const userId = userAuth(req).user.id;
    const b = parse(z.object({ flowId: z.string().uuid() }), req.body);
    const f = await loadFlow(userId, req.params.id, b.flowId);
    // Only the flow ends (a late popup can't connect after Cancel); the card keeps what it had. An own-bot flow's parked
    // token goes with it.
    if (f.state === "pending") {
      await dropOwnBotToken(userId, f);
      await ctx.db.update(connectionFlows).set({ state: "cancelled", data: {} }).where(eq(connectionFlows.id, f.id));
    }
    const c = (await listConnections(ctx, userId)).find((x) => x.id === req.params.id);
    return { state: c?.state ?? "not_connected" };
  });

  app.post<{ Params: { id: string } }>("/v1/connections/:id/complete", auth, async (req) => {
    const userId = userAuth(req).user.id;
    const def = findDef(req.params.id);
    if (!def) throw notFound("Unknown connection");
    const b = parse(z.object({ flowId: z.string().uuid().optional(), token: z.string().min(1).max(4000).optional(), values: z.record(z.string(), z.string().max(4000)).optional() }), req.body);
    if (def.auth === "paste_token") {
      const flow = b.flowId ? await loadFlow(userId, def.id, b.flowId) : null;
      if (flow && flow.state !== "pending") throw conflict(`Flow is ${flow.state}`);
      const token = b.token ?? b.values?.token;
      if (!token) throw invalid("token is required");
      const kind = classifyClaudeToken(token);
      if (!kind) throw invalid("That doesn't look like a `claude setup-token` token or an Anthropic API key");
      if (flow) await ctx.db.update(connectionFlows).set({ state: "complete" }).where(eq(connectionFlows.id, flow.id));
      const ref = await ctx.vault.put(userId, { service: def.id, name: kind.account, values: { [kind.env]: token.trim() } });
      await setConnection(ctx, userId, def.id, { state: "connected", account: kind.account, vaultItemId: ref });
    } else if (def.id === "codex" && b.values?.["auth.json"]) {
      // Imported from the user's own Codex login on their Mac (the desktop app reads ~/.codex/auth.json): same vault item the device-code flow writes.
      const authJson = b.values["auth.json"];
      let tokens: { access_token?: unknown; refresh_token?: unknown } | undefined;
      try { tokens = (JSON.parse(authJson) as { tokens?: typeof tokens }).tokens; } catch { /* handled below */ }
      if (typeof tokens?.access_token !== "string" || typeof tokens?.refresh_token !== "string") throw invalid("That isn't a Codex login file (~/.codex/auth.json signed in with ChatGPT)");
      const acct = accountFromAccessToken(tokens.access_token);
      const account = acct.email ?? (acct.plan ? `ChatGPT ${acct.plan}` : "ChatGPT");
      const ref = await ctx.vault.put(userId, { service: "codex", name: account, values: { "auth.json": authJson } });
      await setConnection(ctx, userId, "codex", { state: "connected", account, vaultItemId: ref });
    } else if (def.auth === "telegram_bot") {
      // Older clients (and API users) paste a bot token directly: connected right away, paired the legacy way (E14).
      const token = b.values?.bot_token ?? b.token;
      if (!token) throw invalid("bot_token is required");
      const ok = await checkOwnBotToken(ctx, token);
      if (!ok.ok) throw invalid(ok.message);
      const ref = await ctx.vault.put(userId, { service: def.id, name: `@${ok.username}`, values: { bot_token: token.trim(), bot_username: ok.username } });
      await setConnection(ctx, userId, def.id, { state: "connected", account: `@${ok.username}`, vaultItemId: ref });
    } else if (def.auth === "secret") {
      const fields = def.fields ?? [];
      const values = b.values ?? {};
      const missing = fields.filter((x) => !values[x.name]?.trim()).map((x) => x.name);
      if (missing.length) throw invalid(`Missing fields: ${missing.join(", ")}`);
      const { values: clean, origin } = cleanConnectionValues(def.id, fields, values);
      await assertConnectionTarget(def.id, clean);
      const account = connectionItemName(def.id, fields, clean) || null;
      const ref = await ctx.vault.put(userId, { service: def.id, name: account ?? def.name, origin, values: clean });
      await setConnection(ctx, userId, def.id, { state: "connected", account, vaultItemId: ref });
    } else {
      throw invalid(`${def.name} completes through its own flow`);
    }
    await writeAudit(ctx.db, { userId, actor: `device:${userAuth(req).deviceId}`, action: "connection.connect", target: def.id });
    return (await listConnections(ctx, userId)).find((c) => c.id === def.id);
  });

  app.delete<{ Params: { id: string } }>("/v1/connections/:id", auth, async (req, reply) => {
    const userId = userAuth(req).user.id;
    const def = findDef(req.params.id);
    if (!def) throw notFound("Unknown connection");
    await disconnectConnection(ctx, userId, def.id, `device:${userAuth(req).deviceId}`);
    return reply.status(204).send();
  });

  // OAuth redirect target (no bearer: the browser lands here; the `state` binds it to the user's flow).
  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string } }>("/v1/oauth/callback/:provider", async (req, reply) => {
    reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
    // Several connections may share one OAuth app's redirect URI (google + google_classroom): the flow says which.
    const ids = connectionsForCallback(req.params.provider);
    if (!ids.length || !findDef(req.params.provider) || !oauthCredentials(ctx.env, OAUTH_PROVIDERS[req.params.provider]!)) {
      return reply.status(404).send(closePage("Unknown connection", false));
    }
    const { code, state } = req.query;
    if (!state) return reply.status(400).send(closePage("Missing state", false));
    // The state binds the flow to its connection; connections that share a callback URL (YouTube → google) arrive here under that URL.
    const [f] = await ctx.db.select().from(connectionFlows)
      .where(and(eq(connectionFlows.oauthState, state), eq(connectionFlows.kind, "oauth"), inArray(connectionFlows.connectionId, ids)));
    if (!f || f.state !== "pending" || f.expiresAt.getTime() < now() || !f.userId) return reply.status(400).send(closePage("This link expired. Try connecting again.", false));
    const def = findDef(f.connectionId);
    const provider = OAUTH_PROVIDERS[f.connectionId];
    const creds = provider && oauthCredentials(ctx.env, provider);
    if (!def || !provider || !creds) return reply.status(404).send(closePage("Unknown connection", false));
    const userId = f.userId;
    const fdata = f.data as { verifier: string; upgrade?: string; account?: string | null; bind?: string };
    const upgrade = fdata.upgrade;
    const noChange = async (error: string, detail?: string) => {
      await ctx.db.update(connectionFlows).set({ state: "failed", error, data: {} }).where(eq(connectionFlows.id, f.id));
      return reply.status(error.startsWith("token_exchange") ? 502 : 400).send(closePage("No changes made", false, detail));
    };
    if (!code || req.query.error) {
      // A declined upgrade leaves the working connection exactly as it was (E3).
      if (upgrade) return noChange(req.query.error ?? "no_code");
      // Only the flow fails: a denied or abandoned reconnect proves nothing about the stored credential.
      await ctx.db.update(connectionFlows).set({ state: "failed", error: req.query.error ?? "no_code", data: {} }).where(eq(connectionFlows.id, f.id));
      return reply.status(400).send(closePage(`${def.name} was not connected`, false));
    }
    // Security audit 2026-11-11: the callback is bound to its flow only by `state`, and there is no browser session to bind
    // it to (clients hold bearer tokens; the desktop and mobile apps open the system browser). So the page itself says which
    // Vixi account is being linked: someone sent another person's connect link sees an account that is not theirs.
    const [owner] = await ctx.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    const vixiAccount = owner?.email ? maskEmail(owner.email) : "(unknown)";
    const bound = !!fdata.bind && safeEqual(sha256(readCookie(req.headers.cookie, OAUTH_BIND_COOKIE) ?? ""), fdata.bind);
    const qAll = parse(z.record(z.string(), z.unknown()), req.query ?? {});
    if (ctx.env.OAUTH_CONNECT_CONFIRM && !bound && qAll.confirm !== "1") {
      // Nothing is exchanged or stored until the person continues; the flow stays pending.
      return reply.send(confirmPage(def.name, vixiAccount, `${req.url}${req.url.includes("?") ? "&" : "?"}confirm=1`));
    }
    const res = await ctx.fetch(provider.tokenUrl, {
      ...tokenRequest(provider, creds, {
        grant_type: "authorization_code", code, redirect_uri: oauthRedirectUri(ctx.env, def.id),
        code_verifier: fdata.verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const tokens = (await res?.json().catch(() => ({}))) as Record<string, unknown> ?? {};
    if (upgrade && (!res || !res.ok || tokens.error || tokens.ok === false)) return noChange(`token_exchange_${res?.status ?? "unreachable"}`);
    if (!res || !res.ok || tokens.error || tokens.ok === false) {
      // The card keeps its state: a failed exchange says nothing about an earlier credential (the instance's auth-failed
      // and the refresh's invalid_grant flip one that is really broken).
      await ctx.db.update(connectionFlows).set({ state: "failed", error: `token_exchange_${res?.status ?? "unreachable"}`, data: {} }).where(eq(connectionFlows.id, f.id));
      return reply.status(502).send(closePage(`${def.name} could not be connected. Please try again.`, false));
    }
    // Slack user-token installs nest the token under authed_user; lift it so every provider stores access_token.
    const authed = tokens.authed_user as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | undefined;
    if (typeof tokens.access_token !== "string" && authed && typeof authed.access_token === "string") {
      tokens.access_token = authed.access_token;
      if (authed.refresh_token !== undefined) tokens.refresh_token = authed.refresh_token;
      if (authed.expires_in !== undefined) tokens.expires_in = authed.expires_in;
    }
    for (const k of provider.callbackParams ?? []) {
      const v = qAll[k];
      if (typeof v === "string" && v) tokens[k] = v;
    }
    if (provider.assumeExpiresIn && tokens.expires_in === undefined) tokens.expires_in = provider.assumeExpiresIn;
    const team = (tokens.team as { name?: unknown } | undefined)?.name;
    const idClaims = typeof tokens.id_token === "string" ? decodeJwtClaims(tokens.id_token) : {};
    const account = ((idClaims.email ?? idClaims.preferred_username ?? null) as string | null)
      ?? (typeof team === "string" ? team : null)
      ?? (provider.tokenAccount ?? []).map((k) => pick(tokens, k)).find(Boolean)
      ?? (typeof tokens.access_token === "string" ? await oauthAccountLabel(ctx, provider, tokens.access_token) : null);
    const granted = grantedScopes(tokens) ?? ["?"];
    if (upgrade) {
      // Signed in with another account (E4), or the provider gave back less than the stored grant: keep what works.
      if (fdata.account && account && account.toLowerCase() !== fdata.account.toLowerCase()) {
        return noChange("other_account", "That was a different account. No changes made.");
      }
      const [row] = await ctx.db.select({ scopes: connections.scopes }).from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, def.id)));
      if (!granted.includes("?")) {
        const got = accessState(def, granted);
        if (row?.scopes && !row.scopes.includes("?")) {
          const after = new Map(got.map((x) => [x.id, x.on]));
          if (accessState(def, row.scopes).some((x) => x.on && !after.get(x.id))) return noChange("narrower_grant");
        }
        // The user unticked the very access they were asked for (granular consent), or the provider handed back the old
        // scope set: nothing was allowed, so say so instead of "Access allowed" while the capability stays off.
        const added = upgrade === "base" ? !isLimited(got) : !!got.find((x) => x.id === upgrade)?.on;
        if (!added) return noChange("not_granted");
      }
    }
    // DocuSign: which environment signed this token in (demo or live), so the instance calls that one's userinfo.
    if (def.id === "docusign") tokens.oauth_host = DOCUSIGN_HOST;
    const values = stringify({ ...tokens, obtained_at: new Date(now()).toISOString() });
    // A token-scoped provider (GitHub, Dropbox, GitLab) issued a new token: end the one it replaces (setConnection only
    // forgets it). Never for shared grants: revoking the old Google/Slack token would end the new one too.
    if (provider.revoke?.scope === "token") {
      const [prev] = await ctx.db.select({ vaultItemId: connections.vaultItemId, account: connections.account }).from(connections)
        .where(and(eq(connections.userId, userId), eq(connections.connectionId, def.id)));
      const old = prev?.vaultItemId ? (await ctx.vault.get(userId, prev.vaultItemId, { kinds: ["user"] }).catch(() => null))?.values : null;
      if (old?.access_token && old.access_token !== values.access_token) {
        await revokeCredential(ctx, { userId, connectionId: def.id, vaultItemId: prev!.vaultItemId, account: prev!.account });
      }
    }
    const ref = await ctx.vault.put(userId, { service: def.id, name: account ?? def.name, values });
    await ctx.db.update(connectionFlows).set({ state: "complete", data: {} }).where(eq(connectionFlows.id, f.id));
    await setConnection(ctx, userId, def.id, { state: "connected", account, vaultItemId: ref, scopes: granted });
    if (def.id === "google" || def.id === "microsoft") void import("../services/calendar/sync").then((m) => m.initialSync(ctx, userId)).catch((e) => ctx.log.warn({ err: String(e) }, "calendar initial sync failed")); // TIME lane A
    await writeAudit(ctx.db, { userId, actor: "user", action: upgrade ? "connection.upgrade" : "connection.connect", target: def.id, ...(upgrade ? { meta: { access: upgrade } } : {}) });
    // The account owner hears about every new link (by push and by email; the open apps already get the `connection` event), so one they did not make is noticed.
    if (!upgrade) {
      const what = `${def.name}${account ? ` (${account})` : ""}`;
      void notifyUser(ctx, userId, {
        kind: "connection_connected", subject: `${def.name} connected`,
        text: `${what} was connected to your Vixi account. If this wasn't you, disconnect it in Vixi > Connections.`,
        url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/connections`, data: { connectionId: def.id },
      }).catch((err) => ctx.log.warn({ err: String(err) }, "connection notice failed"));
    }
    return reply.send(closePage(upgrade ? "Access allowed" : `${def.name} connected`, true,
      `${account ? `${account} is` : "It is"} now linked to the Vixi account ${vixiAccount}. You can close this window and return to Vixi AI.`));
  });

  // ---- Telegram bot (UX-CONN-7)

  /** The own-bot flow keeps its token in the vault (never in flow data); a flow that ends without connecting drops it. */
  async function dropOwnBotToken(userId: string, f: FlowRow) {
    const item = f.kind === "telegram_bot" ? (f.data as { vaultItemId?: string }).vaultItemId : undefined;
    if (item) await ctx.vault.delete(userId, item).catch(() => undefined);
  }

  async function pollTelegram(userId: string, f: FlowRow) {
    const c = (await listConnections(ctx, userId)).find((x) => x.id === "telegram");
    const data = f.data as { mode: "managed" | "own"; code: string; vaultItemId?: string; botUsername?: string; offset?: number };
    // Still pending: never echo the row's state, or re-connecting a connected bot would read as done at once (a managed
    // claim completes the flow, which the caller reports from the row).
    if (data.mode !== "own" || !data.vaultItemId) return { state: "connecting", step: data.mode === "own" ? "token" : undefined };
    const waiting = { state: "connecting", step: "start", bot: data.botUsername };
    // Telegram's getUpdates for the user's bot: at most every 2 s per flow.
    if (f.lastPolledAt && now() - f.lastPolledAt.getTime() < 2000) return waiting;
    await ctx.db.update(connectionFlows).set({ lastPolledAt: new Date(now()) }).where(eq(connectionFlows.id, f.id));
    const item = await ctx.vault.get(userId, data.vaultItemId, { kinds: ["user"] }).catch(() => null);
    const token = item?.values.bot_token;
    if (!token) return waiting;
    const seen = await findOwnStart(ctx, token, data.code, data.offset ?? 0);
    if (!seen.owner) {
      if (seen.offset !== data.offset) await ctx.db.update(connectionFlows).set({ data: { ...data, offset: seen.offset } }).where(eq(connectionFlows.id, f.id));
      return waiting;
    }
    const [claimed] = await ctx.db.update(connectionFlows).set({ state: "claiming" })
      .where(and(eq(connectionFlows.id, f.id), eq(connectionFlows.state, "pending"))).returning({ id: connectionFlows.id });
    if (!claimed) return waiting;
    let account = "";
    try {
      // Acknowledge the /start so the instance's first getUpdates doesn't see it again.
      await tg(ctx, token, "getUpdates", { offset: seen.offset, timeout: 0, limit: 1 });
      await ctx.vault.replace(userId, data.vaultItemId, { ...item!.values, owner_id: String(seen.owner.id) });
      await tg(ctx, token, "sendMessage", { chat_id: seen.owner.chatId, text: WELCOME });
      account = `@${data.botUsername ?? item!.values.bot_username ?? "bot"}`;
      await releasePreviousBot(ctx, userId);
      await setConnection(ctx, userId, "telegram", { state: "connected", account, vaultItemId: data.vaultItemId });
      await writeAudit(ctx.db, { userId, actor: "user", action: "connection.connect", target: "telegram" });
      await ctx.db.update(connectionFlows).set({ state: "complete", data: { mode: "own", bot: account.slice(1) } }).where(eq(connectionFlows.id, f.id));
    } catch (err) {
      await ctx.db.update(connectionFlows).set({ state: "failed", error: "claim_failed" }).where(eq(connectionFlows.id, f.id));
      throw err;
    }
    return { state: "connected", account };
  }

  // Own-bot flow: the token from @BotFather, checked live. Returns the link that sends `/start <code>` to the bot.
  app.post("/v1/connections/telegram/token", { ...auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const userId = userAuth(req).user.id;
    const b = parse(z.object({ flowId: z.string().uuid(), token: z.string().min(1).max(200) }), req.body);
    const f = await loadFlow(userId, "telegram", b.flowId);
    const data = f.data as { mode?: string; code?: string; vaultItemId?: string };
    if (f.state !== "pending" || f.kind !== "telegram_bot" || data.mode !== "own" || !data.code) throw conflict(`Flow is ${f.state}`);
    const ok = await checkOwnBotToken(ctx, b.token);
    if (!ok.ok) throw invalid(ok.message);
    await dropOwnBotToken(userId, f);
    const ref = await ctx.vault.put(userId, { service: "telegram", name: `@${ok.username}`, values: { bot_token: b.token.trim(), bot_username: ok.username } });
    await ctx.db.update(connectionFlows).set({ data: { mode: "own", code: data.code, botUsername: ok.username, vaultItemId: ref, offset: 0 } }).where(eq(connectionFlows.id, f.id));
    return { bot: ok.username, startLink: `https://t.me/${ok.username}?start=${data.code}` };
  });

  // Manager bot webhook (no bearer: Telegram calls it; the secret token header binds it to our manager bot).
  app.post("/v1/telegram/manager/webhook", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    const token = ctx.env.TELEGRAM_MANAGER_BOT_TOKEN;
    if (!token || !webhookSecretOk(token, req.headers["x-telegram-bot-api-secret-token"])) return reply.status(401).send({ ok: false });
    try { await handleManagerUpdate(ctx, (req.body ?? {}) as TgUpdate); } catch (e) { req.log.warn({ err: e }, "telegram manager update failed"); }
    return { ok: true };
  });
}
