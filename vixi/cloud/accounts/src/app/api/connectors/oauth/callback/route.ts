import { NextResponse } from "next/server";
import { completeCallback, donePath, LinkError } from "@/lib/connectors/oauth";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const base = () => new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;

/** Every app's OAuth redirect URI: finish the connection, then show the done page. */
export async function GET(req: Request): Promise<Response> {
  try {
    return NextResponse.redirect(`${base()}${donePath(await completeCallback(new URL(req.url).searchParams))}`, 302);
  } catch (err) {
    if (!(err instanceof LinkError)) logger.error({ err }, "connector: callback failed");
    const reason = err instanceof LinkError ? err.message : "Vixi could not finish the connection. Try again from Vixi.";
    return NextResponse.redirect(`${base()}/connections/done?${new URLSearchParams({ status: "failed", reason })}`, 302);
  }
}
