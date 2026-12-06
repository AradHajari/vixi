import { z } from "zod";
import { ApiError, handler, json, parseBody, requireUser } from "@/lib/api";
import { isInApp } from "@/lib/in-app";
import { createCheckout } from "@/lib/stripe/billing";

export const dynamic = "force-dynamic";

const Body = z.object({ plan: z.enum(["plus", "pro"]), interval: z.enum(["month", "year"]) });

export const POST = handler(async (req: Request) => {
  // Store rules: no purchase outside the store from inside the apps (CONTRACT.md "In-app purchases").
  if (isInApp(req.headers)) throw new ApiError(403, "in_app", "Plans are available in the Vixi app's settings.");
  const u = await requireUser(req);
  const { plan, interval } = await parseBody(req, Body);
  return json({ url: await createCheckout(u, plan, interval) });
});
