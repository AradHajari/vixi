import { oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { getAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

// The issuer is <origin>/api/auth; its discovery document is also published at the origin root so
// clients that only know the host find it (CONTRACT.md, Identity).
export const GET = (req: Request) =>
  oauthProviderOpenIdConfigMetadata(getAuth(), { headers: { "Access-Control-Allow-Origin": "*" } })(req);
