import { z } from "zod";

/**
 * Environment for Vixi Cloud. Parsed lazily, so `next build` and unit tests can import modules
 * without a full production environment; the first real use validates and fails loudly.
 */

const optional = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

const sharedSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  /** Public origin of the accounts service, e.g. https://app.tavix.dev. */
  VIXI_BASE_URL: z.string().url(),
  /** Origin that agent hosts hang off, e.g. https://agents.tavix.dev (dev: https://agents.localhost:8443). */
  VIXI_AGENTS_ORIGIN: z.string().url(),
  /** 32-byte key (base64) used to encrypt secrets at rest, such as per-user model keys. */
  VIXI_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64-encoded"),
  /** Daily model allowance per plan in USD, e.g. "free=0.5,plus=5,pro=15". */
  VIXI_PLAN_DAILY_USD: optional,
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  /** Private S3-compatible bucket for diagnostics bundles (R2; MinIO in dev). Off unless all four are set. */
  R2_DIAGNOSTICS_BUCKET: optional,
});

const webSchema = sharedSchema.extend({
  BETTER_AUTH_SECRET: z.string().min(32),
  RESEND_API_KEY: optional,
  /** Who may create an account: "a@x.com,@team.com". Empty: anyone (src/lib/signup.ts). */
  VIXI_ALLOWED_EMAILS: optional,
  EMAIL_FROM: z.string().default("Vixi AI <hello@tavix.dev>"),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  APPLE_CLIENT_ID: optional,
  APPLE_CLIENT_SECRET: optional,
  APPLE_APP_BUNDLE_IDENTIFIER: optional,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  /** Identity provider origins on private addresses that SSO may call, comma-separated. */
  VIXI_SSO_TRUSTED_ORIGINS: optional,
  /** "host:port" of the DNS server for SSO domain-verification TXT lookups (default: system). */
  VIXI_DNS_RESOLVER: optional,
  /** Sablier's HTTP API, used to wake a sleeping agent. */
  SABLIER_URL: z.string().url().default("http://sablier:10000"),
  /** How long a wake request keeps an agent awake without traffic. */
  VIXI_AGENT_SESSION_DURATION: z.string().default("30m"),
  /** Require email verification before sign-in (always on in production). */
  VIXI_REQUIRE_EMAIL_VERIFICATION: z.enum(["true", "false", ""]).optional(),
  /** LiteLLM admin access, for the per-user model key (model access and account deletion). */
  LITELLM_URL: z.string().url().default("http://litellm:4000"),
  LITELLM_MASTER_KEY: z.string().min(8),
  /** Public OpenAI-compatible model endpoint for desktop agents, e.g. https://models.tavix.dev/v1. */
  VIXI_MODELS_PUBLIC_URL: optional.pipe(z.string().url().optional()),
  /** Universal Links: Apple developer team id (apple-app-site-association). */
  APPLE_TEAM_ID: optional,
  /** App Links: release signing certificate SHA-256, "AA:BB:…", comma-separated (assetlinks.json). */
  ANDROID_CERT_SHA256: optional,
  /** APNs token auth (.p8 key; `\n` escapes allowed). Off unless all three are set. */
  APNS_KEY_ID: optional,
  APNS_TEAM_ID: optional,
  APNS_PRIVATE_KEY: optional,
  APNS_BUNDLE_ID: z.string().default("dev.tavix.vixi"),
  APNS_ENVIRONMENT: z.enum(["production", "sandbox"]).default("production"),
  /** FCM HTTP v1: the Firebase service account JSON. Off unless set. */
  FCM_SERVICE_ACCOUNT_JSON: optional,
  /** Admin console (/admin): exact emails, comma-separated. Empty: nobody. */
  VIXI_ADMIN_EMAILS: optional,
  /** The provisioner's internal ops API (src/provisioner/ops-api.ts). */
  VIXI_OPS_URL: z.string().url().default("http://provisioner:8090"),
  /** Telegram "Create with QR": the manager bot (Bot Management Mode on in @BotFather). Off unless set. */
  TELEGRAM_MANAGER_BOT_TOKEN: optional,
  /** Bot API base (dev: the mock in compose.dev.yaml). */
  TELEGRAM_API_URL: z.string().url().default("https://api.telegram.org"),
  /** In-app purchases (CONTRACT.md "In-app purchases"). Each store is off until its products exist. */
  VIXI_IAP_APPLE: z.enum(["true", "false", ""]).optional(),
  APPLE_BUNDLE_ID: z.string().default("dev.tavix.vixi"),
  VIXI_IAP_GOOGLE: z.enum(["true", "false", ""]).optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().default("dev.tavix.vixi"),
  /** Play Developer API service account JSON (View financial data + Manage orders and subscriptions). */
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: optional,
  /** The audience the Pub/Sub push subscription puts in its OIDC token. */
  GOOGLE_PLAY_RTDN_AUDIENCE: optional,
  /** "0": Android builds without the approvals messaging service get plain notifications. */
  FCM_ACTIONABLE: z.enum(["0", "1"]).default("1"),
}).superRefine((env, ctx) => {
  if (env.VIXI_IAP_GOOGLE !== "true") return;
  for (const key of ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "GOOGLE_PLAY_RTDN_AUDIENCE"] as const) {
    if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: "required when VIXI_IAP_GOOGLE=true" });
  }
  if (env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    try {
      const sa = JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) as { client_email?: unknown; private_key?: unknown };
      if (typeof sa.client_email !== "string" || typeof sa.private_key !== "string") throw new Error("fields");
    } catch {
      ctx.addIssue({ code: "custom", path: ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"], message: "must be a service account key (JSON with client_email and private_key)" });
    }
  }
});

const provisionerSchema = sharedSchema.extend({
  LITELLM_URL: z.string().url().default("http://litellm:4000"),
  LITELLM_MASTER_KEY: z.string().min(8),
  /** Base URL agents use for LiteLLM (internal network). */
  VIXI_AGENT_LITELLM_URL: z.string().url().default("http://litellm:4000"),
  /** The URL agents use to call the Vixi API and the OIDC issuer (must equal the browser-facing one). */
  VIXI_AGENT_IMAGE: z.string().default("vixi/agent:dev"),
  VIXI_AGENT_NETWORK: z.string().default("vixi_agents"),
  /** OCI runtime for agent containers, e.g. "runsc" for gVisor. Empty = Docker default. */
  VIXI_AGENT_RUNTIME: optional,
  VIXI_AGENT_MEMORY_MB: z.coerce.number().int().positive().default(2048),
  VIXI_AGENT_CPUS: z.coerce.number().positive().default(1),
  VIXI_AGENT_PIDS_LIMIT: z.coerce.number().int().positive().default(512),
  VIXI_AGENT_PORT: z.coerce.number().int().positive().default(9120),
  /** Port of the internal ops API the admin console calls (internal networks only). */
  VIXI_OPS_PORT: z.coerce.number().int().positive().default(8090),
  /** Traefik settings for agent routers. */
  VIXI_TRAEFIK_ENTRYPOINT: z.string().default("websecure"),
  VIXI_TRAEFIK_CERTRESOLVER: optional,
  /** "false": one certificate per agent host (HTTP challenge) instead of the agents' wildcard. */
  VIXI_TRAEFIK_CERT_WILDCARD: z
    .enum(["true", "false", ""])
    .default("true")
    .transform((v) => v !== "false"),
  /** Traefik network the agents share with the edge (for the router's service URL). */
  VIXI_SABLIER_URL_FOR_TRAEFIK: z.string().url().default("http://sablier:10000"),
  VIXI_AGENT_SESSION_DURATION: z.string().default("30m"),
  /** The edge's address on the agents network; agents trust X-Forwarded-* only from it. */
  VIXI_AGENT_TRUSTED_PROXY_CIDR: z.string().default("172.30.0.2/32"),
  /** Optional CA bundle path on the Docker host, mounted into agents (dev TLS). */
  VIXI_AGENT_CA_BUNDLE_HOST_PATH: optional,
  /** Extra hosts for agents, "name:ip,name:ip" (dev: issuer host to the edge). */
  VIXI_AGENT_EXTRA_HOSTS: optional,
  /** Default model alias per plan, e.g. "free=claude-haiku-5-5,plus=claude-sonnet-5-5,pro=claude-sonnet-5-5". */
  VIXI_PLAN_MODELS: optional,
  /** Restic backups of agent volumes. */
  RESTIC_REPOSITORY: optional,
  RESTIC_PASSWORD: optional,
  AWS_ACCESS_KEY_ID: optional,
  AWS_SECRET_ACCESS_KEY: optional,
  RESTIC_IMAGE: z.string().default("restic/restic:0.18.1"),
  VIXI_BACKUP_CRON: z.string().default("17 3 * * *"),
  VIXI_BACKUP_KEEP_DAILY: z.coerce.number().int().positive().default(7),
  VIXI_BACKUP_KEEP_WEEKLY: z.coerce.number().int().positive().default(4),
  VIXI_RECONCILE_CRON: z.string().default("*/5 * * * *"),
});

export type WebEnv = z.infer<typeof webSchema>;
export type ProvisionerEnv = z.infer<typeof provisionerSchema>;

let webCache: WebEnv | undefined;
let provCache: ProvisionerEnv | undefined;

function parse<T extends z.ZodTypeAny>(schema: T, label: string): z.infer<T> {
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid ${label} environment:\n${issues}`);
  }
  return result.data;
}

export function webEnv(): WebEnv {
  webCache ??= parse(webSchema, "accounts");
  return webCache;
}

export function provisionerEnv(): ProvisionerEnv {
  provCache ??= parse(provisionerSchema, "provisioner");
  return provCache;
}

/** Test hook: forget parsed env so a test can change process.env. */
export function resetEnvCache(): void {
  webCache = undefined;
  provCache = undefined;
}
