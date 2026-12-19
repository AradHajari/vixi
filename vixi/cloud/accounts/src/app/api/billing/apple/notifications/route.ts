import { json } from "@/lib/api";
import { logger } from "@/lib/logger";
import { AppleNotificationRejected, processAppleNotification } from "@/lib/store/apple";
import { storeEnabled } from "@/lib/store/subscriptions";

export const dynamic = "force-dynamic";

/**
 * App Store Server Notifications V2. Authenticated only by the JWS chain to Apple's root. Answers
 * 400 for a payload that does not verify and 500 on failure, so Apple retries.
 */
export async function POST(req: Request): Promise<Response> {
  if (!storeEnabled("apple")) return json({ error: "store_disabled" }, { status: 503 });
  let signedPayload: unknown;
  try {
    signedPayload = ((await req.json()) as { signedPayload?: unknown }).signedPayload;
  } catch {
    return json({ error: "invalid_json" }, { status: 400 });
  }
  if (typeof signedPayload !== "string") return json({ error: "invalid_request" }, { status: 400 });
  try {
    const outcome = await processAppleNotification(signedPayload);
    return json({ received: true, outcome });
  } catch (err) {
    if (err instanceof AppleNotificationRejected) {
      logger.warn({ reason: err.message }, "apple notification: refused");
      return json({ error: "invalid_signature" }, { status: 400 });
    }
    logger.error({ err }, "apple notification: processing failed");
    return json({ error: "processing_failed" }, { status: 500 });
  }
}
