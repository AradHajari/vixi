import { createHash, randomInt } from "node:crypto";
import { and, eq, gt, lt, or } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { telegramPairing } from "@/db/schema/app";
import { ApiError } from "./api-error";
import { randomToken, safeEqual } from "./crypto";
import { logger } from "./logger";

/**
 * Telegram "Create with QR": Vixi's pairing service, speaking the protocol upstream's client uses
 * (hermes_cli/telegram_managed_bot.py and the dashboard's /api/messaging/telegram/onboarding/*):
 *
 *   POST /v1/telegram/pairings {bot_name}        → {pairing_id, poll_token, suggested_username, deep_link, qr_payload, expires_at}
 *   GET  /v1/telegram/pairings/:id (Bearer poll) → {status: "waiting"} | {status: "ready", token, bot_username, owner_user_id}
 *
 * The deep link opens Telegram's "create a bot" sheet for a bot managed by Vixi's manager bot
 * (Bot Management Mode, Bot API `managed_bot` updates). When the person confirms, Telegram sends the
 * manager a `managed_bot` update (src/app/api/telegram/webhook); the pairing is matched on the
 * suggested username. The new bot's token is fetched from Telegram (`getManagedBotToken`) only
 * inside the poll that claims the pairing and is returned to that caller, once: Vixi never stores it.
 */

export const PAIRING_TTL_MS = 10 * 60_000;
/** Once Telegram reports the bot, the client has this long to collect the token. */
export const CLAIM_WINDOW_MS = 15 * 60_000;
/** Ended pairings are deleted after this long (sweepTelegramPairings). */
export const PAIRING_RETENTION_MS = 24 * 60 * 60_000;

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const DEFAULT_BOT_NAME = "Vixi";

export interface ManagerBot {
  token: string;
  apiUrl: string;
}

/** The manager bot, or null when TELEGRAM_MANAGER_BOT_TOKEN is not set (the service answers 503). */
export function managerBot(): ManagerBot | null {
  const token = process.env.TELEGRAM_MANAGER_BOT_TOKEN?.trim();
  if (!token) return null;
  return { token, apiUrl: (process.env.TELEGRAM_API_URL?.trim() || "https://api.telegram.org").replace(/\/+$/, "") };
}

export function hashPollToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

/** The secret Telegram sends with each webhook call (`X-Telegram-Bot-Api-Secret-Token`), derived from the bot token. */
export function webhookSecret(bot: ManagerBot): string {
  return createHash("sha256").update(`vixi-telegram-webhook:${bot.token}`, "utf8").digest("base64url");
}

export type TelegramCall = <T>(bot: ManagerBot, method: string, params: Record<string, unknown>) => Promise<T>;

/** One Bot API call; throws with Telegram's description on `ok: false`. */
export const callTelegram: TelegramCall = async <T>(bot: ManagerBot, method: string, params: Record<string, unknown>) => {
  const res = await fetch(`${bot.apiUrl}/bot${bot.token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!res.ok || !body.ok) throw new Error(`Telegram ${method} failed: ${res.status} ${body.description ?? ""}`.trim());
  return body.result as T;
};

let telegram: TelegramCall = callTelegram;
export function setTelegramForTests(fn: TelegramCall | undefined): void {
  telegram = fn ?? callTelegram;
  managerUsername = undefined;
}

let managerUsername: Promise<string> | undefined;

/** The manager bot's @username (getMe), cached for the process. */
async function managerBotUsername(bot: ManagerBot): Promise<string> {
  managerUsername ??= telegram<{ username?: string }>(bot, "getMe", {}).then((me) => {
    if (!me.username) throw new Error("getMe returned no username");
    return me.username;
  });
  try {
    return await managerUsername;
  } catch (err) {
    managerUsername = undefined;
    throw err;
  }
}

function notConfigured(): ApiError {
  return new ApiError(503, "telegram_manager_bot_token_not_configured", "Telegram setup is not configured on this server.");
}

function pairingId(): string {
  let out = "";
  for (let i = 0; i < 16; i++) out += ID_ALPHABET.charAt(randomInt(ID_ALPHABET.length));
  return out;
}

/** Upstream clients' built-in default name, which a Vixi user should not find on their new bot. */
const UPSTREAM_DEFAULT_NAMES = new Set(["Hermes Agent", "Hermes"]);

/** The suggested display name (Telegram allows 64 characters; the person can still edit it). */
function cleanBotName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 64) : "";
  return !name || UPSTREAM_DEFAULT_NAMES.has(name) ? DEFAULT_BOT_NAME : name;
}

export interface PairingCreated {
  pairing_id: string;
  poll_token: string;
  suggested_username: string;
  deep_link: string;
  qr_payload: string;
  expires_at: string;
}

export async function createPairing(botName: unknown, opts: { db?: Db; now?: Date } = {}): Promise<PairingCreated> {
  const bot = managerBot();
  if (!bot) throw notConfigured();
  let manager: string;
  try {
    manager = await managerBotUsername(bot);
  } catch (err) {
    logger.error({ err }, "telegram: manager bot getMe failed");
    throw new ApiError(502, "telegram_unavailable", "Telegram setup service is unavailable. Try again shortly.");
  }
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const id = pairingId();
  const pollToken = randomToken("vtp_");
  const suggested = `vixi_${id}_bot`;
  const name = cleanBotName(botName);
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
  await db.insert(telegramPairing).values({
    id,
    pollTokenHash: hashPollToken(pollToken),
    suggestedUsername: suggested,
    botName: name,
    expiresAt,
    createdAt: now,
  });
  const link = new URL(`https://t.me/newbot/${encodeURIComponent(manager)}/${suggested}`);
  link.searchParams.set("name", name);
  return {
    pairing_id: id,
    poll_token: pollToken,
    suggested_username: suggested,
    deep_link: link.toString(),
    qr_payload: link.toString(),
    expires_at: expiresAt.toISOString(),
  };
}

export type PollResult =
  | { status: "waiting"; expires_at: string }
  | { status: "ready"; token: string; bot_username: string | null; owner_user_id: number | null };

/**
 * The poll from the client that started the pairing. The first poll after Telegram reported the bot
 * claims the pairing (atomically), fetches the token from Telegram and returns it; later polls see
 * `claimed`. If Telegram fails, the claim is released so the client's next poll tries again.
 */
export async function pollPairing(
  id: string,
  pollToken: string | null,
  opts: { db?: Db; now?: Date } = {},
): Promise<PollResult> {
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const rows = await db.select().from(telegramPairing).where(eq(telegramPairing.id, id)).limit(1);
  const row = rows[0];
  if (!row) throw new ApiError(404, "not_found", "Telegram pairing was not found.");
  if (!pollToken || !safeEqual(hashPollToken(pollToken), row.pollTokenHash)) {
    throw new ApiError(401, "unauthorized", "Wrong poll token for this pairing.");
  }
  if (row.status === "claimed") throw new ApiError(410, "claimed", "Telegram setup was already claimed.");
  if (row.expiresAt <= now) throw new ApiError(410, "expired", "Telegram setup expired.");
  if (row.status === "waiting") return { status: "waiting", expires_at: row.expiresAt.toISOString() };

  const bot = managerBot();
  if (!bot) throw notConfigured();
  const claimed = await db
    .update(telegramPairing)
    .set({ status: "claimed", claimedAt: now })
    .where(and(eq(telegramPairing.id, id), eq(telegramPairing.status, "created")))
    .returning();
  const c = claimed[0];
  if (!c?.botUserId) throw new ApiError(410, "claimed", "Telegram setup was already claimed.");
  let token: string;
  try {
    token = await telegram<string>(bot, "getManagedBotToken", { user_id: Number(c.botUserId) });
  } catch (err) {
    logger.error({ err, pairing: id }, "telegram: getManagedBotToken failed");
    await db.update(telegramPairing).set({ status: "created", claimedAt: null }).where(eq(telegramPairing.id, id));
    throw new ApiError(502, "telegram_token_fetch_failed", "Telegram could not finish bot setup. Try again.");
  }
  // The token went to the caller; keep nothing that identifies the person beyond the bot's name.
  await db.update(telegramPairing).set({ ownerTelegramId: null, botUserId: null }).where(eq(telegramPairing.id, id));
  logger.info({ pairing: id, bot: c.botUsername }, "telegram: pairing claimed");
  return {
    status: "ready",
    token,
    bot_username: c.botUsername,
    owner_user_id: c.ownerTelegramId ? Number(c.ownerTelegramId) : null,
  };
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}

export interface TelegramUpdate {
  update_id?: number;
  managed_bot?: { user?: TelegramUser; bot?: TelegramUser };
}

/**
 * A webhook update. `managed_bot` (a bot was created to be managed by ours, or its token or owner
 * changed) marks the waiting pairing with that username as created. Anything else is ignored.
 */
export async function handleUpdate(update: TelegramUpdate, opts: { db?: Db; now?: Date } = {}): Promise<"created" | "ignored"> {
  const managed = update.managed_bot;
  const botUser = managed?.bot;
  const creator = managed?.user;
  if (!botUser?.username || !Number.isSafeInteger(botUser.id) || !creator || !Number.isSafeInteger(creator.id)) return "ignored";
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const rows = await db
    .update(telegramPairing)
    .set({
      status: "created",
      botUserId: String(botUser.id),
      botUsername: botUser.username,
      ownerTelegramId: String(creator.id),
      expiresAt: new Date(now.getTime() + CLAIM_WINDOW_MS),
    })
    .where(
      and(
        eq(telegramPairing.suggestedUsername, botUser.username.toLowerCase()),
        eq(telegramPairing.status, "waiting"),
        gt(telegramPairing.expiresAt, now),
      ),
    )
    .returning({ id: telegramPairing.id });
  if (rows.length === 0) {
    logger.info({ bot: botUser.username }, "telegram: managed bot with no waiting pairing (username changed, or expired)");
    return "ignored";
  }
  logger.info({ pairing: rows[0]?.id, bot: botUser.username }, "telegram: managed bot created");
  return "created";
}

/** Point the manager bot's webhook at this service (idempotent; run at server start). */
export async function registerWebhook(baseUrl: string): Promise<boolean> {
  const bot = managerBot();
  if (!bot) return false;
  await telegram<boolean>(bot, "setWebhook", {
    url: `${new URL(baseUrl).origin}/api/telegram/webhook`,
    secret_token: webhookSecret(bot),
    allowed_updates: ["managed_bot"],
    drop_pending_updates: false,
  });
  return true;
}

/** Delete pairings that ended (claimed or expired) more than a day ago. */
export async function sweepTelegramPairings(db: Db = getDb(), now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PAIRING_RETENTION_MS);
  const rows = await db
    .delete(telegramPairing)
    .where(or(lt(telegramPairing.expiresAt, cutoff), and(eq(telegramPairing.status, "claimed"), lt(telegramPairing.claimedAt, cutoff))))
    .returning({ id: telegramPairing.id });
  return rows.length;
}
