import { json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { toolsListing } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

/** An app's tools for the Connectors page, with an ETag the client revalidates against. */
export const GET = connectorHandler(async (req: Request, ctx: { params: Promise<{ slug: string }> }) => {
  await requireConnectorUser(req);
  const listing = toolsListing((await ctx.params).slug);
  if (req.headers.get("if-none-match") === listing.etag) return new Response(null, { status: 304, headers: { etag: listing.etag } });
  return json(listing.body, { headers: { etag: listing.etag } });
});
