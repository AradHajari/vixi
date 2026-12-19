import { handler, json, requireAgent } from "@/lib/api";
import { takeDecisions } from "@/lib/approvals";

export const dynamic = "force-dynamic";

/** Longest long poll; the agent asks again right after. Below common proxy idle timeouts (60 s). */
const MAX_WAIT_S = 25;

/**
 * The phone's answers for the calling agent, each handed over once: `{ decisions: [...] }`.
 * `?wait=<seconds>` holds the request open until an answer arrives or the time is up.
 */
export const GET = handler(async (req: Request) => {
  const agent = await requireAgent(req);
  const raw = Number(new URL(req.url).searchParams.get("wait") ?? 0);
  const wait = Number.isFinite(raw) ? Math.min(MAX_WAIT_S, Math.max(0, raw)) : 0;
  const decisions = await takeDecisions(agent, wait * 1000, req.signal);
  return json({ decisions });
});
