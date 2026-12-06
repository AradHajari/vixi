import { handler, json, requireUser } from "@/lib/api";
import { planForUser } from "@/lib/instances";

export const dynamic = "force-dynamic";

export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  const plan = await planForUser(u.id);
  return json({ id: u.id, email: u.email, name: u.name, plan, createdAt: u.createdAt.toISOString() });
});
