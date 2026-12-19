import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { getAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

// RFC 8414 metadata for the issuer <origin>/api/auth.
export const GET = (req: Request) =>
  oauthProviderAuthServerMetadata(getAuth(), { headers: { "Access-Control-Allow-Origin": "*" } })(req);
