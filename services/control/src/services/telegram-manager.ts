// Telegram bot connection without a token paste or a pairing code (UX-CONN-7).
//
// Managed (TELEGRAM_MANAGER_BOT_TOKEN set, a manager bot with Bot Management Mode on in @BotFather; Bot API 10.0):
//   the user opens t.me/newbot/<manager>/<suggested>?name=Vixi and taps Create; Telegram sends the manager a
//   `managed_bot` update, control fetches the new bot's token, restricts it to its owner and stores it. If the user
//   renamed the bot, the /start <code> link (claimLink) plus a 30-minute holding entry still link it.
// Own (no manager configured): guided @BotFather steps, the token is checked live (getMe), then the user taps Start in
//   their bot and control spots `/start <code>` by polling getUpdates, so the owner is known without a pairing code.
//
// Every Telegram call goes through `tg()` so the (new) Managed Bots API stays in one place.
import { timingSafeEqual } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { connectionFlows, connections, telegramBots } from "../db/schema";
import { randomToken, sha256 } from "../lib/crypto";
import { CHANNEL_PREFIX } from "../lib/events";
import { writeAudit } from "./audit";
import { setConnection } from "./connections";

const API = "https://api.telegram.org";
export const BOT_TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{30,}$/;
export const BOTFATHER_URL = "https://t.me/BotFather";
export const WELCOME = "Hi, it's Vixi. Message me here any time.";
const ORPHAN_TTL_S = 30 * 60;
const MANAGER_ALMOST = "Almost done: go back to Vixi and tap \"Finish setup\".";
const MANAGER_TAP_CREATE = "Tap Create in the window Telegram showed you.";
const MANAGER_IDLE = "I set up Vixi bots. Open the Vixi AI app → Connections → Telegram to make yours.";

type FlowRow = typeof connectionFlows.$inferSelect;
export interface TgUser { id: number; username?: string; first_name?: string; is_bot?: boolean; can_manage_bots?: boolean; language_code?: string }
export interface TgMessage { message_id: number; text?: string; from?: TgUser; chat: { id: number; type?: string } }
export interface TgUpdate { update_id: number; message?: TgMessage; managed_bot?: { user: TgUser; bot: TgUser } }
export type TgResult<T> = { ok: true; result: T } | { ok: false; status: number; description: string };

export async function tg<T>(ctx: Ctx, token: string, method: string, params: Record<string, unknown> = {}): Promise<TgResult<T>> {
  try {
    const r = await ctx.fetch(`${API}/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (r.ok && j.ok) return { ok: true, result: j.result as T };
    return { ok: false, status: r.status, description: String(j.description ?? `HTTP ${r.status}`).slice(0, 200) };
  } catch (e) {
    return { ok: false, status: 0, description: String((e as Error).message ?? e).slice(0, 200) };
  }
}

/** Secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token; derived from the token, so nothing extra is stored. */
export const webhookSecret = (token: string) => sha256(`tg-webhook:${token}`).slice(0, 48);
export function webhookSecretOk(token: string, got: unknown): boolean {
  if (typeof got !== "string") return false;
  const a = Buffer.from(got), b = Buffer.from(webhookSecret(token));
  return a.length === b.length && timingSafeEqual(a, b);
}

const managers = new Map<string, { username: string } | null>();
/** The manager bot, when configured and allowed to manage bots (cached per token); null = use the own-bot fallback. */
export async function managerInfo(ctx: Ctx): Promise<{ token: string; username: string } | null> {
  const token = ctx.env.TELEGRAM_MANAGER_BOT_TOKEN;
  if (!token) return null;
  if (!managers.has(token)) {
    const me = await tg<TgUser>(ctx, token, "getMe");
    if (!me.ok) return null; // transient: try again next time
    if (!me.result.can_manage_bots || !me.result.username) {
      ctx.log.warn({ bot: me.result.username }, "telegram manager bot has no Bot Management Mode; using the own-bot flow");
      managers.set(token, null);
    } else managers.set(token, { username: me.result.username });
  }
  const m = managers.get(token);
  return m ? { token, username: m.username } : null;
}
/** Tests only. */
export const resetManagerCache = () => managers.clear();

/** Boot: point the manager's webhook at control (idempotent). */
export async function ensureManagerWebhook(ctx: Ctx): Promise<boolean> {
  const m = await managerInfo(ctx);
  if (!m) return false;
  const r = await tg(ctx, m.token, "setWebhook", {
    url: `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/telegram/manager/webhook`, secret_token: webhookSecret(m.token),
    allowed_updates: ["message", "managed_bot"], drop_pending_updates: false,
  });
  if (!r.ok) ctx.log.warn({ error: r.description }, "telegram manager setWebhook failed");
  return r.ok;
}

/** vixi_ + 8 lowercase base32 + _bot (Telegram: 5-32 chars, ends in "bot"). */
export function suggestUsername(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = Buffer.from(randomToken(8), "base64url");
  return `vixi_${[...bytes].slice(0, 8).map((b) => abc[b % 32]).join("")}_bot`;
}

export const managedLinks = (manager: string, suggested: string, code: string) => ({
  link: `https://t.me/newbot/${manager}/${suggested}?name=Vixi`,
  claimLink: `https://t.me/${manager}?start=${code}`,
});

async function pendingFlow(ctx: Ctx, where: ReturnType<typeof sql>): Promise<FlowRow | undefined> {
  const [f] = await ctx.db.select().from(connectionFlows)
    .where(and(eq(connectionFlows.kind, "telegram_bot"), eq(connectionFlows.state, "pending"), where));
  return f && f.expiresAt.getTime() >= ctx.clock.now() ? f : undefined;
}

/** Binds a freshly created managed bot to the Vixi user whose flow it belongs to. */
export async function claimManagedBot(ctx: Ctx, flow: FlowRow, bot: TgUser, creatorId: number): Promise<boolean> {
  const m = await managerInfo(ctx);
  const userId = flow.userId;
  if (!m || !userId || !bot.username) return false;
  // Single use: whoever flips the flow first claims it. "claiming" (not "complete") until the bot is stored and the
  // connection is saved, so /poll never reports "connected" for a bot the row doesn't have yet (or one that then fails).
  const [mine] = await ctx.db.update(connectionFlows).set({ state: "claiming" })
    .where(and(eq(connectionFlows.id, flow.id), eq(connectionFlows.state, "pending"))).returning({ id: connectionFlows.id });
  if (!mine) return false;
  const fail = async (error: string) => {
    await ctx.db.update(connectionFlows).set({ state: "failed", error: error.slice(0, 200) }).where(eq(connectionFlows.id, flow.id));
    return false;
  };
  try {
    const tok = await tg<string>(ctx, m.token, "getManagedBotToken", { user_id: bot.id });
    if (!tok.ok || typeof tok.result !== "string") return fail(tok.ok ? "no_token" : tok.description);
    const restricted = await tg(ctx, m.token, "setManagedBotAccessSettings", { user_id: bot.id, is_access_restricted: true });
    if (!restricted.ok) ctx.log.warn({ error: restricted.description }, "telegram setManagedBotAccessSettings failed (owner-only still enforced by the instance)");
    const username = bot.username;
    await releasePreviousBot(ctx, userId, bot.id);
    const ref = await ctx.vault.put(userId, {
      service: "telegram", name: `@${username}`,
      values: { bot_token: tok.result, owner_id: String(creatorId), bot_username: username, bot_id: String(bot.id), managed: "1" },
    });
    await ctx.db.insert(telegramBots).values({ botId: bot.id, userId, ownerTgId: creatorId })
      .onConflictDoUpdate({ target: telegramBots.botId, set: { userId, ownerTgId: creatorId } });
    // The welcome comes from the new bot before the instance starts polling it: it proves the bot works and opens the chat.
    await tg(ctx, tok.result, "sendMessage", { chat_id: creatorId, text: WELCOME });
    await setConnection(ctx, userId, "telegram", { state: "connected", account: `@${username}`, vaultItemId: ref });
    await writeAudit(ctx.db, { userId, actor: "user", action: "connection.connect", target: "telegram", meta: { managed: true } });
    await ctx.db.update(connectionFlows).set({ state: "complete", data: { mode: "managed", bot: username } }).where(eq(connectionFlows.id, flow.id));
    return true;
  } catch (e) {
    ctx.log.warn({ err: e instanceof Error ? e.message : String(e) }, "telegram managed bot claim failed");
    return fail("claim_failed");
  }
}

const orphanKey = (creatorId: number) => `${CHANNEL_PREFIX}:tg-orphan:${creatorId}`;

/** One update from the manager bot's webhook. Never throws (the webhook always answers 200). */
export async function handleManagerUpdate(ctx: Ctx, u: TgUpdate): Promise<void> {
  const m = await managerInfo(ctx);
  if (!m) return;
  const say = (chatId: number, text: string) => tg(ctx, m.token, "sendMessage", { chat_id: chatId, text });
  if (u.managed_bot?.bot?.id && u.managed_bot.user?.id) {
    const { user, bot } = u.managed_bot;
    const [known] = await ctx.db.select().from(telegramBots).where(eq(telegramBots.botId, bot.id));
    if (known) {
      if (Number(known.ownerTgId) !== user.id) {
        // Ownership moved to someone else in @BotFather: the new owner must never reach this user's Vixi.
        await ctx.db.delete(telegramBots).where(eq(telegramBots.botId, bot.id));
        await setConnection(ctx, known.userId, "telegram", { state: "not_connected", account: null, vaultItemId: null });
        await writeAudit(ctx.db, { userId: known.userId, actor: "system", action: "connection.disconnect", target: "telegram", meta: { reason: "owner_changed" } });
        return;
      }
      // Token replaced in @BotFather: store the new one (a new vault item, so the instance re-applies it).
      const tok = await tg<string>(ctx, m.token, "getManagedBotToken", { user_id: bot.id });
      if (!tok.ok) return;
      const ref = await ctx.vault.put(known.userId, {
        service: "telegram", name: `@${bot.username ?? ""}`,
        values: { bot_token: tok.result, owner_id: String(user.id), bot_username: bot.username ?? "", bot_id: String(bot.id), managed: "1" },
      });
      await setConnection(ctx, known.userId, "telegram", { state: "connected", account: `@${bot.username ?? ""}`, vaultItemId: ref });
      return;
    }
    const flow = (bot.username ? await pendingFlow(ctx, sql`lower(${connectionFlows.data}->>'suggested') = ${bot.username.toLowerCase()}`) : undefined)
      ?? await pendingFlow(ctx, sql`${connectionFlows.data}->>'creatorId' = ${String(user.id)}`);
    if (flow) { await claimManagedBot(ctx, flow, bot, user.id); return; }
    // Renamed in Telegram's create window: hold it until the user taps "Finish setup" (/start <code>).
    await ctx.redis.set(orphanKey(user.id), JSON.stringify({ botId: bot.id, botUsername: bot.username, creatorId: user.id }), "EX", ORPHAN_TTL_S).catch(() => undefined);
    await say(user.id, MANAGER_ALMOST);
    return;
  }
  const msg = u.message;
  if (!msg?.from || msg.chat.type && msg.chat.type !== "private") return;
  const code = /^\/start\s+([A-Za-z0-9_-]{8,64})$/.exec(msg.text?.trim() ?? "")?.[1];
  if (!code) { await say(msg.chat.id, MANAGER_IDLE); return; }
  const flow = await pendingFlow(ctx, sql`${connectionFlows.data}->>'code' = ${code}`);
  if (!flow) { await say(msg.chat.id, "This link expired. Go back to Vixi and tap Try again."); return; }
  const raw = await ctx.redis.get(orphanKey(msg.from.id)).catch(() => null);
  if (raw) {
    await ctx.redis.del(orphanKey(msg.from.id)).catch(() => undefined);
    const o = JSON.parse(raw) as { botId: number; botUsername: string };
    await claimManagedBot(ctx, flow, { id: o.botId, username: o.botUsername }, msg.from.id);
    return;
  }
  // Not created yet: remember who this is, so the managed_bot update that follows links to this flow.
  await ctx.db.update(connectionFlows).set({ data: { ...(flow.data as Record<string, unknown>), creatorId: String(msg.from.id) } }).where(eq(connectionFlows.id, flow.id));
  await say(msg.chat.id, MANAGER_TAP_CREATE);
}

/** Disconnect: a managed bot's token is replaced, so any copy of the old one stops working; the bot stays the user's. */
export async function releaseManagedBot(ctx: Ctx, userId: string, values: Record<string, string> | null): Promise<void> {
  if (!values?.managed || !values.bot_id) return;
  const botId = Number(values.bot_id);
  const m = await managerInfo(ctx);
  if (m) await tg(ctx, m.token, "replaceManagedBotToken", { user_id: botId });
  await ctx.db.delete(telegramBots).where(and(eq(telegramBots.botId, botId), eq(telegramBots.userId, userId)));
}

/**
 * A new bot is taking over the user's Telegram connection: release the managed bot it replaces (its old token stops
 * working) and forget every other bot mapped to this user, so a later managed_bot update for an old bot can neither
 * re-point the connection to it (token change) nor disconnect the new one (owner change).
 */
export async function releasePreviousBot(ctx: Ctx, userId: string, keepBotId?: number): Promise<void> {
  const [row] = await ctx.db.select({ v: connections.vaultItemId }).from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.connectionId, "telegram")));
  const item = row?.v ? await ctx.vault.get(userId, row.v, { kinds: ["user"] }).catch(() => null) : null;
  if (item?.values && Number(item.values.bot_id) !== keepBotId) await releaseManagedBot(ctx, userId, item.values);
  await ctx.db.delete(telegramBots).where(keepBotId === undefined ? eq(telegramBots.userId, userId)
    : and(eq(telegramBots.userId, userId), ne(telegramBots.botId, keepBotId)));
}

/** Own-bot flow, step 1: the pasted token must be a working bot. */
export async function checkOwnBotToken(ctx: Ctx, token: string): Promise<{ ok: true; username: string; id: number } | { ok: false; message: string }> {
  const t = token.trim();
  if (!BOT_TOKEN_RE.test(t)) return { ok: false, message: "That isn't a working bot token. Copy the whole line from BotFather." };
  const me = await tg<TgUser>(ctx, t, "getMe");
  if (!me.ok || !me.result.username) return { ok: false, message: "That isn't a working bot token. Copy the whole line from BotFather." };
  // A bot reused from elsewhere may have a webhook, which makes getUpdates fail with 409.
  await tg(ctx, t, "deleteWebhook", { drop_pending_updates: false });
  return { ok: true, username: me.result.username, id: me.result.id };
}

/** Own-bot flow, step 2: look for the owner's `/start <code>`; returns their Telegram id and chat once seen. */
export async function findOwnStart(ctx: Ctx, token: string, code: string, offset: number): Promise<{ offset: number; owner?: { id: number; chatId: number } }> {
  const r = await tg<TgUpdate[]>(ctx, token, "getUpdates", { offset, timeout: 0, allowed_updates: ["message"] });
  if (!r.ok) return { offset };
  let next = offset;
  let owner: { id: number; chatId: number } | undefined;
  for (const u of r.result) {
    next = Math.max(next, u.update_id + 1);
    const m = u.message;
    if (!owner && m?.from && !m.from.is_bot && m.text?.trim() === `/start ${code}`) owner = { id: m.from.id, chatId: m.chat.id };
  }
  return { offset: next, ...(owner ? { owner } : {}) };
}
