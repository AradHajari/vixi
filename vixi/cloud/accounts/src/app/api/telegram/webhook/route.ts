import { safeEqual } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { handleUpdate, managerBot, webhookSecret, type TelegramUpdate } from "@/lib/telegram-pairing";

export const dynamic = "force-dynamic";

/**
 * The manager bot's webhook (registered at server start with `allowed_updates: ["managed_bot"]`).
 * Telegram signs each call with the secret we registered; anything else is refused.
 */
export async function POST(req: Request): Promise<Response> {
  const bot = managerBot();
  const secret = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!bot || !safeEqual(secret, webhookSecret(bot))) return new Response(null, { status: 401 });
  let update: TelegramUpdate;
  try {
    update = (await req.json()) as TelegramUpdate;
  } catch {
    return new Response(null, { status: 400 });
  }
  try {
    await handleUpdate(update);
  } catch (err) {
    // A 5xx makes Telegram redeliver the update later.
    logger.error({ err }, "telegram: webhook update failed");
    return new Response(null, { status: 500 });
  }
  return Response.json({ ok: true });
}
