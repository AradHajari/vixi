import { z } from "zod";
import { handler, json, parseBody, requireUser } from "@/lib/api";
import { acceptGooglePurchase } from "@/lib/store/google";

export const dynamic = "force-dynamic";

const Body = z.object({ productId: z.string().min(1).max(200), purchaseToken: z.string().min(1).max(4_000) });

/** A Play Billing purchase the app saw; verified with the Play Developer API and acknowledged. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { productId, purchaseToken } = await parseBody(req, Body);
  return json(await acceptGooglePurchase(u, productId, purchaseToken));
});
