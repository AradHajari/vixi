import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

// Better Auth, including the OIDC issuer (/api/auth/oauth2/*, /api/auth/jwks and
// /api/auth/.well-known/openid-configuration).
const handlers = () => toNextJsHandler(getAuth());

export const GET = (req: Request) => handlers().GET(req);
export const POST = (req: Request) => handlers().POST(req);
