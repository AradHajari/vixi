import { NextResponse } from "next/server";
import { agentUrl, parseAgentsOrigin } from "@/lib/agent-url";
import { agentPathUrl } from "@/lib/app-links";
import { getAuth } from "@/lib/auth";
import { getInstanceForUser } from "@/lib/instances";

export const dynamic = "force-dynamic";

const go = (to: string | URL) => NextResponse.redirect(to, { status: 302, headers: { "Cache-Control": "no-store" } });

/**
 * `/open/<path>` in a browser without the app: the same path on the signed-in user's agent.
 * Signed out → sign in first and come back; no agent yet → the launcher, which creates one.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const base = process.env.VIXI_BASE_URL ?? url.origin;
  const here = url.pathname + url.search;

  const session = await getAuth().api.getSession({ headers: req.headers });
  if (!session) return go(new URL(`/sign-in?next=${encodeURIComponent(here)}`, base));
  const inst = await getInstanceForUser(session.user.id);
  if (!inst || inst.status === "deleting") return go(new URL("/", base));
  const origin = agentUrl(inst.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? ""));
  const target = agentPathUrl(origin, url.pathname.slice("/open".length) || "/", url.search);
  return go(target ?? new URL("/", base));
}
