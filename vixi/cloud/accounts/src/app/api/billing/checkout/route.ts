import { z } from "zod";
import { handler, json, parseBody, requireUser } from "@/lib/api";
import { createCheckout } from "@/lib/stripe/billing";

export const dynamic = "force-dynamic";

const Body = z.object({ plan: z.enum(["plus", "pro"]), interval: z.enum(["month", "year"]) });

export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { plan, interval } = await parseBody(req, Body);
  return json({ url: await createCheckout(u, plan, interval) });
});
