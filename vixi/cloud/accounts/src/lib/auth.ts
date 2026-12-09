import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { emailOTP, jwt } from "better-auth/plugins";
import { setTxtResolver } from "./dns-resolver";
import { getDb, schema } from "@/db";
import { slugFromAgentCallback, parseAgentsOrigin, agentRedirectPattern } from "./agent-url";
import { emails, sendInBackground } from "./email";
import { logger } from "./logger";
import { onUserDeleted } from "./account-deletion";
import { slugExists } from "./instances";
import { hashOAuthToken } from "./oauth-tokens";
import { orgAuditHook, organizationPlugin, sessionCreated, ssoPlugin, ssoRegisterGuard } from "./org-auth";
import { scimEvents, scimPlugin } from "./scim";
import { signUpAllowed } from "./signup";
import { vixiWebSession } from "./web-session-plugin";

export const AGENT_CLIENT_ID = "vixi-agent";
export const DESKTOP_CLIENT_ID = "vixi-desktop";
export const MOBILE_CLIENT_ID = "vixi-mobile";
export const AUTH_BASE_PATH = "/api/auth";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function socialProviders() {
  const providers: Parameters<typeof betterAuth>[0]["socialProviders"] = {};
  const g = { id: process.env.GOOGLE_CLIENT_ID?.trim(), secret: process.env.GOOGLE_CLIENT_SECRET?.trim() };
  if (g.id && g.secret) providers.google = { clientId: g.id, clientSecret: g.secret, prompt: "select_account" };
  const a = { id: process.env.APPLE_CLIENT_ID?.trim(), secret: process.env.APPLE_CLIENT_SECRET?.trim() };
  if (a.id && a.secret) {
    providers.apple = {
      clientId: a.id,
      clientSecret: a.secret,
      ...(process.env.APPLE_APP_BUNDLE_IDENTIFIER ? { appBundleIdentifier: process.env.APPLE_APP_BUNDLE_IDENTIFIER } : {}),
    };
  }
  return providers;
}

/** `VIXI_SSO_TRUSTED_ORIGINS`: comma-separated origins of identity providers on private networks. */
function ssoTrustedOrigins(): string[] {
  return (process.env.VIXI_SSO_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new URL(s).origin);
}

export function enabledSocialProviders(): { google: boolean; apple: boolean } {
  const p = socialProviders() ?? {};
  return { google: Boolean(p.google), apple: Boolean(p.apple) };
}

function createAuth() {
  const baseURL = required("VIXI_BASE_URL");
  const base = new URL(baseURL);
  const agentsOrigin = parseAgentsOrigin(required("VIXI_AGENTS_ORIGIN"));
  const pattern = agentRedirectPattern(agentsOrigin);
  const production = process.env.NODE_ENV === "production";
  const requireVerification = production || process.env.VIXI_REQUIRE_EMAIL_VERIFICATION !== "false";
  if (production && !process.env.RESEND_API_KEY) {
    logger.warn("RESEND_API_KEY is not set: sign-in emails are written to the log instead of sent");
  }
  // SSO domain verification looks up a DNS TXT record; a deployment (or the dev mock) may name the
  // resolver to ask, "host:port".
  setTxtResolver(process.env.VIXI_DNS_RESOLVER);

  return betterAuth({
    appName: "Vixi AI",
    baseURL,
    basePath: AUTH_BASE_PATH,
    secret: required("BETTER_AUTH_SECRET"),
    // Plus identity providers on private addresses that SSO may call (self-hosted IdPs, the dev mock).
    trustedOrigins: [base.origin, ...ssoTrustedOrigins()],
    // Real transactions: SCIM provisioning (src/lib/scim.ts) requires them.
    database: drizzleAdapter(getDb(), { provider: "pg", schema, transaction: true }),
    // The OAuth provider's ID tokens come from the JWT plugin; its own /token route is not needed.
    disabledPaths: ["/token"],
    session: {
      storeSessionInDatabase: true,
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 15,
    },
    // A directory's first sync sends a request per person and group.
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100, customRules: { "/scim/v2/*": { window: 60, max: 1200 } } },
    advanced: {
      cookiePrefix: "vixi",
      useSecureCookies: base.protocol === "https:",
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 256,
      requireEmailVerification: requireVerification,
      autoSignIn: !requireVerification,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        sendInBackground(emails.resetPassword(user.email, url));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        sendInBackground(emails.verify(user.email, url));
      },
    },
    socialProviders: socialProviders(),
    // Every way in that creates a user (password, email code, Google, Apple) passes this check.
    databaseHooks: {
      user: {
        create: {
          before: async (newUser) => {
            if (!signUpAllowed(newUser.email, process.env.VIXI_ALLOWED_EMAILS)) {
              throw new APIError("FORBIDDEN", { code: "SIGNUP_CLOSED", message: "Sign-up is closed on this Vixi." });
            }
            return { data: newUser };
          },
        },
      },
      session: {
        create: {
          after: async (session, ctx) => {
            await sessionCreated(session, ctx?.path).catch((err: unknown) => logger.error({ err }, "audit: sign-in not recorded"));
          },
        },
      },
    },
    hooks: {
      before: ssoRegisterGuard,
      after: orgAuditHook,
    },
    account: { accountLinking: { enabled: true, trustedProviders: ["google", "apple"] } },
    user: {
      deleteUser: {
        enabled: true,
        sendDeleteAccountVerification: async ({ user, url }) => {
          sendInBackground(emails.deleteAccount(user.email, url));
        },
        beforeDelete: async (user) => {
          await onUserDeleted(user.id);
        },
      },
    },
    plugins: [
      // ES256: upstream's self-hosted OIDC verifier (which agents use) accepts RS*/ES* only, not EdDSA.
      jwt({ disableSettingJwtHeader: true, jwks: { keyPairConfig: { alg: "ES256" } } }),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "profile", "email", "offline_access"],
        cachedTrustedClients: new Set([AGENT_CLIENT_ID, DESKTOP_CLIENT_ID, MOBILE_CLIENT_ID]),
        // prompt=create (the mobile app's "Create account") opens the sign-up page.
        signup: { page: "/sign-up" },
        // Opaque tokens are stored with our own (identical to the default) hash, so the Vixi API can
        // verify mobile access tokens itself (src/lib/oauth-tokens.ts).
        storeTokens: { hash: (token) => hashOAuthToken(token) },
        // Refresh tokens rotate on every use; reusing an old one revokes the whole family.
        refreshTokenReuseInterval: 0,
        allowDynamicClientRegistration: false,
        // Access tokens for the Vixi API (desktop model access) are JWTs with this audience.
        resources: [{ identifier: `${base.origin}/api`, name: "Vixi API" }],
        // Agents live at https://<slug>.agents.<domain>/auth/callback. The `vixi-agent` client registers
        // the wildcard pattern; a callback is accepted only for an exact agent URL whose slug is a
        // live instance. Every other client keeps exact matching.
        validateRedirectUri: async (uri, registeredUris, defaultResult) => {
          if (defaultResult) return true;
          if (!registeredUris.includes(pattern)) return false;
          const slug = slugFromAgentCallback(uri, agentsOrigin);
          return slug !== null && (await slugExists(slug));
        },
        // http is accepted only for native clients on loopback (vixi-desktop, RFC 8252), which the
        // plugin allows by itself; every other http redirect is refused. The mobile app's
        // vixi://auth/callback is an exact, registered native redirect.
        allowInsecureRedirectUri: () => false,
      }),
      passkey({
        rpID: base.hostname,
        rpName: "Vixi AI",
        origin: base.origin,
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 5,
        sendVerificationOnSignUp: false,
        disableSignUp: false,
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          sendInBackground(emails.otp(email, otp, type));
        },
      }),
      vixiWebSession(),
      organizationPlugin(),
      ssoPlugin(),
      scimPlugin(),
      scimEvents(),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;

/** The Better Auth instance, created on first use (so builds and tests need no env). */
export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}

export function resetAuthForTests(): void {
  instance = undefined;
}
