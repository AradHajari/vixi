import { NextResponse } from "next/server";
import { authorizeUrl, LinkError } from "@/lib/connectors/oauth";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const base = () => new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;

/** A connection link from the agent: send the browser to the app's consent screen. */
export async function GET(req: Request): Promise<Response> {
  try {
    return NextResponse.redirect(await authorizeUrl(new URL(req.url).searchParams.get("state") ?? ""), 302);
  } catch (err) {
    if (!(err instanceof LinkError)) logger.error({ err }, "connector: start failed");
    const reason = err instanceof LinkError ? err.message : "Vixi could not start the connection. Try again in a moment.";
    return NextResponse.redirect(`${base()}/connections/done?${new URLSearchParams({ status: "failed", reason })}`, 302);
  }
}
