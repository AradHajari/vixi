// Vixi AI for Work E0.5: enterprise SSO (OIDC + SAML) and SCIM admin types (CONTRACT §2 "SSO and SCIM").
import { z } from "zod";
import { RoleSchema } from "./org.ts";

const Url = z.string().trim().url().max(2000);
const ClaimName = z.string().trim().min(1).max(200);

/** Shared by both kinds: JIT, default role and IdP group → org group mapping. */
const Common = {
  /** Create org members on first SSO sign-in (otherwise only SCIM/invited people may sign in). Default true. */
  jit: z.boolean().optional(),
  /** Role for JIT/SCIM-created members (default member; falls back to viewer when no seat is free). */
  defaultRole: RoleSchema.refine((r) => r !== "owner", "owner can't be the default role").optional(),
  /** IdP group value (name or id) → org group id. Unmapped values match groups by externalId, then by name. */
  groupMap: z.record(z.string(), z.string().uuid()).optional(),
};

export const OidcSsoConfig = z.object({
  issuer: Url,
  clientId: z.string().trim().min(1).max(500),
  /** Write-only. Omit on update to keep the stored secret. */
  clientSecret: z.string().min(1).max(2000).optional(),
  /** Extra scopes beyond `openid email profile` (e.g. `groups` for Okta). */
  scopes: z.array(z.string().trim().regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/)).max(20).optional(),
  claims: z.object({ email: ClaimName.optional(), name: ClaimName.optional(), groups: ClaimName.optional() }).optional(),
  ...Common,
});
export type OidcSsoConfig = z.infer<typeof OidcSsoConfig>;

export const SamlSsoConfig = z.object({
  /** Either the IdP metadata XML, a metadata URL, or the three manual fields below. */
  metadataXml: z.string().max(500_000).optional(),
  metadataUrl: Url.optional(),
  entryPoint: Url.optional(),
  idpIssuer: z.string().trim().min(1).max(1000).optional(),
  /** PEM or bare base64 X.509 signing certificates. */
  certs: z.array(z.string().max(20_000)).max(5).optional(),
  /** IdP-initiated sign-in (from the Okta/Entra dashboard tile). Off by default: SP-initiated only. */
  allowIdpInitiated: z.boolean().optional(),
  attributes: z.object({ email: ClaimName.optional(), name: ClaimName.optional(), groups: ClaimName.optional() }).optional(),
  ...Common,
});
export type SamlSsoConfig = z.infer<typeof SamlSsoConfig>;

export const PutSsoBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("oidc"), config: OidcSsoConfig, enforce: z.boolean().default(false), breakGlassUserId: z.string().uuid().nullable().optional(), confirmLockoutRisk: z.boolean().optional() }),
  z.object({ kind: z.literal("saml"), config: SamlSsoConfig, enforce: z.boolean().default(false), breakGlassUserId: z.string().uuid().nullable().optional(), confirmLockoutRisk: z.boolean().optional() }),
]);
export type PutSsoBody = z.infer<typeof PutSsoBody>;
export type PutSsoInput = z.input<typeof PutSsoBody>;

/** GET/PUT /v1/orgs/current/sso. Secrets are never returned. */
export interface OrgSsoView {
  kind: "oidc" | "saml" | null;
  enforce: boolean;
  breakGlassUserId: string | null;
  /** Redacted config: secrets → `hasClientSecret`, certs → SHA-256 fingerprints. */
  config: Record<string, unknown>;
  /** Values to paste into the IdP. */
  sp: { startUrl: string; redirectUri: string; entityId: string; acsUrl: string; metadataUrl: string; scimBaseUrl: string };
  scim: { enabled: boolean; tokenCreatedAt: string | null };
  updatedAt: string | null;
}

/** GET /v1/sso/discover?email= */
export type SsoDiscovery = { sso: false } | { sso: true; orgName: string; slug: string; kind: "oidc" | "saml"; enforce: boolean; startUrl: string };

/** POST /v1/orgs/current/sso/scim-token (the token is shown once). */
export interface ScimTokenResult { token: string; baseUrl: string; createdAt: string }
