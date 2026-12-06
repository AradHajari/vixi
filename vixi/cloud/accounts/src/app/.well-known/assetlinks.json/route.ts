import { NextResponse } from "next/server";
import { assetLinks } from "@/lib/app-links";

export const dynamic = "force-dynamic";

/** App Links for the Android app (`dev.tavix.vixi`, release certificate SHA-256). 404 until configured. */
export function GET(): Response {
  const body = assetLinks(process.env.ANDROID_CERT_SHA256);
  if (!body) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
}
