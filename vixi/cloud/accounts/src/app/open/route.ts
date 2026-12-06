import { NextResponse } from "next/server";
import { agentLinkUrl } from "@/lib/app-links";

export const dynamic = "force-dynamic";

/**
 * `/open?url=<agent url>` in a browser without the app (the app catches it as a Universal or App
 * Link). Follows only agent URLs on this deployment; anything else goes to the launcher.
 */
export function GET(req: Request): Response {
  const base = process.env.VIXI_BASE_URL ?? new URL(req.url).origin;
  const target = agentLinkUrl(new URL(req.url).searchParams.get("url"), process.env.VIXI_AGENTS_ORIGIN ?? "");
  return NextResponse.redirect(target ?? new URL("/", base), { status: 302, headers: { "Cache-Control": "no-store" } });
}
