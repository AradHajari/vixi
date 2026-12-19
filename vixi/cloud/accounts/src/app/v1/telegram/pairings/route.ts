import { handler, json } from "@/lib/api";
import { clientAddress, rateLimit } from "@/lib/rate-limit";
import { createPairing } from "@/lib/telegram-pairing";

export const dynamic = "force-dynamic";

/**
 * Start a Telegram "Create with QR" pairing (upstream's client protocol; src/lib/telegram-pairing.ts).
 * Anonymous like upstream's: the poll token it returns is the only credential for the result.
 */
export const POST = handler(async (req: Request) => {
  rateLimit(`tg-pair:${clientAddress(req)}`, 10, 10 * 60_000);
  const body = (await req.json().catch(() => ({}))) as { bot_name?: unknown };
  return json(await createPairing(body?.bot_name), { status: 201 });
});
