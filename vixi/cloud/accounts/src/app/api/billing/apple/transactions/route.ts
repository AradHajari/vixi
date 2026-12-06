import { z } from "zod";
import { handler, json, parseBody, requireUser } from "@/lib/api";
import { acceptAppleTransaction } from "@/lib/store/apple";

export const dynamic = "force-dynamic";

const Body = z.object({ signedTransaction: z.string().min(1).max(20_000) });

/** A StoreKit 2 transaction the app saw (new or restored), sent before the app finishes it. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { signedTransaction } = await parseBody(req, Body);
  return json(await acceptAppleTransaction(u, signedTransaction));
});
