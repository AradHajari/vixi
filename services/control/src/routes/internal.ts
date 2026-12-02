// Internal endpoints: instance → control (`Instance <token>`) and edge → control (`Edge <secret>`).
import { ActivitySnapshot, autoAllowList, NodeApprovalEvent, planModelTiers, ReminderDoneEvent, SessionApprovalModeEvent, SessionSteeredEvent, SwarmAskAccountEvent, SwarmAskDoneAccountEvent } from "@hermes/protocol";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sendExpoPush } from "../services/push";
import type { Ctx } from "../context";
import { automationRuns, automations, connections, devices, planState } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { forbidden, invalid, notFound, unauthorized } from "../lib/errors";
import { sha256 } from "../lib/crypto";
import { CHANNEL_PREFIX } from "../lib/events";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";
import { cancelCredentialRequest, CreateRequest, createCredentialRequest, getCredentialRequest, INSTANCE_REQUEST_TTL_MS, ONE_TIME_CODE, originMatches, requestDto } from "../services/credentials";
import { CompletePayment, ProposePayment } from "@hermes/protocol";
import { loadBrowserSession, saveBrowserSession } from "../services/browser-sessions";
import { cancelPayment, completePayment, getInstancePayment, instanceDto, proposePayment } from "../services/payments";
import { findDef, freshOAuthValues, listConnections, MULTI_ITEM, OAUTH_PROVIDERS, setConnection, siteAccountFor, siteAccountHosts } from "../services/connections";
import { instanceState } from "../services/orchestrator";
import { backupsConfigured, mintBackupCredentials } from "../services/backup-credentials";
import { devExtraTiers, effectivePlan, grantModels, modelGrant } from "../services/plan";
import { applyEntitlements } from "../services/entitlements";
import { getSettings } from "../services/settings";
import { applySessionReport, indexForInstance, notifyHelperAsk, notifyNodeApproval, openHelperAsk, SessionReports, settleHelperAsk } from "../services/sessions";
import { attentiveDevices, setViewing, stampDeviceSeen } from "../services/device-presence";
import { createLink, listLinks, resolveToken, revokeForFile, revokeLink } from "../services/file-links";
import { FILE_ID_RE } from "@hermes/protocol";
import { deviceSeen } from "../services/automations/devices"; // docs/TIME.md lane B2

/**
 * Whether control itself holds the chat as Auto (security audit 2026-11-11: a payment's `auto` flag is the instance's claim).
 * An automation run's chat has the mode recorded on the automation (`action.mode`); every other chat follows the user's
 * default mode in Settings. A per-chat Auto pick under an Ask/Smart default lives only on the instance, so a mismatch
 * is only audited (payment.auto_claim_unconfirmed), never refused: Auto accepts everything.
 */
export async function chatIsAuto(ctx: Ctx, userId: string, sessionId: string | null): Promise<boolean> {
  if (sessionId) {
    const runId = sessionId.startsWith("vixiauto_") ? z.string().uuid().safeParse(sessionId.slice(9)) : null;
    const [a] = await ctx.db.select({ action: automations.action }).from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
      .where(and(eq(automationRuns.userId, userId), runId?.success ? or(eq(automationRuns.sessionId, sessionId), eq(automationRuns.id, runId.data)) : eq(automationRuns.sessionId, sessionId))).limit(1);
    if (a?.action.mode) return a.action.mode === "auto";
  }
  return (await getSettings(ctx.db, userId)).reviewMode === "auto";
}

/** A `swarm_ask` body (the ask as the instance shaped it, SWARM.md §14.2) is at most this big. */
export const SWARM_ASK_MAX_BYTES = 8 * 1024;

export function internalRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const inst = { preHandler: hooks.requireInstance };
  const edge = { preHandler: hooks.requireEdge };
  const actor = (id: string) => `instance:${id}`;

  // ---- instance ----
  // Nudge the owner's clients (control room: a Mac is asking to act). Only the node_approval kind may be relayed; the body is
  // a pending count, never content. `sockets` = edges that held a client connection for the user (0: nobody to ask).
  app.post("/internal/instance/events", inst, async (req) => {
    const b = parse(z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("node_approval"), body: NodeApprovalEvent }),
      // A scheduled job (reminder) finished in its own chat: a short summary and the chat id, so clients can toast and open it.
      z.object({ kind: z.literal("reminder_done"), body: ReminderDoneEvent }),
      // "Notify me when this chat finishes" (swarm session_watch, docs/SWARM.md §7): same body, its own push title.
      z.object({ kind: z.literal("watch_done"), body: ReminderDoneEvent }),
      // A chat's approval mode changed on one device: the others refetch it (body = the chat id only).
      z.object({ kind: z.literal("session.approval_mode"), body: SessionApprovalModeEvent }),
      // A device steered a running turn: the others show the text now, not when the turn ends (QA-168).
      z.object({ kind: z.literal("session.steered"), body: SessionSteeredEvent }),
      // SWARM.md §14.2: a helper's approval or question opened in a chat (any depth), and its settling, however answered.
      // Published as `swarm.ask` / `swarm.ask.done` to every screen of the person; the ask is pushed once (helper_input).
      z.object({ kind: z.literal("swarm_ask"), body: SwarmAskAccountEvent.refine((x) => Buffer.byteLength(JSON.stringify(x)) <= SWARM_ASK_MAX_BYTES, "ask too large") }),
      z.object({ kind: z.literal("swarm_ask_done"), body: SwarmAskDoneAccountEvent }),
    ]), req.body);
    const userId = instanceAuth(req).userId;
    if (b.kind === "swarm_ask" && !(await openHelperAsk(ctx, userId, b.body))) return { sockets: 0, settled: true };
    if (b.kind === "swarm_ask_done") await settleHelperAsk(ctx, userId, b.body);
    // Clients toast a watch like a reminder (same frame: chat id + summary, Open goes to that chat).
    const kind = b.kind === "watch_done" ? "reminder_done" : b.kind === "swarm_ask" ? "swarm.ask" : b.kind === "swarm_ask_done" ? "swarm.ask.done" : b.kind;
    const heard = await ctx.events.event(userId, kind, b.body);
    // `sockets` = the person's own app devices with a live socket (not computers, not browser extensions): who can SEE it.
    // The asking computer's own socket keeps an edge subscribed, so the subscriber count alone says nothing.
    const sockets = heard ? await attentiveDevices(ctx, userId).catch(() => heard) : 0;
    if (b.kind === "node_approval") void notifyNodeApproval(ctx, userId, b.body).catch((err) => req.log.warn({ err: String(err) }, "node approval push failed"));
    if (b.kind === "reminder_done") {
      // Nobody watching (or on a phone): push, so a reminder is never silent.
      await sendExpoPush(ctx, { userId, title: "Vixi AI reminder", body: b.body.summary || "Your scheduled task finished.", url: `/app?s=${encodeURIComponent(b.body.sessionId)}`, kind: "reminder_done", data: { sessionId: b.body.sessionId } }).catch(() => 0);
    } else if (b.kind === "watch_done") {
      await sendExpoPush(ctx, { userId, title: "Vixi AI: chat finished", body: b.body.summary || "A chat you asked about finished.", url: `/app?s=${encodeURIComponent(b.body.sessionId)}`, kind: "session_done", data: { sessionId: b.body.sessionId } }).catch(() => 0);
    } else if (b.kind === "swarm_ask") {
      const body = b.body;
      void notifyHelperAsk(ctx, userId, body).then(
        (r) => req.log.info({ userId, sessionId: body.sessionId, requestId: body.ask.request_id, ...r }, "helper_input push"),
        (err) => req.log.warn({ err: String(err) }, "helper ask push failed"),
      );
    }
    return { sockets };
  });

  // Cross-device sessions: the sidecar reports session title/origin/run state and deleted ids (batched, <=100 each); each
  // applied row is pushed to the owner's sockets as `events/session.activity`, each removed one as `events/session.deleted`.
  app.post("/internal/instance/sessions", inst, async (req) => {
    const b = parse(SessionReports, req.body);
    return applySessionReport(ctx, instanceAuth(req).userId, b);
  });

  // The index as control holds it, for the sidecar's periodic reconcile (heals deletes/renames done outside the tunnel).
  app.get("/internal/instance/sessions", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { sessions: await indexForInstance(ctx, instanceAuth(req).userId) };
  });

  app.post("/internal/instance/activity", inst, async (req, reply) => {
    const s = parse(ActivitySnapshot, req.body);
    if (s.instanceId !== instanceAuth(req).id) throw forbidden("Snapshot for another instance");
    await ctx.orchestrator.recordSnapshot(instanceAuth(req), s);
    return reply.status(204).send();
  });

  /**
   * What the instance applies itself: approval mode → Hermes `approvals.mode`, and the plan's models → Hermes'
   * default model + the provider's model list (docs/BILLING.md), and the user's time zone → Hermes `timezone:`
   * (tz_config.py). Never secrets.
   */
  app.get("/internal/instance/settings", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const userId = instanceAuth(req).userId;
    const [s, plan, grant, [ps]] = await Promise.all([getSettings(ctx.db, userId), effectivePlan(ctx.db, userId, ctx.clock.now()), modelGrant(ctx.db, userId, ctx.clock.now()),
      ctx.db.select({ keyPlan: planState.keyPlan }).from(planState).where(eq(planState.userId, userId))]);
    // The models the LiteLLM key really has (plan_state.key_plan), not the live grant: a plan or role change that the key
    // has not caught up with yet would otherwise make every turn fail with "model not allowed". The key is updated now.
    const keyModels = grantModels(ps?.keyPlan ?? null);
    if (ps?.keyPlan !== grant.id && (await ctx.redis.set(`${CHANNEL_PREFIX}:settings-apply:${userId}`, "1", "PX", 60_000, "NX").catch(() => null))) void applyEntitlements(ctx, userId, "system:settings").catch((err) => ctx.log.warn({ err: String(err), userId }, "settings: apply plan failed"));
    const m0 = keyModels ?? grant.models; const m = { ...m0, allowed: [...new Set([...m0.allowed, ...Object.values(devExtraTiers())])] }; // the org plan's models while the user holds a paid org seat (Vixi AI for Work)
    // modelTiers: the named options (Smart / Fast) this plan allows, tier -> model: the per-chat picker and each helper's
    // `tier` offer only these (the plan gate; the plan's model key refuses any other model anyway).
    return { approvalMode: s.reviewMode, autoAllow: autoAllowList(s.autoAllow), plan, model: m.default, models: [...m.allowed], modelTiers: { ...planModelTiers(m), ...devExtraTiers() }, timeZone: s.timeZone, compactionLimit: s.compactionLimit };
  });

  // Short-lived R2 credentials for this instance's own backup prefix, fetched by the agent right before each restic run
  // (services/backup-credentials.ts; security audit 2026-11-11 Gateways #1). 404 when backups are off.
  app.get("/internal/instance/backup-credentials", { preHandler: hooks.requireInstance, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (!backupsConfigured(ctx.env)) throw notFound("Backups are not configured");
    return mintBackupCredentials(ctx, instanceAuth(req).id);
  });

  // Display names of the user's paired computers and browsers (Devices > Rename). The instance shows these instead of hostnames.
  app.get("/internal/instance/devices", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const rows = await ctx.db.select({ id: devices.id, name: devices.name, platform: devices.platform }).from(devices)
      .where(and(eq(devices.userId, instanceAuth(req).userId), isNull(devices.revokedAt), inArray(devices.platform, ["node", "browser"])));
    return { devices: rows };
  });

  app.post("/internal/instance/credential-requests", inst, async (req) => {
    const b = parse(CreateRequest, req.body);
    // The agent reaches a connection only through kind "site_login": it can't open, say, a Telegram card's sheet.
    if (b.scope.startsWith("connection:")) throw invalid("scope can't name a connection; use kind site_login for a website login");
    const r = await createCredentialRequest(ctx, instanceAuth(req).userId, b, actor(instanceAuth(req).id), { ttlMs: INSTANCE_REQUEST_TTL_MS });
    return { id: r.id };
  });

  app.get<{ Params: { id: string } }>("/internal/instance/credential-requests/:id", inst, async (req) => {
    const r = await getCredentialRequest(ctx, instanceAuth(req).userId, parse(z.string().uuid(), req.params.id));
    return { status: r.status, kind: requestDto(r).kind, ...(r.provider ? { provider: r.provider } : {}), ...(r.secretRef ? { secretRef: r.secretRef } : {}) };
  });

  /** QA-160: a sign-in the user did themselves in the cloud browser; its site cookies are kept, encrypted, per user. */
  app.post("/internal/instance/browser-sessions", inst, async (req) => {
    const b = parse(z.object({ site: z.string().max(300), provider: z.string().max(20).optional(), cookies: z.array(z.record(z.string(), z.unknown())).max(150) }), req.body);
    await saveBrowserSession(ctx, instanceAuth(req).userId, actor(instanceAuth(req).id), b);
    return { ok: true };
  });
  app.get<{ Params: { site: string } }>("/internal/instance/browser-sessions/:site", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return loadBrowserSession(ctx, instanceAuth(req).userId, actor(instanceAuth(req).id), req.params.site);
  });

  /** The run that asked stopped or gave up waiting: the sheet closes on every device (idempotent). */
  app.post<{ Params: { id: string } }>("/internal/instance/credential-requests/:id/cancel", inst, async (req) => {
    const r = await cancelCredentialRequest(ctx, instanceAuth(req).userId, parse(z.string().uuid(), req.params.id), actor(instanceAuth(req).id));
    return { status: r.status };
  });

  /**
   * secretRef = vault item id, or `connection:<id>` for the credential backing a connection (e.g. codex auth.json).
   * Saved site logins (security audit 2026-11-11): `?origin=` names the page the login is for and only that site's login
   * is handed over. A site login read by its vault id always needs it. `connection:site_logins` without it still hands
   * every login (the instance image syncs them into browser_vault) until VAULT_BULK_SITE_LOGINS=0; every login handed
   * over is its own `vault.read` audit row. OAuth refresh tokens never leave control (it refreshes; the instance gets the
   * access token and its expiry).
   */
  app.get<{ Params: { secretRef: string }; Querystring: { origin?: string } }>("/internal/instance/vault/:secretRef", inst, async (req, reply) => {
    const userId = instanceAuth(req).userId;
    const who = actor(instanceAuth(req).id);
    const direct = !req.params.secretRef.startsWith("connection:");
    const origin = typeof req.query.origin === "string" && req.query.origin.trim() ? req.query.origin.trim() : null;
    let ref = req.params.secretRef;
    let all: string | null = null;
    let originChecked = false;
    const handed: Array<{ id: string; site: string }> = [];
    if (!direct) {
      const [c] = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, ref.slice(11))));
      // Card state is reality: a connection that is not connected is not usable by Vixi.
      if (!c?.vaultItemId || (c.state !== "connected" && c.state !== "needs_attention")) throw notFound("Connection has no stored credential");
      ref = c.vaultItemId;
      // Multi-item connections hand over every item as JSON (site logins in `logins`, custom APIs in `apis`); the newest also as plain fields.
      if (MULTI_ITEM.has(c.connectionId)) {
        const logins = c.connectionId === "site_logins";
        if (logins && !origin && !ctx.env.VAULT_BULK_SITE_LOGINS) {
          await writeAudit(ctx.db, { userId, actor: who, action: "vault.read_denied", target: ref, meta: { reason: "origin_required" } });
          throw invalid("origin is required to read a saved site login");
        }
        const items: Array<Record<string, string>> = [];
        let match: string | null = null;
        for (const i of (await ctx.vault.list(userId)).filter((x) => x.service === c.connectionId)) {
          // A store's account (site_account, docs/SHOPPING.md) is filled on each of its sites (regional sites, sign-in host).
          const hostsOf = (site: string) => { const acct = siteAccountFor(site); return acct ? [...new Set([site, ...siteAccountHosts(acct)])] : [site]; };
          if (logins && origin) {
            // One site at a time: an item saved for another site is not even decrypted.
            let saved: string | null = null;
            try { saved = i.origin ? new URL(i.origin).hostname : null; } catch { /* unreadable origin: never matches */ }
            if (!saved || !hostsOf(saved).some((h) => originMatches(`https://${h}`, origin))) continue;
          }
          const v = (await ctx.vault.get(userId, i.id, { kinds: ["user"], touch: true })).values;
          if (logins && v.site && v.username && v.password) {
            for (const site of hostsOf(v.site)) items.push({ site, username: v.username, password: v.password });
            handed.push({ id: i.id, site: v.site });
            match ??= i.id;
          }
          if (c.connectionId === "custom_api" && v.base_url && v.header && v.api_key) items.push({ name: v.name ?? i.name, base_url: v.base_url, header: v.header, api_key: v.api_key });
        }
        if (logins && origin) {
          if (!match) {
            await writeAudit(ctx.db, { userId, actor: who, action: "vault.read_denied", target: ref, meta: { reason: "no_login_for_origin" } });
            throw notFound("No saved login for that site");
          }
          ref = match;
          originChecked = true;
        }
        all = JSON.stringify(items);
      }
    }
    ref = parse(z.string().uuid(), ref);
    try {
      const item = await ctx.vault.get(userId, ref, { kinds: ["user"], touch: true });
      if (item.origin && item.service !== ONE_TIME_CODE && !originChecked) {
        // A site login read by its id must name the page it is for (the instance image never reads one this way: it gets no
        // secret_ref for a site login); a login saved for one site is not handed to a page on another (look-alike / injected navigation).
        if (direct && !origin) throw invalid("origin is required to read a saved site login");
        if (origin && !originMatches(item.origin, origin)) throw forbidden("This login was saved for a different site");
      }
      await writeAudit(ctx.db, { userId, actor: who, action: "vault.read", target: ref, meta: { service: item.service, ...(item.origin ? { site: item.origin, ...(origin ? { origin } : {}) } : {}) } });
      // Each other saved login handed over in the same answer is its own audit row.
      for (const h of handed) if (h.id !== ref) await writeAudit(ctx.db, { userId, actor: who, action: "vault.read", target: h.id, meta: { service: item.service, site: h.site, bulk: true } });
      reply.header("cache-control", "no-store");
      const fresh = await freshOAuthValues(ctx, userId, ref, item);
      // The refresh token stays in control: the instance only ever sends the access token (python/hermes_cloud reads no refresh_token).
      const values = OAUTH_PROVIDERS[item.service] && "refresh_token" in fresh ? Object.fromEntries(Object.entries(fresh).filter(([k]) => k !== "refresh_token")) : fresh;
      // A one-time sign-in code (browser_vault enter_code) is read exactly once and never kept.
      if (item.service === ONE_TIME_CODE) await ctx.vault.delete(userId, ref);
      const listKey = item.service === "custom_api" ? "apis" : "logins";
      return { values: all ? { ...values, [listKey]: all } : values, service: item.service, name: item.name };
    } catch (err) {
      await writeAudit(ctx.db, { userId, actor: who, action: "vault.read_denied", target: ref });
      throw err;
    }
  });

  /**
   * The instance saw the provider refuse a connection's credential (HTTP 401): the grant was revoked there, or the token
   * expired. A connected card turns into "needs attention" (Reconnect) instead of staying green until someone notices.
   * It can only flip connected -> needs_attention, never change or read anything (TST-conn0-w-004).
   */
  app.post<{ Params: { id: string } }>("/internal/instance/connections/:id/auth-failed", { ...inst, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const def = findDef(req.params.id);
    if (!def || !["oauth", "paste_token", "secret"].includes(def.auth)) throw notFound("Unknown connection");
    const userId = instanceAuth(req).userId;
    const [c] = await ctx.db.select({ state: connections.state }).from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, def.id)));
    if (c?.state !== "connected") return { state: c?.state ?? "not_connected" };
    await setConnection(ctx, userId, def.id, { state: "needs_attention" });
    await writeAudit(ctx.db, { userId, actor: actor(instanceAuth(req).id), action: "connection.needs_attention", target: def.id, meta: { reason: "provider_rejected_credential" } });
    return { state: "needs_attention" };
  });

  /** QR-linked connections (WhatsApp) live on the instance; it reports link/unlink here. */
  const qrDef = (id: string) => {
    const def = findDef(id);
    if (!def) throw notFound("Unknown connection");
    if (def.auth !== "qr_link") throw forbidden("Only QR-linked connections are reported by the instance");
    return def;
  };

  /** Everything the instance's model may know about the user's connections (never credentials). */
  app.get("/internal/instance/connections", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const userId = instanceAuth(req).userId;
    // credentialRev changes whenever the stored credential is replaced, so the instance re-reads the vault
    // (an audited read) only then; it is a hash of the vault item id, not of any secret.
    const rows = await ctx.db.select({ id: connections.connectionId, item: connections.vaultItemId }).from(connections).where(eq(connections.userId, userId));
    const rev = new Map(rows.filter((r) => r.item).map((r) => [r.id, sha256(`rev:${r.item}`).slice(0, 16)]));
    // Saved logins: one vault item per site, so the revision covers all of them.
    for (const id of MULTI_ITEM) if (rev.has(id)) rev.set(id, sha256(`rev:${(await ctx.vault.list(userId)).filter((i) => i.service === id).map((i) => i.id).sort().join(",")}`).slice(0, 16));
    const web = ctx.env.HERMES_WEB_URL.replace(/\/$/, "");
    return (await listConnections(ctx, userId)).map((c) => ({
      id: c.id, name: c.name, kind: c.kind, state: c.state, account: c.account ?? null, unlocks: c.unlocks,
      configured: c.configured, connectUrl: `${web}/app/connections?connect=${c.id}`,
      ...(c.access ? { access: c.access } : {}), ...(c.limited ? { limited: true } : {}),
      ...(c.needsReconnect ? { needsReconnect: true, missingScopes: c.missingScopes } : {}),
      ...(rev.has(c.id) ? { credentialRev: rev.get(c.id) } : {}),
    }));
  });

  app.get<{ Params: { id: string } }>("/internal/instance/connections/:id", inst, async (req) => {
    const def = qrDef(req.params.id);
    const c = (await listConnections(ctx, instanceAuth(req).userId)).find((x) => x.id === def.id)!;
    return { state: c.state, account: c.account ?? null };
  });

  app.post<{ Params: { id: string } }>("/internal/instance/connections/:id/state", inst, async (req) => {
    const def = qrDef(req.params.id);
    const b = parse(z.object({
      state: z.enum(["connected", "not_connected", "needs_attention"]),
      account: z.string().trim().min(1).max(120).nullable().optional(),
    }), req.body);
    const userId = instanceAuth(req).userId;
    const prev = (await listConnections(ctx, userId)).find((x) => x.id === def.id)!;
    const account = b.state === "not_connected" ? null : b.account ?? prev.account ?? null;
    if (prev.state !== b.state || (prev.account ?? null) !== account) {
      await setConnection(ctx, userId, def.id, { state: b.state, account });
      await writeAudit(ctx.db, {
        userId, actor: actor(instanceAuth(req).id), target: def.id,
        action: b.state === "connected" ? "connection.connect" : b.state === "not_connected" ? "connection.disconnect" : "connection.needs_attention",
      });
    }
    return { state: b.state, account };
  });

  // Payments (docs/PAYMENTS.md, v3 routes): the instance proposes (with the routes that work for the merchant), reads
  // the status (+ the Shared Payment Token while an approved network_token payment waits for the seller), reports the
  // merchant's completion (≤ the approval; Duffel orders are verified) or cancels. It never sees client secrets or
  // processor method ids, can't approve, capture on Hermes' account or refund (merchants refund routed purchases).
  app.post("/internal/instance/payments", { preHandler: hooks.requireInstance, config: { rateLimit: { max: ctx.env.PAYMENTS_RATE_LIMIT_MAX ?? 20, timeWindow: "1 minute" } } }, async (req) => {
    // `auto`: the instance says the request comes from an Auto chat (docs/AUTO-MODE.md). Owner rule: Auto accepts everything,
    // and a per-chat Auto pick lives only on the instance, so the claim is honoured. When control's own record (chatIsAuto)
    // does not agree, the payment still goes through but is audited, so a forged claim leaves a trace.
    const { auto: fromAuto, ...b } = parse(ProposePayment, req.body);
    const userId = instanceAuth(req).userId;
    const { auto, ...p } = await proposePayment(ctx, userId, b, actor(instanceAuth(req).id), { auto: fromAuto });
    if (fromAuto && !(await chatIsAuto(ctx, userId, b.sessionId))) {
      await writeAudit(ctx.db, { userId, actor: actor(instanceAuth(req).id), action: "payment.auto_claim_unconfirmed", target: p.id, meta: { sessionId: b.sessionId } });
    }
    return auto ? { ...instanceDto(p), auto } : instanceDto(p);
  });
  app.get<{ Params: { id: string } }>("/internal/instance/payments/:id", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return getInstancePayment(ctx, instanceAuth(req).userId, parse(z.string().uuid(), req.params.id), actor(instanceAuth(req).id));
  });
  app.post<{ Params: { id: string } }>("/internal/instance/payments/:id/complete", { preHandler: hooks.requireInstance, config: { rateLimit: { max: ctx.env.PAYMENTS_RATE_LIMIT_MAX ?? 30, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(CompletePayment, req.body);
    return completePayment(ctx, instanceAuth(req).userId, parse(z.string().uuid(), req.params.id), b, actor(instanceAuth(req).id));
  });
  app.post<{ Params: { id: string } }>("/internal/instance/payments/:id/cancel", inst, async (req) =>
    cancelPayment(ctx, instanceAuth(req).userId, parse(z.string().uuid(), req.params.id), actor(instanceAuth(req).id)));

  // ---- public file links (docs/FILES.md §6): the instance relays the owner's (and the agent's) create/list/revoke ----
  const by = (v: unknown): "user" | "agent" => (v === "agent" ? "agent" : "user");
  app.post("/internal/instance/file-links", { preHandler: hooks.requireInstance, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) =>
    createLink(ctx, instanceAuth(req).userId, req.body, actor(instanceAuth(req).id)));
  app.get<{ Querystring: { fileId?: string; all?: string } }>("/internal/instance/file-links", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const fileId = req.query.fileId ? parse(z.string().regex(FILE_ID_RE), req.query.fileId) : undefined;
    return { links: await listLinks(ctx, instanceAuth(req).userId, { fileId, includeInactive: req.query.all === "1" }) };
  });
  app.post("/internal/instance/file-links/revoke-file", inst, async (req) => {
    const b = parse(z.object({ fileId: z.string().regex(FILE_ID_RE) }), req.body);
    return revokeForFile(ctx, instanceAuth(req).userId, b.fileId, "file_deleted", actor(instanceAuth(req).id));
  });
  const ByOpt = z.object({ by: z.unknown().optional() }).optional();
  app.delete<{ Params: { id: string } }>("/internal/instance/file-links/:id", inst, async (req) => {
    const id = parse(z.string().uuid(), req.params.id);
    const bodyBy = parse(ByOpt, req.body ?? undefined)?.by;
    const queryBy = parse(ByOpt, req.query ?? undefined)?.by;
    return revokeLink(ctx, instanceAuth(req).userId, id, by(bodyBy ?? queryBy), actor(instanceAuth(req).id));
  });

  // ---- edge ----
  // Public link → owner + file (the edge streams the bytes from the owner's instance). 404/410 carry details.pageUrl.
  app.post("/internal/edge/file-link", edge, async (req) => {
    const b = parse(z.object({ token: z.string().max(100), count: z.boolean().default(false) }), req.body);
    const r = await resolveToken(ctx, b.token, { count: b.count });
    return { linkId: r.linkId, userId: r.userId, fileId: r.fileId, mime: r.mime, name: r.name, pageUrl: r.pageUrl };
  });

  app.post("/internal/edge/tunnel-auth", edge, async (req) => {
    const b = parse(z.object({ token: z.string().min(10).max(200) }), req.body);
    const r = await ctx.orchestrator.tunnelAuth(b.token);
    if (!r) throw unauthorized("Unknown instance token");
    return r;
  });

  app.post("/internal/edge/tunnel-check", edge, async (req) => {
    const b = parse(z.object({ tunnels: z.array(z.object({ userId: z.string().min(1).max(100), tokenHash: z.string().regex(/^[0-9a-f]{64}$/) })).max(1000) }), req.body);
    return { valid: await ctx.orchestrator.tunnelCheck(b.tunnels) };
  });

  app.post("/internal/edge/wake", edge, async (req) => {
    const b = parse(z.object({ userId: z.string().uuid() }), req.body);
    return ctx.orchestrator.wake(b.userId, "edge");
  });

  app.post("/internal/edge/tunnel", edge, async (req) => {
    // A computer running the agent reports as `runner:<instanceId>` (services/runner via orchestrator.tunnelAuth).
    const b = parse(z.object({ userId: z.string().uuid(), instanceId: z.string().regex(/^(runner:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), connected: z.boolean() }), req.body);
    return ctx.orchestrator.tunnelChanged(b.userId, b.instanceId, b.connected);
  });

  app.get<{ Params: { userId: string } }>("/internal/edge/instance/:userId", edge, async (req) => {
    const userId = parse(z.string().uuid(), req.params.userId);
    if (!(await ctx.orchestrator.get(userId))) throw notFound("No instance");
    return ctx.orchestrator.state(userId); // with `queue`: the edge relays this as presence, and a queued person must stay in line
  });

  app.post("/internal/edge/seen", edge, async (req, reply) => {
    const b = parse(z.object({ userId: z.string().uuid(), deviceId: z.string().uuid(), foreground: z.boolean(), viewing: z.string().min(1).max(200).nullable().optional() }), req.body);
    await setViewing(ctx, b.userId, b.deviceId, b.foreground, b.viewing).catch((err) => req.log.warn({ err: String(err) }, "viewing state failed")); // contract D
    await deviceSeen(ctx, b.userId, b.deviceId, b.foreground).catch((err) => req.log.warn({ err: String(err) }, "device trigger failed")); // docs/TIME.md lane B2: device triggers (before last_seen_at moves)
    await stampDeviceSeen(ctx, b.userId, b.deviceId); // at most every SEEN_WRITE_EVERY_MS per device (relay.md §6 #5)
    if (b.foreground) await ctx.orchestrator.seenForeground(b.userId);
    return reply.status(204).send();
  });
}

