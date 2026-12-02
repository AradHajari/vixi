// Calendar accounts: the always-present Vixi calendar, Google/Microsoft accounts from OAuth connections (calendar_read
// tier), CalDAV logins (vault item, service "caldav"). Tokens come from the vault through freshOAuthValues.
import { accessState } from "@hermes/protocol";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calAccounts, calCalendars, connections } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { HttpError } from "../../lib/errors";
import { assertPublicUrl, publicOnlyDispatcher } from "../../lib/ssrf";
import { isUuid } from "../../lib/validate";
import { findDef, freshOAuthValues } from "../connections";
import { CaldavCalendar, type CaldavCreds } from "./providers/caldav";
import { GoogleCalendar } from "./providers/google";
import { MicrosoftCalendar } from "./providers/microsoft";
import { type ProviderAdapter, ProviderAuthError, type TokenFn } from "./providers/types";
import { VixiCalendar } from "./providers/vixi";
import { type AccountRow, type CalendarRow, PALETTE } from "./store";

export const VIXI_CALENDAR_ID = "vixi";
const OAUTH = ["google", "microsoft"] as const;
type OAuthProviderId = (typeof OAUTH)[number];
const ENSURE_EVERY_MS = 5 * 60_000;
const RELIST_EVERY_MS = 6 * 3_600_000;

async function connectionRow(ctx: Ctx, userId: string, connectionId: string) {
  const [c] = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, connectionId)));
  return c && c.vaultItemId && (c.state === "connected" || c.state === "needs_attention") ? c : null;
}

/** Per-tier access from the stored grant: calendar_read / calendar_edit. Unknown grants count as on (the provider says). */
export function calendarAccess(connectionId: string, scopes: string[] | null | undefined) {
  const def = findDef(connectionId);
  const st = def ? accessState(def, scopes) : [];
  const on = (id: string) => st.find((a) => a.id === id)?.on ?? false;
  return { read: on("calendar_read") || on("calendar_edit"), write: on("calendar_edit") };
}

export function needsAccess(connection: string) {
  return new HttpError(403, "needs_access", connection === "google" ? "Allow Vixi to edit your Google Calendar first." : "Allow Vixi to edit your Outlook calendar first.", { connection, access: "calendar_edit" });
}

export function tokenFn(ctx: Ctx, userId: string, connectionId: string): TokenFn {
  let cached: string | null = null;
  return async (force) => {
    if (cached && !force) return cached;
    const c = await connectionRow(ctx, userId, connectionId);
    if (!c) throw new ProviderAuthError(`${connectionId} is not connected`, "needs_auth");
    const item = await ctx.vault.get(userId, c.vaultItemId!, { kinds: ["user"] });
    const v = await freshOAuthValues(ctx, userId, c.vaultItemId!, { service: item.service, values: item.values }, { force: !!force });
    if (!v.access_token) throw new ProviderAuthError(`${connectionId} has no token`, "needs_auth");
    cached = v.access_token;
    return cached;
  };
}

/** CalDAV servers are user-supplied: every request (discovery hops and the hrefs servers answer with included) must go
 *  to a public https address, checked again at connect time. Redirects come back to tsdav, which follows them through here. */
export function caldavFetch(ctx: Ctx): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    await assertPublicUrl(ctx, String(input instanceof Request ? input.url : input), "The calendar server address");
    return ctx.fetch(input, { ...init, redirect: "manual", dispatcher: publicOnlyDispatcher() } as RequestInit);
  }) as typeof fetch;
}

/** The adapter for a calendar's account. */
export async function adapterFor(ctx: Ctx, a: AccountRow, c: CalendarRow): Promise<ProviderAdapter> {
  switch (a.provider) {
    case "vixi": return new VixiCalendar(ctx, c);
    case "google": return new GoogleCalendar(ctx.fetch, tokenFn(ctx, a.userId, "google"));
    case "microsoft": return new MicrosoftCalendar(ctx.fetch, tokenFn(ctx, a.userId, "microsoft"));
    case "caldav": {
      const itemId = String(a.config.vaultItemId ?? "");
      const item = itemId ? await ctx.vault.get(a.userId, itemId, { kinds: ["user"] }).catch(() => null) : null;
      if (!item) throw new ProviderAuthError("CalDAV login missing", "needs_auth");
      const creds: CaldavCreds = { serverUrl: item.values.server_url ?? "", username: item.values.username ?? "", password: item.values.password ?? "" };
      return new CaldavCalendar(caldavFetch(ctx), creds, () => new Date(ctx.clock.now()));
    }
    default: throw new HttpError(400, "invalid", `${a.provider} calendars are read-only here`);
  }
}

/** Throws needs_access when the account can't write (Google/Microsoft without the calendar_edit tier). */
export async function assertCanWrite(ctx: Ctx, a: AccountRow, c: CalendarRow) {
  if (c.access !== "owner" && c.access !== "writer") throw new HttpError(403, "forbidden", "This calendar is read-only.");
  if (a.provider !== "google" && a.provider !== "microsoft") return;
  const conn = await connectionRow(ctx, a.userId, a.provider);
  if (!conn) throw new HttpError(403, "reauth_required", `Reconnect ${a.provider === "google" ? "Google" : "Microsoft"} to use this calendar.`, { connection: a.provider });
  if (!calendarAccess(a.provider, conn.scopes).write) throw needsAccess(a.provider);
}

async function ensureVixi(ctx: Ctx, userId: string) {
  await ctx.db.insert(calAccounts).values({ userId, provider: "vixi", key: "", label: "Vixi AI" }).onConflictDoNothing();
  const [acct] = await ctx.db.select().from(calAccounts).where(and(eq(calAccounts.userId, userId), eq(calAccounts.provider, "vixi"), eq(calAccounts.key, "")));
  const [hasDefault] = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).where(and(eq(calCalendars.userId, userId), eq(calCalendars.isDefault, true), isNull(calCalendars.deletedAt)));
  const [vx] = await ctx.db.insert(calCalendars).values({ userId, accountId: acct!.id, providerCalendarId: VIXI_CALENDAR_ID, name: "Vixi", color: "#e6553a", access: "owner", isPrimary: true, isDefault: !hasDefault })
    .onConflictDoUpdate({ target: [calCalendars.accountId, calCalendars.providerCalendarId], set: { deletedAt: null } }).returning();
  if (!hasDefault && vx && !vx.isDefault) await setDefault(ctx, userId, vx.id);
  return acct!;
}

/** Upserts the provider's calendar list under an account; the primary becomes the default when the Vixi one is. */
export async function refreshCalendarList(ctx: Ctx, a: AccountRow, adapter: ProviderAdapter) {
  const list = await adapter.listCalendars();
  const existing = await ctx.db.select().from(calCalendars).where(eq(calCalendars.accountId, a.id));
  const now = new Date(ctx.clock.now());
  const seen = new Set<string>();
  let i = existing.length;
  for (const pc of list) {
    seen.add(pc.providerCalendarId);
    const prev = existing.find((e) => e.providerCalendarId === pc.providerCalendarId);
    if (prev) {
      await ctx.db.update(calCalendars).set({ name: pc.name, tz: pc.tz ?? prev.tz, access: pc.access, isPrimary: pc.isPrimary, kind: pc.kind, deletedAt: null, updatedAt: now }).where(eq(calCalendars.id, prev.id));
    } else {
      await ctx.db.insert(calCalendars).values({
        userId: a.userId, accountId: a.id, providerCalendarId: pc.providerCalendarId, name: pc.name, color: pc.color ?? PALETTE[i++ % PALETTE.length]!, tz: pc.tz,
        access: pc.access, isPrimary: pc.isPrimary, visible: pc.kind === "vixi_ai" ? false : pc.visible, kind: pc.kind, // the AI mirror is write-only (mirror.ts)
      }).onConflictDoNothing();
    }
  }
  for (const e of existing) if (!seen.has(e.providerCalendarId) && !e.deletedAt) await ctx.db.update(calCalendars).set({ deletedAt: now, isDefault: false }).where(eq(calCalendars.id, e.id));
  // AI-created events go to the primary provider calendar once one exists (TIME.md addendum A.3), unless the user chose.
  const [def] = await ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.userId, a.userId), eq(calCalendars.isDefault, true), isNull(calCalendars.deletedAt)));
  if (!def || (def.a.provider === "vixi" && !(await userChoseDefault(ctx, a.userId)))) {
    const [primary] = await ctx.db.select().from(calCalendars).where(and(eq(calCalendars.accountId, a.id), eq(calCalendars.isPrimary, true), isNull(calCalendars.deletedAt)));
    if (primary && (primary.access === "owner" || primary.access === "writer")) await setDefault(ctx, a.userId, primary.id);
  }
  await ctx.db.update(calAccounts).set({ lastFullSyncAt: now, updatedAt: now }).where(eq(calAccounts.id, a.id));
}

const chosenKey = (userId: string) => `${CHANNEL_PREFIX}:cal:default-chosen:${userId}`;
/**
 * "The person picked their default calendar themselves" (so a newly connected Google/Microsoft primary does not take
 * over from the Vixi calendar). It must outlive any session, but not forever: it expires CHOSEN_TTL_S after it was last
 * set or read. While the default is the Vixi calendar (the only case it decides) it is read on every calendar-list
 * refresh, at least daily per connected account (sync.ts pollFallback), which keeps it alive as long as it matters; a
 * deleted account's key goes away by itself.
 */
export const CHOSEN_TTL_S = 400 * 86_400;
export async function userChoseDefault(ctx: Ctx, userId: string) { return !!(await ctx.redis.getex(chosenKey(userId), "EX", CHOSEN_TTL_S).catch(() => null)); }

export async function setDefault(ctx: Ctx, userId: string, calendarId: string, chosen = false) {
  await ctx.db.transaction(async (tx) => {
    await tx.update(calCalendars).set({ isDefault: false }).where(and(eq(calCalendars.userId, userId), ne(calCalendars.id, calendarId)));
    await tx.update(calCalendars).set({ isDefault: true }).where(and(eq(calCalendars.userId, userId), eq(calCalendars.id, calendarId)));
  });
  if (chosen) await ctx.redis.set(chosenKey(userId), "1", "EX", CHOSEN_TTL_S).catch(() => undefined);
}

/**
 * Makes sure the user's calendar accounts match their connections: the Vixi calendar always; a Google/Microsoft account
 * when that connection is held with calendar access (status needs_write without calendar_edit); removed connections drop
 * their account (cascade). Throttled to once per 5 min per user unless `force`.
 */
export async function ensureAccounts(ctx: Ctx, userId: string, opts: { force?: boolean } = {}): Promise<AccountRow[]> {
  await ensureVixi(ctx, userId);
  const gate = opts.force ? "OK" : await ctx.redis.set(`${CHANNEL_PREFIX}:cal:ensure:${userId}`, "1", "PX", ENSURE_EVERY_MS, "NX").catch(() => "OK");
  if (gate === "OK") {
    for (const p of OAUTH) await ensureOAuthAccount(ctx, userId, p).catch((e) => ctx.log.warn({ err: String(e), userId, provider: p }, "calendar account ensure failed"));
  }
  return ctx.db.select().from(calAccounts).where(eq(calAccounts.userId, userId)).orderBy(calAccounts.createdAt);
}

async function ensureOAuthAccount(ctx: Ctx, userId: string, provider: OAuthProviderId) {
  const conn = await connectionRow(ctx, userId, provider);
  const [acct] = await ctx.db.select().from(calAccounts).where(and(eq(calAccounts.userId, userId), eq(calAccounts.provider, provider), eq(calAccounts.key, "")));
  const access = conn ? calendarAccess(provider, conn.scopes) : { read: false, write: false };
  if (!conn || !access.read) {
    if (acct) {
      // Connection gone or calendar access turned off: drop the mirror (cascade) and move the default back to Vixi.
      await ctx.db.delete(calAccounts).where(eq(calAccounts.id, acct.id));
      const [vx] = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
        .where(and(eq(calCalendars.userId, userId), eq(calAccounts.provider, "vixi")));
      const [anyDefault] = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).where(and(eq(calCalendars.userId, userId), eq(calCalendars.isDefault, true)));
      if (vx && !anyDefault) await setDefault(ctx, userId, vx.id);
    }
    return;
  }
  const status = conn.state === "needs_attention" ? "needs_auth" as const : access.write ? "ok" as const : "needs_write" as const;
  const label = conn.account ?? (provider === "google" ? "Google" : "Outlook");
  let row = acct;
  if (!row) {
    [row] = await ctx.db.insert(calAccounts).values({ userId, provider, connectionId: provider, key: "", label, status }).onConflictDoUpdate({
      target: [calAccounts.userId, calAccounts.provider, calAccounts.key], set: { label, status, connectionId: provider },
    }).returning();
  } else if (row.status !== status && row.status !== "error" || row.label !== label) {
    [row] = await ctx.db.update(calAccounts).set({ status: row.status === "error" && status === "ok" ? "error" : status, label, updatedAt: new Date(ctx.clock.now()) }).where(eq(calAccounts.id, row.id)).returning();
  }
  const stale = !row!.lastFullSyncAt || row!.lastFullSyncAt.getTime() < ctx.clock.now() - RELIST_EVERY_MS;
  if (stale && status !== "needs_auth") {
    const [anyCal] = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).where(eq(calCalendars.accountId, row!.id)).limit(1);
    const adapter = await adapterFor(ctx, row!, {} as CalendarRow);
    await refreshCalendarList(ctx, row!, adapter).catch(async (e) => {
      await markAccountError(ctx, row!.id, e);
      if (!anyCal) throw e;
    });
  }
}

export async function markAccountError(ctx: Ctx, accountId: string, e: unknown) {
  const status = e instanceof ProviderAuthError ? (e.kind === "needs_write" ? "needs_write" : "needs_auth") : "error";
  await ctx.db.update(calAccounts).set({ status, error: String((e as Error)?.message ?? e).slice(0, 500), updatedAt: new Date(ctx.clock.now()) }).where(eq(calAccounts.id, accountId));
}

/** Adds a CalDAV account (iCloud preset when serverUrl is omitted); stores the login in the vault. */
export async function addCaldavAccount(ctx: Ctx, userId: string, b: { serverUrl?: string; username: string; password: string; label?: string }) {
  const serverUrl = (b.serverUrl ?? "https://caldav.icloud.com").replace(/\/$/, "");
  const adapter = new CaldavCalendar(caldavFetch(ctx), { serverUrl, username: b.username, password: b.password }, () => new Date(ctx.clock.now()));
  await adapter.listCalendars().catch((e) => { throw new HttpError(400, "invalid", e instanceof ProviderAuthError ? "That Apple ID or app-specific password didn't work." : "Couldn't reach that calendar server."); });
  const vaultItemId = await ctx.vault.put(userId, { service: "caldav", name: b.label ?? b.username, values: { server_url: serverUrl, username: b.username, password: b.password } });
  const key = `${serverUrl}|${b.username.toLowerCase()}`;
  const [prev] = await ctx.db.select().from(calAccounts).where(and(eq(calAccounts.userId, userId), eq(calAccounts.provider, "caldav"), eq(calAccounts.key, key)));
  if (prev?.config.vaultItemId) await ctx.vault.delete(userId, String(prev.config.vaultItemId)).catch(() => undefined);
  const label = b.label ?? (serverUrl.includes("icloud.com") ? "iCloud" : new URL(serverUrl).host);
  const [acct] = await ctx.db.insert(calAccounts).values({ userId, provider: "caldav", connectionId: "caldav", key, label, config: { serverUrl, vaultItemId } })
    .onConflictDoUpdate({ target: [calAccounts.userId, calAccounts.provider, calAccounts.key], set: { config: { serverUrl, vaultItemId }, status: "ok", error: null, label } }).returning();
  await refreshCalendarList(ctx, acct!, adapter);
  return acct!;
}

export async function removeAccount(ctx: Ctx, userId: string, accountId: string) {
  if (!isUuid(accountId)) throw new HttpError(404, "not_found", "Calendar account not found");
  const [a] = await ctx.db.select().from(calAccounts).where(and(eq(calAccounts.id, accountId), eq(calAccounts.userId, userId)));
  if (!a || a.provider === "vixi") throw new HttpError(404, "not_found", "Calendar account not found");
  if (a.config.vaultItemId) await ctx.vault.delete(userId, String(a.config.vaultItemId)).catch(() => undefined);
  await ctx.db.delete(calAccounts).where(eq(calAccounts.id, a.id));
  await ensureVixi(ctx, userId);
}
