// Environment parsing. Every variable is documented in services/control/README.md and .env.example.
import { createPrivateKey } from "node:crypto";
import { z } from "zod";

const bool = z.preprocess((v) => v === "1" || v === "true" || v === true, z.boolean());
const list = z.preprocess((v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : v ?? []), z.array(z.string()));
const opt = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

/** QA (`qa-…`, `knows-…`, @example.*) and eval/probe throwaways on the reserved `.test` TLD (e.g. `conc1@hermes.test`). */
export const TEST_ACCOUNT_EMAIL_RE_DEFAULT = "^qa-|^knows-|@example\\.(com|org|net)$|\\.test$";

export const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),
  VERSION: z.string().default("0.1.0"),
  /** Short git sha of the build (scripts/ship passes it as a build arg); reported by GET /version. */
  GIT_SHA: z.preprocess((v) => (v === "" ? undefined : v), z.string().max(40).optional()),

  /**
   * Self-hosted mode (docs: deploy/): no plans, billing or store purchases, every account has everything. Turns on the
   * first-run setup and owner API (routes/self-hosted.ts). Off = the hosted service.
   */
  SELF_HOSTED: bool.default(false),
  /** Follows SELF_HOSTED; only there so a compose file can say it. A value that contradicts SELF_HOSTED is refused. */
  EDITION: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["cloud", "self-hosted"]).optional()),
  /** Self-hosted: the one-time secret POST /v1/setup/init needs. Unset = setup is refused (a fresh public server must not belong to its first visitor). */
  SETUP_TOKEN: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  /** Single-origin address (`https://vixi.example.com`), or just its host name. Defaults for the URLs, CORS and mail below (deriveEnv). */
  PUBLIC_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url({ protocol: /^https?$/ }).optional()),
  VIXI_DOMAIN: opt,

  DATABASE_URL: z.string().min(1),
  /** Postgres connection pool tuning (BE-10). */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(25),
  DB_IDLE_TIMEOUT_S: z.coerce.number().int().min(0).max(3600).default(30),
  DB_MAX_LIFETIME_S: z.coerce.number().int().min(60).max(86_400).default(1800),
  DB_CONNECT_TIMEOUT_S: z.coerce.number().int().min(1).max(120).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(15_000),
  REDIS_URL: z.string().min(1),
  MIGRATIONS_DIR: opt,

  /** Control-only HMAC key (sign-in codes, blob URL key derivation) and the legacy HS256 access-token key. */
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 chars"),
  /**
   * Ed25519 private key (base64 PKCS8 DER, or PEM) that signs access tokens (EdDSA, `kid` = key thumbprint). The edge gets
   * only the public half (JWT_PUBLIC_KEYS), so it can verify but never mint tokens. Unset = legacy HS256 with JWT_SECRET.
   */
  JWT_PRIVATE_KEY: opt,
  /**
   * Accept HS256 access tokens signed with JWT_SECRET. Off: the edge only takes EdDSA. Without JWT_PRIVATE_KEY control
   * signs HS256, so one of the two must be set (checked below) or it would refuse its own tokens.
   */
  JWT_ACCEPT_HS256: bool.default(false),
  EDGE_SHARED_SECRET: z.string().min(16),
  /** Optional: enables POST /internal/worker/alerts (`Worker <secret>`) for worker-side jobs (egress accounting). */
  WORKER_ALERT_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  VAULT_MASTER_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "VAULT_MASTER_KEY must be 32 bytes base64"),

  HERMES_API_URL: z.string().default("http://localhost:8080"),
  // On-device runner checkpoints (routes/runner.ts): "2" = layered chunks. Turn on once every desktop that can run
  // Vixi has a node that reads them (older nodes are refused a claim on a format-2 instance).
  RUNNER_CKPT_FORMAT: z.enum(["1", "2"]).default("1"),
  // Fair cloud helper leases (services/cloud-helpers.ts, docs/handoffs/multi-device.md §3): swarm members a cloud primary may
  // run at once in this environment, and per user by plan (`free=3,plus=4,pro=8,org=10`; org = a paid org seat).
  CLOUD_HELPERS_MAX: z.coerce.number().int().positive().default(24),
  CLOUD_HELPERS_PER_USER: z.string().default("free=3,plus=4,pro=8,org=10"),
  /** What instance containers use instead of the public URLs, when those don't resolve inside a container (self-hosting on
   *  localhost or behind one proxy). A user's own computer running the agent always gets the public ones. */
  INSTANCE_API_URL: opt, INSTANCE_EDGE_URL: opt, INSTANCE_MODEL_PROXY_URL: opt,
  /** INSTANCE_DRIVER=container: the Docker network instances join (their netns holder). Put only what they call on it. */
  INSTANCE_NETWORK: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/).refine((v) => v !== "host" && v !== "none", "must be a bridge network").default("bridge")),
  HERMES_EDGE_URL: z.string().default("http://localhost:8081"),
  HERMES_WEB_URL: z.string().default("http://localhost:3000"),

  CORS_ORIGINS: list,
  CORS_ORIGIN_SUFFIXES: list,
  ADMIN_EMAILS: list,
  /** AI access gate (services/plan.ts aiGate): when set, only these addresses (plus @example.com accounts with a live QA comp)
   *  get model access; every other key is blocked at the proxy. Read from process.env by plan.ts; listed here for validation. */
  AI_ALLOWED_EMAILS: list,
  /** Refuse new accounts that do not send `ageConfirmed: true` (turn on once every client has the checkbox). */
  REQUIRE_AGE_CONFIRMED: bool.default(false),
  /** Test hook, refused with NODE_ENV=production. Outside development and test it also needs MAGIC_DEV_ECHO_KEY. */
  MAGIC_DEV_ECHO: bool.default(false),
  MAGIC_DEV_ECHO_KEY: z.string().min(16).optional(),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().default(20),
  RATE_LIMIT_WINDOW: z.string().default("1 minute"),
  /**
   * A request body must arrive within this long plus its size at 32 KB/s (Content-Length, else the route's bodyLimit), or
   * the socket is closed: a client trickling a body a byte at a time can't hold a connection for minutes (QA slowloris,
   * 330 s+), while a big upload on a slow link still gets through. About 68 s for an ordinary 256 KB JSON route.
   */
  BODY_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  /**
   * Public API (/v1/*) requests in flight at once, in total and per bearer token; more answer 429 at once. A burst then
   * can't queue hundreds of requests on the DB pool in front of the edge's /internal/edge/* calls (seen/wake timed out
   * at 5 s under a 1,000-request burst). Internal routes are never limited. 0 = off.
   */
  PUBLIC_MAX_INFLIGHT: z.coerce.number().int().nonnegative().default(128),
  PUBLIC_MAX_INFLIGHT_PER_TOKEN: z.coerce.number().int().nonnegative().default(32),
  /** Per-account password throttle: this many failed sign-ins for one address within LOGIN_FAIL_WINDOW_SEC refuse further password attempts (QA-121). Generous, so a shared NAT or a forgetful user is never locked out for long; the emailed code stays available. */
  LOGIN_FAIL_MAX: z.coerce.number().int().positive().default(10),
  LOGIN_FAIL_WINDOW_SEC: z.coerce.number().int().positive().default(900),
  /** Tests only: lets an enterprise OIDC issuer / SAML metadata URL be plain http on loopback. */
  SSO_ALLOW_INSECURE_ISSUER: bool.default(false),

  // Orchestrator
  /** docker = one swarm service per user (default); container = plain containers (drivers/container.ts), needed for HIBERNATE_ENABLED. */
  INSTANCE_DRIVER: z.enum(["docker", "container", "fake"]).default("docker"),
  /** Hibernate tier (docs/runbooks/hibernate.md), INSTANCE_DRIVER=container only: idle sleeps snapshot the gVisor sandbox and the
   *  next wake restores it (~1-2 s) instead of a cold boot. Needs dockerd `experimental`. Off = sleeps stop as before. */
  HIBERNATE_ENABLED: bool.default(false),
  /** Snapshot disk this environment may use on the box (estimated: container memory at checkpoint time, ~250-350 MiB each); LRU. */
  HIBERNATE_DISK_BUDGET_BYTES: z.coerce.number().int().nonnegative().default(20 * 1024 ** 3),
  /** A snapshot older than this is not restored (a cold boot then) and is pruned. */
  HIBERNATE_MAX_AGE_MS: z.coerce.number().int().positive().default(3 * 86_400_000),
  /** Any change invalidates every snapshot (bump after a runsc upgrade or anything that makes old sandboxes suspect). */
  HIBERNATE_SNAPSHOT_EPOCH: z.string().default("1"),
  /** A restored instance that has not reconnected its tunnel within this is booted cold (same token). */
  HIBERNATE_RESTORE_DEADLINE_MS: z.coerce.number().int().positive().default(20_000),
  DOCKER_SOCKET: z.string().default("/var/run/docker.sock"),
  HERMES_BROWSER_VOLUME: z.string().default("hermes-browser-c156-ab0.39.1"),
  /** Coding toolchain volume (scripts/devtools-volume.sh prints the name); mounted read-only at /opt/devtools. Empty = none. */
  HERMES_DEVTOOLS_VOLUME: z.string().default("hermes-devtools-z0.17.1-0e44799e"),
  /** Per-worker files service (docx/pdf/office render) the slim image calls instead of bundling LibreOffice. */
  HERMES_FILES_URL: z.string().default("http://172.17.0.1:8700"),
  HERMES_USER_IMAGE: z.string().default("ghcr.io/aradhajari/vixi-user:latest"),
  WORKER_CONSTRAINT: z.string().default("node.labels.role==worker"),
  REGISTRY_AUTH_B64: opt,
  /** Local dev only (scripts/dev): extra /etc/hosts entries for instances, `ip host[ alias...]` separated by commas. */
  INSTANCE_EXTRA_HOSTS: list,
  INSTANCE_MEMORY_BYTES: z.coerce.number().int().default(1536 * 1024 * 1024),
  /** Memory the swarm scheduler reserves per instance (a hard placement guarantee; the limit above is the ceiling). */
  INSTANCE_MEMORY_RESERVE_BYTES: z.coerce.number().int().default(1024 * 1024 * 1024),
  /** RAM on the worker(s) kept free for the OS, docker, the tunnel agents and egress accounting; never handed to instances. */
  WORKER_MEMORY_HEADROOM_BYTES: z.coerce.number().int().default(2 * 1024 * 1024 * 1024),
  INSTANCE_NANO_CPUS: z.coerce.number().int().default(2_000_000_000),
  /** Local dev only (scripts/dev sets 0): RLIMIT_NPROC for the hermes uid in instances, handed to them as HERMES_NPROC_LIMIT
   *  (s6 gateway/run, hermes-cloud-agent/run); 0 = leave it as inherited. Unset (prod, staging) = the image's 1024, which gVisor
   *  enforces per sandbox (docs/perf/user-limits.md #2). Under runc the kernel counts the uid's processes in every container on
   *  the host against it, so ~20 local instances together hit 1024; the container's pids limit (4096) bounds each one there. */
  INSTANCE_NPROC_LIMIT: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().nonnegative().optional()),
  INSTANCE_HOURLY_COST: z.coerce.number().default(0.01),

  // Model proxy (LiteLLM)
  HERMES_MODEL_PROXY_URL: opt,
  MODEL_PROXY_URL: opt,
  /** Optional sink for POST /v1/feedback: a Slack-compatible incoming webhook (JSON {text}); the screenshot is never sent. Reports are always logged (ids only) and stored in the `feedback` table. */
  FEEDBACK_WEBHOOK_URL: opt,
  /** Self-hosted: model provider keys (services/llm-providers.ts); ignored otherwise. `<PROVIDER>_MODEL` picks another chat
   *  model. OLLAMA_BASE_URL (Ollama's own API) also needs OLLAMA_MODEL. */
  OPENAI_API_KEY: opt, OPENAI_MODEL: opt, ANTHROPIC_API_KEY: opt, ANTHROPIC_MODEL: opt, GEMINI_API_KEY: opt, GEMINI_MODEL: opt,
  OPENROUTER_API_KEY: opt, OPENROUTER_MODEL: opt, OLLAMA_BASE_URL: opt, OLLAMA_MODEL: opt,
  LITELLM_MASTER_KEY: opt,
  /**
   * LiteLLM's own Postgres database (perf 2026-11-15). When set, spend logs are read straight from LiteLLM_SpendLogs
   * (exact time range, only the columns we use) instead of `GET /spend/logs`, which returned whole days of full rows
   * every few minutes and grew the proxy's Prisma query engine to 1.4 GB. Unset = the HTTP endpoint (tests, local).
   */
  LITELLM_DATABASE_URL: opt,
  /** LiteLLM `allowed_routes` for each person's model key (comma separated). Default: llm_api_routes (model calls only); empty = unrestricted. */
  LITELLM_KEY_ALLOWED_ROUTES: z.string().optional(),
  /**
   * Daily AI allowance per plan, USD at list prices (docs/BILLING.md "Plan usage limits"): "free=0.5,plus=5,pro=15"
   * (any subset; the rest keep the @hermes/protocol defaults). It becomes each personal model key's LiteLLM budget.
   */
  PLAN_DAILY_LIMITS_USD: opt,
  /** Vixi AI for Work workflows: model used by POST /v1/workflows/compile (a LiteLLM alias). */
  WORKFLOW_MODEL: z.string().default("gemini-3.8-flash"),
  /** Deprecated (plans have no usage budget; usage is tracked exactly). Kept so old env files still parse. */
  USER_MONTHLY_BUDGET_USD: z.coerce.number().optional(),

  // Jobs
  /** B4 idle rule (5 h). Staging uses a shorter value so test instances don't pile up. */
  STALE_AFTER_MS: z.coerce.number().int().positive().default(5 * 60 * 60 * 1000),
  // Disk guard (services/disk-guard.ts; security audit 2026-11-11 Gateways #4): the worker's ext4 + overlay2 has no
  // per-volume quota, so awake volumes are measured every DISK_GUARD_INTERVAL_MS (0 = off). Over USER_DISK_LIMIT_BYTES the
  // instance is put to sleep (writes stop) and an alert names it; the workers' free space under WORKER_DISK_MIN_FREE_BYTES alerts.
  DISK_GUARD_INTERVAL_MS: z.coerce.number().int().nonnegative().default(10 * 60_000),
  USER_DISK_LIMIT_BYTES: z.coerce.number().int().positive().default(10 * 2 ** 30),
  WORKER_DISK_MIN_FREE_BYTES: z.coerce.number().int().positive().default(8 * 2 ** 30),
  MAX_AWAKE_INSTANCES: z.coerce.number().int().positive().default(25),
  /** Queued admissions (admitQueued) stop while this many instances are already booting (waking/provisioning): a burst
   *  of simultaneous boots slowed every cold wake (+75%). The rest go in on the next pass. Wakes people ask for are not held. */
  MAX_CONCURRENT_WAKING: z.coerce.number().int().positive().default(3),
  DRAIN_TIMEOUT_MS: z.coerce.number().int().default(90_000),
  DRAIN_POLL_MS: z.coerce.number().int().default(1000),
  /** In-app account deletion (DELETE /v1/me) leaves the container exit wait and the volume removal to the purge janitor
   *  (answers in seconds, not 18-55 s). 0 = the old inline teardown. */
  ACCOUNT_DELETE_BACKGROUND: z.preprocess((v) => v !== "0" && v !== "false", z.boolean()).default(true),
  REAPER_INTERVAL_MS: z.coerce.number().int().default(5 * 60 * 1000),
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().default(15 * 1000),
  // Waiting costs nothing (docs/handoffs/subagent-tree/substrate.md R1): an instance may sleep while its agent waits for a
  // time, and the scheduler wakes it shortly before. Sized to today's cold wake (prod p50 9.2 s, p95 10.8 s request to
  // first 200; ~13.5 s ready with 6+ boots at once), the 15 s scheduler tick and a 17-27 s (max 75 s) drain.
  /** No idle sleep while a cron fire or timed wake_me is due within this. Keep it well above the largest wake lead
   *  (CRON_WAKE_LEAD_MS + CRON_WAKE_SPREAD_MS) plus a drain, or an instance is woken right after it slept. */
  CRON_GUARD_MS: z.coerce.number().int().nonnegative().default(10 * 60_000),
  /** A sleeping instance wakes this long before its next cron fire, plus a stable per-user share of the spread (so the
   *  09:00 crons of everyone don't wake on one tick). */
  CRON_WAKE_LEAD_MS: z.coerce.number().int().nonnegative().default(60_000),
  CRON_WAKE_SPREAD_MS: z.coerce.number().int().nonnegative().default(4 * 60_000),
  /** ...and this long (plus a share of WAKE_ME_SPREAD_MS) before a timed wake_me (snapshot nextWakeKind "wake_me"), a
   *  precise time the agent chose: one scheduler tick + a p95 cold wake + margin, so it is up 15-45 s before the time. */
  WAKE_ME_LEAD_MS: z.coerce.number().int().nonnegative().default(45_000),
  WAKE_ME_SPREAD_MS: z.coerce.number().int().nonnegative().default(15_000),
  /** A wake by a cron fire, a timed wake_me or an automation (nobody asked) holds the instance this long; after that only
   *  real activity, runs or a due fire keep it up. */
  BACKGROUND_WAKE_GRACE_MS: z.coerce.number().int().nonnegative().default(10 * 60_000),
  JOBS_ENABLED: z.preprocess((v) => v !== "0" && v !== "false", z.boolean()).default(true),

  // Capacity (docs/runbooks/capacity.md): production and staging share the worker(s). Each environment's control admits
  // against the whole cluster's reserved memory, minus what it must leave for the other environment.
  /** Most memory this environment's own instances may reserve on the shared worker(s); unset = no own cap (prod). */
  CAPACITY_ENV_MAX_BYTES: z.coerce.number().int().positive().optional(),
  /** Worker memory this environment always leaves free for the others (staging sets prod's guaranteed reserve). Paid priority never dips into it. */
  CAPACITY_YIELD_BYTES: z.coerce.number().int().nonnegative().default(0),
  /** Live memory floor (docs/perf/user-limits.md): no wake while the box's MemAvailable (LIVE_MEMINFO_PATH) is below this plus one
   *  instance's reserve. Reservations alone overcommit: instances may grow to INSTANCE_MEMORY_BYTES each. 0 = off. Only
   *  meaningful where control runs on the instance box itself (the one-server layout), whose /proc/meminfo it reads. */
  ADMIT_MIN_AVAILABLE_BYTES: z.coerce.number().int().nonnegative().default(0),
  LIVE_MEMINFO_PATH: z.string().default("/proc/meminfo"),
  /** An instance idle (no user activity, nothing running, no pin/keep-awake/cron) this long may be put to sleep to admit someone waiting. */
  CAPACITY_EVICT_IDLE_MS: z.coerce.number().int().positive().default(20 * 60_000),
  /** A queued wake nobody has asked about for this long is dropped (they left; the next open re-queues them). */
  CAPACITY_QUEUE_FORGET_MS: z.coerce.number().int().positive().default(10 * 60_000),
  /** A free-plan person in line this long ranks with the paid ones (first come first served among them): paid-first never starves anyone. */
  CAPACITY_QUEUE_AGING_MS: z.coerce.number().int().positive().default(10 * 60_000),
  /** People who can be told when it's ready (a push token: "Notify me", or the phone app) may close the app: their place
   *  is kept this long without any wake, so the "Your Vixi is ready" notice reaches them. */
  CAPACITY_QUEUE_NOTIFY_FORGET_MS: z.coerce.number().int().positive().default(6 * 3_600_000),
  /** Test accounts (QA, evals): matched on the email; they sleep after TEST_ACCOUNT_STALE_AFTER_MS and are evicted first. */
  TEST_ACCOUNT_EMAIL_RE: z.string().default(TEST_ACCOUNT_EMAIL_RE_DEFAULT),
  TEST_ACCOUNT_STALE_AFTER_MS: z.coerce.number().int().positive().default(10 * 60_000),
  /**
   * Test accounts (TEST_ACCOUNT_EMAIL_RE, people only) are deleted like DELETE /v1/me (service, volume, backups, model key,
   * rows) once they are this old and their instance has been idle as long (services/dormant.ts). 0 = never.
   */
  TEST_ACCOUNT_PURGE_AFTER_MS: z.coerce.number().int().nonnegative().default(3 * 86_400_000),
  /**
   * An instance asleep this long loses its (0-replica) swarm service; the volume stays and the next wake re-creates the
   * service. Every service costs the swarm manager on every listing (perf 2026-11-15: 1,460 sleeping services). 0 = never.
   */
  DORMANT_SERVICE_AFTER_MS: z.coerce.number().int().nonnegative().default(2 * 86_400_000),
  /** At most one `capacity` alert per environment per this window (refused wakes retry every few seconds). */
  CAPACITY_ALERT_EVERY_MS: z.coerce.number().int().positive().default(10 * 60_000),

  // Codex device-code (OpenAI)
  CODEX_ISSUER: z.string().default("https://auth.openai.com"),
  CODEX_CLIENT_ID: z.string().default("app_EMoamEEZ73f0CkXaXp7hrann"),

  /** 1 = `connection:site_logins` read without `?origin=` hands the instance every saved login. Off: a saved login is only
   *  read for the site it names. The current user image syncs saved logins with the bulk read (hermes_cloud
   *  connections_apply.py), so with this off saved site logins do not reach the cloud browser. */
  VAULT_BULK_SITE_LOGINS: bool.default(false),
  // OAuth providers (Part G: G-5 Google, G-9 others)
  /** OAuth connect callback asks "link to the Vixi account ab***@x.com?" and waits for Continue before anything is exchanged
   *  or stored, unless the browser carries the flow's binding cookie from POST /v1/connections/:id/start (the web app). One
   *  more click per connect in the installed apps (system browser). On by default (security audit 2026-11-11). */
  OAUTH_CONNECT_CONFIRM: bool.default(true),
  GOOGLE_CLIENT_ID: opt, GOOGLE_CLIENT_SECRET: opt,
  /** Revoke grants that other connections might share (Google, Slack). Off where the OAuth apps are shared with another environment that owns them (staging). */
  OAUTH_REVOKE_SHARED_GRANTS: z.preprocess((v) => v !== "0" && v !== "false", z.boolean()).default(true),
  APPLE_CLIENT_ID: opt, APPLE_TEAM_ID: opt, APPLE_KEY_ID: opt, APPLE_PRIVATE_KEY: opt,
  MICROSOFT_CLIENT_ID: opt, MICROSOFT_CLIENT_SECRET: opt,
  SLACK_CLIENT_ID: opt, SLACK_CLIENT_SECRET: opt,
  SPOTIFY_CLIENT_ID: opt, SPOTIFY_CLIENT_SECRET: opt,
  GITHUB_CLIENT_ID: opt, GITHUB_CLIENT_SECRET: opt,
  /** LMS adapters talk to the mock-api fakes (packages/mock-api/src/lms.ts) instead of Classroom/Canvas, e.g. http://127.0.0.1:4010/lms. */
  LMS_MOCK_URL: opt,
  // Shopify Store Ops (docs/SHOPIFY.md): the public app that installs on stores. Without it only the custom-app-token path works.
  SHOPIFY_CLIENT_ID: opt, SHOPIFY_CLIENT_SECRET: opt,
  SHOPIFY_SCOPES_TIER: z.enum(["core", "full"]).default("core"),
  NOTION_CLIENT_ID: opt, NOTION_CLIENT_SECRET: opt,
  DISCORD_CLIENT_ID: opt, DISCORD_CLIENT_SECRET: opt,
  DROPBOX_CLIENT_ID: opt, DROPBOX_CLIENT_SECRET: opt,
  LINEAR_CLIENT_ID: opt, LINEAR_CLIENT_SECRET: opt,
  TODOIST_CLIENT_ID: opt, TODOIST_CLIENT_SECRET: opt,
  ZOOM_CLIENT_ID: opt, ZOOM_CLIENT_SECRET: opt,
  ATLASSIAN_CLIENT_ID: opt, ATLASSIAN_CLIENT_SECRET: opt,
  GITLAB_CLIENT_ID: opt, GITLAB_CLIENT_SECRET: opt,
  FIGMA_CLIENT_ID: opt, FIGMA_CLIENT_SECRET: opt,
  STRAVA_CLIENT_ID: opt, STRAVA_CLIENT_SECRET: opt,
  REDDIT_CLIENT_ID: opt, REDDIT_CLIENT_SECRET: opt,
  BOX_CLIENT_ID: opt, BOX_CLIENT_SECRET: opt,
  ASANA_CLIENT_ID: opt, ASANA_CLIENT_SECRET: opt,
  X_CLIENT_ID: opt, X_CLIENT_SECRET: opt,
  AIRTABLE_CLIENT_ID: opt, AIRTABLE_CLIENT_SECRET: opt,
  CALENDLY_CLIENT_ID: opt, CALENDLY_CLIENT_SECRET: opt,
  HUBSPOT_CLIENT_ID: opt, HUBSPOT_CLIENT_SECRET: opt,
  OURA_CLIENT_ID: opt, OURA_CLIENT_SECRET: opt,
  MIRO_CLIENT_ID: opt, MIRO_CLIENT_SECRET: opt,
  CANVA_CLIENT_ID: opt, CANVA_CLIENT_SECRET: opt,
  SALESFORCE_CLIENT_ID: opt, SALESFORCE_CLIENT_SECRET: opt,
  QUICKBOOKS_CLIENT_ID: opt, QUICKBOOKS_CLIENT_SECRET: opt,
  XERO_CLIENT_ID: opt, XERO_CLIENT_SECRET: opt,
  PIPEDRIVE_CLIENT_ID: opt, PIPEDRIVE_CLIENT_SECRET: opt,
  MAILCHIMP_CLIENT_ID: opt, MAILCHIMP_CLIENT_SECRET: opt,
  INTERCOM_CLIENT_ID: opt, INTERCOM_CLIENT_SECRET: opt,
  MONDAY_CLIENT_ID: opt, MONDAY_CLIENT_SECRET: opt,
  CLICKUP_CLIENT_ID: opt, CLICKUP_CLIENT_SECRET: opt,
  DOCUSIGN_CLIENT_ID: opt, DOCUSIGN_CLIENT_SECRET: opt,
  TYPEFORM_CLIENT_ID: opt, TYPEFORM_CLIENT_SECRET: opt,

  // Payments (docs/PAYMENTS.md). Default: Stripe when a secret key is set, else off. Live keys are refused unless
  // STRIPE_LIVE_ENABLED=1 (only after Alex approves going live, docs/runbooks/payments-go-live.md).
  PAYMENTS_PROCESSOR: z.enum(["stripe", "fake", "none"]).optional(),
  STRIPE_SECRET_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/).optional()),
  STRIPE_PUBLISHABLE_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^pk_(test|live)_[A-Za-z0-9]+$/).optional()),
  STRIPE_WEBHOOK_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^whsec_[A-Za-z0-9_]+$/).optional()),
  STRIPE_LIVE_ENABLED: bool.default(false),
  // In-app purchases (docs/runbooks/in-app-purchases.md): App Store + Google Play, verified by control itself.
  /** iOS app bundle id: App Store transactions for any other bundle are rejected. */
  APPLE_BUNDLE_ID: z.string().default("dev.tavix.app"),
  /** 1 = accept App Store Sandbox transactions (staging; TestFlight; App Review buys in Sandbox). */
  APPLE_ALLOW_SANDBOX: bool.default(false),
  /** Android application id (Play package name). */
  GOOGLE_PLAY_PACKAGE: z.string().default("dev.tavix.app"),
  /** The Play Developer API service account key (JSON, with client_email + private_key). Unset = Google verify 501. */
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: opt,
  /** 1 = accept Play test purchases (license testers; staging). */
  GOOGLE_PLAY_ALLOW_TEST_PURCHASES: bool.default(false),
  /** Pub/Sub push (RTDN): the OIDC token's `aud` and `email` must match these; unset = the webhook refuses everything. */
  GOOGLE_PUBSUB_AUDIENCE: opt,
  GOOGLE_PUBSUB_SERVICE_ACCOUNT: opt,
  /** Store product ids (same id on both stores); override only if a store forced a different id. */
  IAP_PRODUCT_PLUS_MONTHLY: z.string().default("tavix_plus_monthly"),
  IAP_PRODUCT_PLUS_YEARLY: z.string().default("tavix_plus_yearly"),
  IAP_PRODUCT_PRO_MONTHLY: z.string().default("tavix_pro_monthly"),
  IAP_PRODUCT_PRO_YEARLY: z.string().default("tavix_pro_yearly"),
  /** Statement descriptor suffix (≤ 22 chars incl. prefix). */
  STRIPE_STATEMENT_SUFFIX: z.string().max(10).default("VIXI"),
  /** WebAuthn relying party: defaults to HERMES_WEB_URL's host; origins default to HERMES_WEB_URL (+ app. host). */
  WEBAUTHN_RP_ID: opt,
  WEBAUTHN_ORIGINS: list,
  /** Bank of Canada daily FX (CAD-based) for spend caps across currencies. */
  FX_URL: z.string().default("https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?recent=5"),
  /** Authorized-but-uncaptured payments are cancelled after this. */
  PAYMENT_CAPTURE_WINDOW_MS: z.coerce.number().int().positive().default(30 * 60_000),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  /** Plans (docs/BILLING.md): subscription re-sync, trial reminders, model-key plan sync. */
  BILLING_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(5 * 60_000),
  /** Priority wake: paid plans may wake this many instances above MAX_AWAKE_INSTANCES. */
  PRIORITY_WAKE_RESERVE: z.coerce.number().int().nonnegative().default(5),
  /** Passkey / payment-key enrolment needs a sign-in this recent (or a passkey assertion). */
  RECENT_AUTH_MS: z.coerce.number().int().positive().default(10 * 60_000),
  /** Overrides the per-route payment rate limits (tests). */
  PAYMENTS_RATE_LIMIT_MAX: z.coerce.number().int().positive().optional(),
  MAX_OPEN_PAYMENT_REQUESTS: z.coerce.number().int().positive().default(5),

  // Shared blob store (services/blobs.ts, docs/runbooks/blobs.md): fs (BLOB_DIR) for dev, S3/R2 in production
  // (BLOB_DRIVER=s3, or BLOB_S3_ENDPOINT set without BLOB_DRIVER).
  BLOB_DRIVER: z.enum(["fs", "s3"]).optional(),
  BLOB_DIR: z.string().default("./.data/blobs"),
  BLOB_S3_ENDPOINT: opt, BLOB_S3_BUCKET: opt, BLOB_S3_ACCESS_KEY: opt, BLOB_S3_SECRET: opt,
  BLOB_S3_REGION: z.string().default("auto"),
  /** Signed blob URLs (`?exp&sig`, HMAC) live this long. */
  BLOB_SIGNED_TTL_SEC: z.coerce.number().int().positive().default(900),
  /** HMAC key for signed blob URLs; defaults to a key derived from JWT_SECRET. */
  BLOB_SIGNING_SECRET: opt,
  /** Largest raw upload on POST /v1/blobs and /internal/blobs. */
  BLOB_MAX_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),

  /** Web app origin for capture links (`<APP_ORIGIN>/c/<token>`) and print views; defaults to HERMES_WEB_URL. */
  APP_ORIGIN: opt,
  /**
   * Vixi AI for Education classes (contract §2.9 scope): creating classes, join codes, invites and self-serve school orgs.
   * Off by default (v1 is personal; schools are sales-provisioned). Existing class/school data keeps working.
   */
  EDU_CLASSES_ENABLED: bool.default(false),
  /**
   * Staging QA only, never set in prod: accounts whose email matches this regex (case-insensitive) may create a school
   * org themselves, so the school flow (M8: school → class → join) is testable without a platform admin. An invalid
   * pattern fails env parsing (control does not start).
   */
  EDU_SCHOOL_SELF_SERVE_EMAILS: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()).transform((v, c) => {
    if (!v) return undefined;
    try { return new RegExp(v, "i"); } catch { c.addIssue({ code: z.ZodIssueCode.custom, message: "EDU_SCHOOL_SELF_SERVE_EMAILS is not a valid regex" }); return z.NEVER; }
  }),
  /** Grading worker in this process (Redis queue EDU_GRADING_QUEUE). */
  EDU_GRADER: z.preprocess((v) => v !== "0" && v !== "false", z.boolean()).default(true),
  EDU_GRADING_QUEUE: z.string().default("edu:grading"),
  EDU_GRADER_MODEL: z.string().default("gemini-4-neon"),
  /**
   * AI grading runs on the teacher's own model key, so it can only use a model their plan allows: EDU_GRADER_MODEL
   * when allowed (Pro), else this one (Plus). Plans below EDU_GRADING_MIN_PLAN get 403 upgrade_required (Free only has
   * Haiku, too weak for handwritten math); hand grading, review and exports stay free.
   */
  EDU_GRADER_FALLBACK_MODEL: z.string().default("gemini-3.8-flash"),
  EDU_GRADING_MIN_PLAN: z.enum(["free", "plus", "pro"]).default("plus"),
  EDU_GRADER_CONCURRENCY: z.coerce.number().int().positive().default(8),
  EDU_GRADER_TEACHER_CONCURRENCY: z.coerce.number().int().positive().default(3),
  /** Bulk upload: name boxes read at once (one vision call each, two for a phone photo). */
  EDU_NAME_READ_CONCURRENCY: z.coerce.number().int().positive().default(2),
  EDU_JUDGE_MODEL: z.string().default("gemini-3.8-flash"),
  /** Personalised empty-chat starters (GET /v1/starters, background refresh); "" turns the model off (catalog only). */
  STARTERS_MODEL: z.string().default("gemini-3.8-flash"),
  STARTERS_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  // Automations (docs/TIME.md §5, lane B). Gmail push is optional: unset topic = email triggers poll every 5 min.
  GMAIL_PUBSUB_TOPIC: opt,
  /** Pub/Sub push auth: OIDC audience configured on the push subscription, and/or a shared `?token=` secret. */
  GMAIL_PUSH_AUDIENCE: opt, GMAIL_PUSH_SECRET: opt,
  AUTOMATION_SMART_MODEL: z.string().default("gemini-3.8-flash"),
  AUTOMATION_RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(30 * 60_000),
  /** Measured on the real proxy (L6 local eval): Haiku answers in 1.4–2.2 s, so 2 s timed out 7 of 12 answers. */
  EDU_JUDGE_TIMEOUT_MS: z.coerce.number().int().positive().default(6000),
  /** LiteLLM embedding model (1024-d) for study_chunks; unset = no embeddings (full-text search only). */
  EDU_EMBED_MODEL: opt,
  /**
   * Dev/eval only: education model calls (grader, name-box OCR, judge, embeddings) use this fixed LiteLLM key on
   * EDU_DEV_MODEL_PROXY_URL instead of the user's per-user virtual key. Both must be set; refused when
   * NODE_ENV=production. For local real-model evals (evals/api/edu.ts) without a LiteLLM master key.
   */
  EDU_DEV_MODEL_PROXY_URL: opt,
  EDU_DEV_MODEL_KEY: opt,
  // Knowledge (Vixi AI for Work E1): LiteLLM aliases for embeddings (1024-dim) and answers. Raw files use the control
  // blob store (BLOB_*; services/knowledge/blobs.ts ControlBlobAdapter).
  KNOWLEDGE_EMBED_MODEL: z.string().default("embed"),
  /** "1" when the embed alias is Cohere (sends input_type); Gemini (the default) does not take it. */
  KNOWLEDGE_EMBED_INPUT_TYPE: z.enum(["0", "1"]).default("0"),
  KNOWLEDGE_CHAT_MODEL: z.string().default("gemini-3.8-flash"),
  /** `bullmq` enqueues to Redis even on replicas with JOBS_ENABLED=0 (they don't run the worker); default inline there. */
  KNOWLEDGE_QUEUE: z.enum(["inline", "bullmq"]).optional(),
  /** Per-minute limit for search / answer / MCP calls per client (answers get half). */
  KNOWLEDGE_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  /** E1.2: register provider webhooks for new sources (needs HERMES_API_URL reachable by the provider). Polling stays on. */
  KNOWLEDGE_WEBHOOKS: bool.default(false),
  /** Root secret for per-source webhook secrets (HMAC(root, sourceId)); defaults to one derived from VAULT_MASTER_KEY. */
  KNOWLEDGE_WEBHOOK_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  /** Root secret for the per-instance files-service tokens (HERMES_FILES_TOKEN; python/hermes_files server.authenticate);
   * defaults to one derived from VAULT_MASTER_KEY. The worker's files sidecar holds this root for every environment
   * (scripts/worker-files-service.sh derives it the same way from the keychain). */
  FILES_TOKEN_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  /** Root secret for public file-link tokens (docs/FILES.md §6); defaults to one derived from VAULT_MASTER_KEY. Changing it breaks every link. */
  FILE_LINK_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  /** Jira OAuth dynamic webhooks are signed (JWT, HS256) with the Atlassian OAuth app's client secret. */
  KNOWLEDGE_JIRA_JWT_SECRET: opt,

  // Vixi AI for Work Slack app (E3.1; separate from the per-user Slack connection above). docs/runbooks/slack-work-app.md
  SLACK_WORK_CLIENT_ID: opt, SLACK_WORK_CLIENT_SECRET: opt, SLACK_WORK_SIGNING_SECRET: opt,
  /** `bullmq` enqueues Slack work to Redis even on replicas with JOBS_ENABLED=0; default inline there. */
  SLACK_WORK_QUEUE: z.enum(["inline", "bullmq"]).optional(),

  // Vixi AI for Work Microsoft Teams app (E3.7): the Azure Bot registration (multi-tenant app id + client secret; set
  // TEAMS_APP_TENANT_ID for a single-tenant bot). docs/runbooks/teams-work-app.md
  TEAMS_APP_ID: opt, TEAMS_APP_PASSWORD: opt, TEAMS_APP_TENANT_ID: opt,
  // Vixi AI for Work Google Chat app (E3.7): HTTP endpoint app whose requests are signed for the GCP project number; the
  // service account JSON (raw or base64) posts asynchronous replies. docs/runbooks/gchat-work-app.md
  GCHAT_PROJECT_NUMBER: opt, GCHAT_SERVICE_ACCOUNT_JSON: opt, GCHAT_MARKETPLACE_URL: opt,
  /** `bullmq` enqueues Teams / Google Chat work to Redis even on replicas with JOBS_ENABLED=0; default inline there. */
  CHAT_WORK_QUEUE: z.enum(["inline", "bullmq"]).optional(),
  // Meeting teammate (E3.8): Recall.ai bots. RECALL_WEBHOOK_SECRET is the Svix `whsec_…` of the webhook endpoint.
  RECALL_API_BASE_URL: z.string().default("https://us-east-1.recall.ai"),
  RECALL_API_KEY: opt, RECALL_WEBHOOK_SECRET: opt,
  MEETINGS_AUTOJOIN_INTERVAL_MS: z.coerce.number().int().positive().default(10 * 60_000),

  /** Domain of AI teammates' addresses; nobody can sign up with one. Set it once: existing teammates keep their address. */
  AGENT_EMAIL_DOMAIN: z.preprocess((v) => (v === "" ? undefined : typeof v === "string" ? v.toLowerCase() : v), z.string().default("work.vixi.invalid")),
  // Teammate mailboxes (E3.2): <agent>.<org>@<AGENT_EMAIL_DOMAIN>. Outbound via Resend when RESEND_API_KEY is set (same key
  // as the email-resend branch). Inbound webhook secret: Svix `whsec_…` (Resend), Basic auth password (Postmark), or
  // the HMAC secret of the generic adapter.
  RESEND_API_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().startsWith("re_", "RESEND_API_KEY must start with re_").optional()),
  WORK_MAIL_INBOUND_SECRET: opt,
  // Push (approvals, access requests, digests) through the Expo push API; the app registers tokens per device.
  // Real delivery needs FCM/APNs credentials uploaded to Expo for the app (BLOCKED_USER). EXPO_ACCESS_TOKEN is only
  // needed when the Expo project enforces push security.
  PUSH_PROVIDER: z.enum(["expo", "off"]).default("expo"),
  EXPO_PUSH_URL: opt,
  EXPO_ACCESS_TOKEN: opt,
  // Direct delivery to tokens the Capacitor app registers. APNs token auth: the .p8 key (PEM; literal \n allowed), its key
  // id, the team id and the bundle id (topic). FCM HTTP v1: a service-account JSON (raw or base64). Unset = skipped + logged.
  APNS_KEY_P8: opt,
  APNS_KEY_ID: opt,
  APNS_TEAM_ID: opt,
  APNS_TOPIC: opt,
  APNS_ENV: z.enum(["production", "sandbox"]).default("production"),
  FCM_SERVICE_ACCOUNT_JSON: opt,
  FCM_URL: opt,
  // Web push (browsers: chat "done" / "needs your input"): VAPID key pair as base64url (public = 65-byte uncompressed
  // P-256 point, private = 32-byte scalar). Unset = web push skipped and GET /v1/push/vapid answers 404.
  VAPID_PUBLIC_KEY: opt,
  VAPID_PRIVATE_KEY: opt,
  VAPID_SUBJECT: z.preprocess((v) => (v === "" ? undefined : v), z.string().default("mailto:admin@localhost")),

  // Telegram API app (my.telegram.org) for "Telegram account" QR login on instances; api_hash is a secret.
  TELEGRAM_API_ID: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^\d{3,12}$/).optional()),
  TELEGRAM_API_HASH: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^[0-9a-fA-F]{32}$/).optional()),
  // Manager bot (Bot Management Mode on in @BotFather) that creates each user's private Vixi bot (Managed Bots, Bot API
  // 10.0). One per environment (one webhook per bot). Unset: Telegram uses the guided own-bot flow.
  TELEGRAM_MANAGER_BOT_TOKEN: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^\d{5,16}:[A-Za-z0-9_-]{30,}$/).optional()),
  // Per-user volume backups (restic to R2): when all are set, each instance gets HERMES_BACKUP=1 and, before every run,
  // asks GET /internal/instance/backup-credentials for its repository (s3:<endpoint>/<bucket>/users/<instanceId>), a
  // RESTIC_PASSWORD derived from the secret and R2 temporary credentials limited to that prefix (services/backup-credentials.ts).
  // BACKUP_ACCESS_KEY_ID/SECRET (the parent R2 key) stay in control: purges and the parent of the temporary credentials.
  // BACKUP_R2_API_TOKEN: a Cloudflare API token allowed to mint R2 temporary credentials. Unset: instances run without
  // backups and control raises one `backups.not_configured` alert per process.
  BACKUP_S3_ENDPOINT: opt,
  BACKUP_S3_BUCKET: z.preprocess((v) => (v === "" ? undefined : v), z.string().default("hermes-cloud-backups")),
  BACKUP_ACCESS_KEY_ID: opt,
  BACKUP_SECRET_ACCESS_KEY: opt,
  BACKUP_PASSWORD_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(32).optional()),
  BACKUP_R2_API_TOKEN: opt,
  BACKUP_R2_ACCOUNT_ID: opt,
  // Transactional email sender (G-7, docs/runbooks/email.md). RESEND_API_KEY (above) switches magic codes, invites and
  // notices from LogTransport to Resend.
  EMAIL_FROM: z.preprocess((v) => (v === "" ? undefined : v), z.string().default("Vixi AI <noreply@localhost>")),
  EMAIL_REPLY_TO: z.preprocess((v) => (v === "" ? undefined : v), z.string().default("admin@localhost")),
}).refine((e) => !(e.EDU_DEV_MODEL_KEY && e.NODE_ENV === "production"), { message: "EDU_DEV_MODEL_KEY is for dev/eval runs only (NODE_ENV=production)", path: ["EDU_DEV_MODEL_KEY"] })
  .refine((e) => !(e.MAGIC_DEV_ECHO && e.NODE_ENV === "production"), { message: "must be off with NODE_ENV=production (it returns sign-in codes in the API response)", path: ["MAGIC_DEV_ECHO"] })
  .refine((e) => !(e.PAYMENTS_PROCESSOR === "fake" && e.NODE_ENV === "production"), { message: "fake is for development and tests only (NODE_ENV=production)", path: ["PAYMENTS_PROCESSOR"] })
  .refine((e) => !(e.INSTANCE_DRIVER === "fake" && e.NODE_ENV === "production"), { message: "fake is for tests only (NODE_ENV=production)", path: ["INSTANCE_DRIVER"] })
  .refine((e) => !(e.LMS_MOCK_URL && e.NODE_ENV === "production"), { message: "is for development only (NODE_ENV=production)", path: ["LMS_MOCK_URL"] })
  .refine((e) => !(e.SSO_ALLOW_INSECURE_ISSUER && e.NODE_ENV === "production"), { message: "is for tests only (NODE_ENV=production)", path: ["SSO_ALLOW_INSECURE_ISSUER"] })
  .refine((e) => !!e.JWT_PRIVATE_KEY || e.JWT_ACCEPT_HS256, { message: "required (Ed25519), or control would refuse the tokens it signs; JWT_ACCEPT_HS256=1 allows legacy HS256", path: ["JWT_PRIVATE_KEY"] })
  .refine((e) => !e.EDITION || (e.EDITION === "self-hosted") === e.SELF_HOSTED, { message: "EDITION contradicts SELF_HOSTED", path: ["EDITION"] })
  .refine((e) => !e.EDU_DEV_MODEL_KEY === !e.EDU_DEV_MODEL_PROXY_URL, { message: "set both EDU_DEV_MODEL_KEY and EDU_DEV_MODEL_PROXY_URL", path: ["EDU_DEV_MODEL_KEY"] })
  .refine((e) => {
    if (!e.JWT_PRIVATE_KEY) return true;
    try {
      const k = e.JWT_PRIVATE_KEY.includes("-----BEGIN") ? createPrivateKey(e.JWT_PRIVATE_KEY) : createPrivateKey({ key: Buffer.from(e.JWT_PRIVATE_KEY.trim(), "base64"), format: "der", type: "pkcs8" });
      return k.asymmetricKeyType === "ed25519";
    } catch { return false; }
  }, { message: "must be an Ed25519 private key (base64 PKCS8 DER or PEM)", path: ["JWT_PRIVATE_KEY"] })
  .refine((e) => { try { new RegExp(e.TEST_ACCOUNT_EMAIL_RE, "i"); return true; } catch { return false; } }, { message: "not a valid regular expression", path: ["TEST_ACCOUNT_EMAIL_RE"] });
export type Env = z.infer<typeof EnvSchema>;

/** Variables left unset that follow from the server's public address (PUBLIC_URL, or VIXI_DOMAIN over https). An explicit
 *  value wins, and an explicit empty CORS_ORIGIN_SUFFIXES stays empty. Neither address set (the hosted service) = only the two mail identities follow HERMES_WEB_URL / EMAIL_REPLY_TO. */
export function deriveEnv(src: Record<string, string | undefined>): Record<string, string | undefined> {
  const domain = src.VIXI_DOMAIN?.trim();
  const selfHosted = src.SELF_HOSTED === "1" || src.SELF_HOSTED === "true";
  const raw = src.PUBLIC_URL?.trim() || (domain ? (domain === "localhost" ? "http://localhost:8080" : `https://${domain}`) : selfHosted ? "http://localhost:8080" : "");
  const out = { ...src };
  const set = (k: string, v: string) => { if (!out[k]) out[k] = v; };
  // The QA address patterns (example.com, .test, qa-...) are real people on someone's own server: never purge them.
  if (selfHosted) {
    out.TEST_ACCOUNT_EMAIL_RE ??= "(?!)";
    out.TEST_ACCOUNT_PURGE_AFTER_MS ??= "0";
  }
  let u: URL | null = null;
  try { u = new URL(raw); } catch { /* unset, or invalid (the schema reports PUBLIC_URL) */ }
  if (!u) {
    // No single address: the mail identities still follow the web address and the support address.
    try { set("AGENT_EMAIL_DOMAIN", `work.${new URL(src.HERMES_WEB_URL ?? "").hostname}`); } catch { /* schema default */ }
    if (src.EMAIL_REPLY_TO) set("VAPID_SUBJECT", `mailto:${src.EMAIL_REPLY_TO}`);
    return out;
  }
  const base = u.origin;
  set("PUBLIC_URL", base);
  for (const k of ["HERMES_API_URL", "HERMES_EDGE_URL", "HERMES_WEB_URL"]) set(k, base);
  set("CORS_ORIGINS", base);
  // Subdomains only of a real https host name, never of an IP address or a bare name.
  const host = u.hostname;
  if (out.CORS_ORIGIN_SUFFIXES === undefined) out.CORS_ORIGIN_SUFFIXES = u.protocol === "https:" && /[a-z]$/i.test(host) && host.includes(".") ? `.${host}` : "";
  set("AGENT_EMAIL_DOMAIN", `work.${host}`);
  set("EMAIL_FROM", `Vixi AI <noreply@${host}>`);
  set("EMAIL_REPLY_TO", `admin@${host}`);
  set("VAPID_SUBJECT", `mailto:${out.EMAIL_REPLY_TO}`);
  if (selfHosted) set("PAYMENTS_PROCESSOR", "none");
  return out;
}

export function loadEnv(src: Record<string, string | undefined> = process.env): Env {
  const r = EnvSchema.safeParse(deriveEnv(src));
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  // .env.example ships placeholders that are long enough to pass the length checks: refuse to start with them.
  const placeholders = (["JWT_SECRET", "EDGE_SHARED_SECRET", "VAULT_MASTER_KEY", "DATABASE_URL", "WORKER_ALERT_SECRET", "BACKUP_PASSWORD_SECRET", "SETUP_TOKEN", "LITELLM_MASTER_KEY"] as const)
    .filter((k) => /change_?me/i.test(String(r.data[k] ?? "")) || /^(.)\1{15,}$/.test(String(r.data[k] ?? "")));
  if (placeholders.length) throw new Error(`Invalid environment: ${placeholders.join(", ")} still hold example placeholders (CHANGE_ME); set real secrets`);
  return r.data;
}

/** Model proxy URL handed to instances and to computers that run the agent (public HERMES_MODEL_PROXY_URL, else the internal MODEL_PROXY_URL). */
export function instanceModelProxyUrl(env: Env): string {
  return env.HERMES_MODEL_PROXY_URL ?? env.MODEL_PROXY_URL ?? "";
}
