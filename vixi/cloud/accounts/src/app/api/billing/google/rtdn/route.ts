import { json } from "@/lib/api";
import { logger } from "@/lib/logger";
import { processRtdn, verifyPushToken, type PushBody } from "@/lib/store/google";
import { storeEnabled } from "@/lib/store/subscriptions";

export const dynamic = "force-dynamic";

/**
 * Play Real-time developer notifications, pushed by Pub/Sub with a Google-signed OIDC token whose
 * audience is GOOGLE_PLAY_RTDN_AUDIENCE. 2xx acknowledges the message; 500 makes Pub/Sub retry.
 */
export async function POST(req: Request): Promise<Response> {
  if (!storeEnabled("google")) return json({ error: "store_disabled" }, { status: 503 });
  if (!(await verifyPushToken(req.headers.get("authorization")))) return json({ error: "unauthorized" }, { status: 401 });
  let body: PushBody;
  try {
    body = (await req.json()) as PushBody;
  } catch {
    return json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    const outcome = await processRtdn(body);
    return json({ received: true, outcome });
  } catch (err) {
    logger.error({ err }, "google RTDN: processing failed");
    return json({ error: "processing_failed" }, { status: 500 });
  }
}
