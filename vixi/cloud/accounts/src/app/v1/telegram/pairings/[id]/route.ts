import { ApiError, handler, json } from "@/lib/api";
import { pollPairing } from "@/lib/telegram-pairing";

export const dynamic = "force-dynamic";

/** Poll a pairing with its `Bearer <poll_token>`: `waiting`, or `ready` with the new bot's token (once). */
export const GET = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (!/^[a-z0-9]{16}$/.test(id)) throw new ApiError(404, "not_found", "Telegram pairing was not found.");
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return json(await pollPairing(id, m?.[1] ?? null));
});
