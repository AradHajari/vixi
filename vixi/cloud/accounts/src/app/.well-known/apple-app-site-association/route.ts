import { NextResponse } from "next/server";
import { appleAppSiteAssociation } from "@/lib/app-links";

export const dynamic = "force-dynamic";

/** Universal Links for the iOS app (`<APPLE_TEAM_ID>.dev.tavix.vixi`, `/open/*`). 404 until configured. */
export function GET(): Response {
  const body = appleAppSiteAssociation(process.env.APPLE_TEAM_ID);
  if (!body) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
}
