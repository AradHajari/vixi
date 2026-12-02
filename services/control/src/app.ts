// Fastify app factory. Everything external (DB, Redis, driver, clock, email, fetch) is injectable for tests.
import { createHash } from "node:crypto";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { connectDb, runMigrations } from "./db";
import { type Clock, type Ctx, systemClock } from "./context";
import { ContainerDriver } from "./drivers/container";
import { DockerDriver, envIdFromDatabaseUrl } from "./drivers/docker";
import { FakeDriver } from "./drivers/fake";
import type { InstanceDriver } from "./drivers/types";
import type { Env } from "./env";
import { authHooks } from "./lib/auth";
import { HttpError } from "./lib/errors";
import { compressJson } from "./lib/compress";
import { Events } from "./lib/events";
import { accountRoutes } from "./routes/account";
import { adminRoutes } from "./routes/admin";
import { adminShopifyRoutes } from "./routes/admin-shopify"; // S1: operator view of Shopify Store Ops
import { agentRoutes } from "./routes/agents";
import { authRoutes } from "./routes/auth";
import { githubRoutes } from "./routes/github";
import { usageRoutes } from "./routes/usage";
import { assistTextRoutes } from "./routes/assist-text"; // node titles / commit messages via the user's model key
import { codingAgentRoutes } from "./routes/coding-agents"; // software factory: Settings -> Coding agents
import { runnerRoutes } from "./routes/runner";
import { helperRoutes } from "./routes/helpers";
import { connectionRoutes } from "./routes/connections";
import { starterRoutes } from "./routes/starters";
import { governanceRoutes } from "./routes/governance";
import { internalRoutes } from "./routes/internal";
import { feedbackRoutes } from "./routes/feedback";
import { sessionRoutes } from "./routes/sessions";
import { workspaceRoutes } from "./routes/workspaces"; // workspaces contract A
import { projectRoutes } from "./routes/projects"; // software factory projects
import { exposureRoutes } from "./routes/exposure";
import { knowledgeRoutes } from "./routes/knowledge";
import { knowledgeHookRoutes } from "./routes/knowledge-hooks";
import { mcpRoutes } from "./routes/mcp";
import { shopifyRoutes } from "./routes/shopify"; // S1 stores: /v1/shopify/*
import { internalShopifyRoutes } from "./routes/internal-shopify"; // S1: /internal/shopify/{tool,status}
import { mcpShopifyRoutes } from "./routes/mcp-shopify"; // S1 agents: POST /mcp/shopify
import { shopifyAgentRoutes } from "./routes/shopify-agents"; // S1 agents: agent tokens + coding tasks
import { internalWorkRoutes } from "./routes/internal-work";
import { internalSwarmRoutes } from "./routes/internal-swarm";
import { orgRoutes } from "./routes/orgs";
import { paymentRoutes } from "./routes/payments";
import { publicRoutes } from "./routes/public";
import { discoveryRoutes, selfHostedRoutes } from "./routes/self-hosted";
import { vaultRoutes } from "./routes/vault";
import { connectorRequestRoutes } from "./routes/connector-requests";
import { workerRoutes } from "./routes/worker";
import { workflowRoutes } from "./routes/workflows";
import { initWorkflows } from "./services/workflows/queue";
import { type EmailTransport, makeEmailTransport } from "./services/email";
import { Orchestrator } from "./services/orchestrator";
import { billingRoutes, type BillingProvider, closedModules, iapRoutes, makeBilling, scimRoutes, ssoRoutes } from "@closed";
import { openBillingRoutes } from "./routes/open-billing";
import { makeProcessor, type PaymentProcessor } from "./services/processor";
import { initKnowledge, type KnowledgeDeps } from "./services/knowledge";
import { startJobs } from "./services/reaper";
import { ensureManagerWebhook } from "./services/telegram-manager";
import { initMail, mailRoutes } from "./integrations/email";
import { initPush } from "./services/push";
import { initSlack, slackRoutes } from "./integrations/slack";
import { gchatRoutes, initGChat } from "./integrations/gchat";
import { initMeetings, meetingRoutes } from "./integrations/meetings";
import { initTeams, teamsRoutes } from "./integrations/teams";
import { Vault } from "./services/vault";
import { type BlobStore, makeBlobStore } from "./services/blobs";
import { blobRoutes } from "./routes/blobs";
import type { EduOverrides, EduServices } from "./services/edu/deps";
import { Grader } from "./services/edu/grader";
import { lmsHttpError } from "./services/edu/lms";
import { LmsError, lmsFor } from "./services/lms";
import { KnowledgeEmbedderAdapter, LiteLlmChat, LiteLlmEmbedder, LlmJudge } from "./services/edu/llm";
import { kdeps } from "./services/knowledge/deps";
import { PdfiumRenderer } from "./services/edu/pdf";
import { eduCaptureRoutes } from "./routes/edu-capture";
import { fileLinksPublicRoutes } from "./routes/file-links-public";
import { eduClassRoutes } from "./routes/edu-classes";
import { eduExportRoutes } from "./routes/edu-export";
import { eduLmsRoutes } from "./routes/edu-lms";
import { eduBatchRoutes } from "./routes/edu-batches";
import { eduSchoolRoutes } from "./routes/edu-school";
import { eduProfileRoutes } from "./routes/edu-profile";
import { eduInternalRoutes } from "./routes/edu-internal";
import { eduStudyRoutes } from "./routes/edu-study";
import { calendarRoutes } from "./routes/calendar"; // TIME lane A: /v1/calendar/*, /v1/changes
import { timeHookRoutes } from "./routes/hooks-time"; // TIME lane A: /v1/hooks/calendar/*
import { todoRoutes } from "./routes/todos"; // docs/TIME.md lane B
import { userAgentRoutes } from "./routes/user-agents"; // docs/AGENTS.md: personal always-on agents
import { automationRoutes } from "./routes/automations"; // docs/TIME.md lane B (+ /v1/hooks/a|gmail|todoist)
import { backfillMorningBriefs } from "./services/calendar/morning-brief";
import { internalGeoRoutes } from "./routes/internal-geo";
import type { Fetcher } from "./services/geo-proxy"; // F6: shared OSM rate limit + cache for maps/weather tools
import { internalTimeRoutes } from "./routes/internal-time"; // docs/TIME.md lane B: /internal/instance/{calendar,todos,automations}/*
import { redisKey } from "./lib/redis";
import { configureServer } from "./lib/server-identity";
import { withDefaultTimeout } from "./lib/fetch-timeout";

/** pino redaction: secrets must never reach logs (W3.5). */
export const REDACT_PATHS = [
  "req.headers.authorization", "req.headers.cookie", "headers.authorization",
  "password", "*.password", "values", "*.values", "token", "*.token", "refreshToken", "*.refreshToken",
  "accessToken", "*.accessToken", "code", "*.code", "devCode", "*.devCode", "sig", "*.sig",
  "env", "*.env", "HERMES_INSTANCE_TOKEN", "*.HERMES_INSTANCE_TOKEN", "HERMES_MODEL_KEY", "*.HERMES_MODEL_KEY",
  "body", "*.body",
];

/** Slowest upload rate a body deadline allows for (32 KB/s, a poor mobile uplink). */
const BODY_MIN_RATE = 32 * 1024;

/** True when any string (or object key) in a parsed JSON value / params object contains U+0000. */
export function hasNul(v: unknown, depth = 0): boolean {
  if (typeof v === "string") return v.includes("\u0000");
  if (!v || typeof v !== "object" || depth > 64) return false;
  if (Array.isArray(v)) return v.some((x) => hasNul(x, depth + 1));
  for (const [k, x] of Object.entries(v)) if (k.includes("\u0000") || hasNul(x, depth + 1)) return true;
  return false;
}

/** SQLSTATEs that mean the request carried a value Postgres can't take (class 22, data exception). */
const CLIENT_SQLSTATES = new Set(["22P02", "22021", "22001", "22003", "22007", "22008", "22023", "2201B", "22025"]);
/** The Postgres SQLSTATE of an error, also when drizzle wrapped it (DrizzleQueryError.cause). */
export function pgCode(err: unknown): string | null {
  for (let e = err as { code?: unknown; cause?: unknown } | null | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
  }
  return null;
}

/** A failed SQL statement's error text ends with its bound parameters (emails, password hashes): keep the statement, drop the values. */
export function scrubSqlParams(s: string): string {
  return s.replace(/(Failed query:[\s\S]*?)\s*\bparams:[\s\S]*$/, "$1 params: [redacted]");
}
/** pino `formatters.log`: scrub strings (and `err.message`) in a log object before it is written. */
export function scrubLogObject(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "string") out[k] = scrubSqlParams(v);
    else if (v && typeof v === "object" && typeof (v as { message?: unknown }).message === "string") {
      out[k] = { ...(v as object), message: scrubSqlParams((v as { message: string }).message), ...(typeof (v as { stack?: unknown }).stack === "string" ? { stack: scrubSqlParams((v as { stack: string }).stack) } : {}) };
    } else out[k] = v;
  }
  return out;
}

export interface BuildOptions {
  env: Env;
  driver?: InstanceDriver;
  clock?: Clock;
  email?: EmailTransport;
  fetch?: typeof fetch;
  /** pino destination stream (tests capture logs with it). */
  logStream?: NodeJS.WritableStream;
  migrate?: boolean;
  jobs?: boolean;
  rateLimitNamespace?: string;
  /** Tests inject a FakeProcessor; otherwise built from env (PAYMENTS_PROCESSOR / STRIPE_*). */
  processor?: PaymentProcessor | null;
  /** Defaults to the billing adapter for `processor` (FakeBilling for a FakeProcessor). */
  billing?: BillingProvider | null;
  /** Shared blob store (tests: makeBlobStore over a MemoryBlobDriver). */
  blobs?: BlobStore;
  /** Education fakes (blob driver, models, PDF renderer, LMS). */
  edu?: EduOverrides;
  /** Overrides EDU_GRADER (tests that drive jobs by hand pass false). */
  eduGrader?: boolean;
  /** Knowledge service overrides (tests: FakeEmbedder, FakeLlm, MemoryBlobStore, fixture fetch). */
  knowledge?: Partial<KnowledgeDeps>;
}

/** Origins of the installed apps' webviews (Capacitor iOS/Android, Tauri macOS/Windows/Linux). Auth is a bearer token, never a cookie, so these carry no ambient authority. */
export const NATIVE_APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

export function corsOriginAllowed(env: Env, origin: string | undefined): boolean {
  if (!origin) return true;
  if (NATIVE_APP_ORIGINS.includes(origin)) return true;
  if (env.CORS_ORIGINS.includes(origin) || env.CORS_ORIGINS.includes("*")) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:") return false;
    // ".example.com" allows the apex (https://example.com) and every subdomain.
    return env.CORS_ORIGIN_SUFFIXES.some((s) => { const d = s.replace(/^\./, ""); return u.hostname === d || u.hostname.endsWith("." + d); });
  } catch {
    return false;
  }
}

export async function buildApp(o: BuildOptions): Promise<{ app: FastifyInstance; ctx: Ctx; close: () => Promise<void> }> {
  const env = o.env;
  configureServer(env);
  const app = Fastify({
    // Path params up to 512 characters: audit evidence refs (`<orgId>/workflows/<runId>/evidence/<node>.json`, URL
    // encoded) are longer than the default 100, which answered 414 before any route (and without CORS headers).
    routerOptions: { maxParamLength: 512 },
    logger: {
      level: env.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: "[redacted]" },
      formatters: { log: scrubLogObject },
      serializers: {
        // Query strings can carry OAuth codes; log the path only.
        req: (req) => ({ method: req.method, url: (req.url ?? "").split("?")[0], remoteAddress: req.ip }),
      },
      ...(o.logStream ? { stream: o.logStream } : {}),
    },
    // One proxy hop (Traefik; DNS is not proxied): req.ip is the address Traefik appended, never a client-sent
    // X-Forwarded-For entry, so per-IP rate limits can't be dodged by rotating that header. A function, because this
    // Fastify treats a numeric hop count as "trust nothing" (every caller would then share Traefik's address).
    trustProxy: (_addr: string, hop: number) => hop === 0,
    bodyLimit: 256 * 1024,
    // No server-wide request deadline: the per-request body deadline below scales with the body size (a fixed one cut off
    // big runner uploads on slow links). Headers are still bounded by Node's headersTimeout (60 s).
    requestTimeout: 0,
    // Errors raised by Fastify before any route runs (over-long path param 414, bad content-length, ...) use the API envelope
    // and never echo the request URL.
    frameworkErrors: (err, _req, reply) => {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 400;
      const message = err.code === "FST_ERR_MAX_PARAM_LENGTH" ? "A path parameter is too long" : "Bad request";
      (reply as unknown as { status(n: number): { send(b: unknown): void } }).status(status).send({ error: { code: "invalid", message } });
    },
  });

  const { sql, db } = connectDb(env.DATABASE_URL, {
    max: env.DB_POOL_MAX,
    idleTimeoutSec: env.DB_IDLE_TIMEOUT_S,
    maxLifetimeSec: env.DB_MAX_LIFETIME_S,
    connectTimeoutSec: env.DB_CONNECT_TIMEOUT_S,
    statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
  });
  if (o.migrate !== false) await runMigrations(db);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
  redis.on("error", (err) => app.log.warn({ err: String(err) }, "redis error"));
  let sharedBullRedis: Redis | null = null;
  const bullRedis = () => {
    if (!sharedBullRedis) {
      sharedBullRedis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
      sharedBullRedis.on("error", (err) => app.log.warn({ err: String(err) }, "bullmq producer redis error"));
    }
    return sharedBullRedis;
  };

  const driverOpts = {
    socketPath: env.DOCKER_SOCKET, constraint: env.WORKER_CONSTRAINT,
    memoryBytes: env.INSTANCE_MEMORY_BYTES, reserveBytes: env.INSTANCE_MEMORY_RESERVE_BYTES, nanoCpus: env.INSTANCE_NANO_CPUS, browserVolume: env.HERMES_BROWSER_VOLUME || undefined, devtoolsVolume: env.HERMES_DEVTOOLS_VOLUME || undefined, registryAuthB64: env.REGISTRY_AUTH_B64,
    envId: envIdFromDatabaseUrl(env.DATABASE_URL),
    extraHosts: env.INSTANCE_EXTRA_HOSTS.length ? env.INSTANCE_EXTRA_HOSTS : undefined,
  };
  const driver = o.driver ?? (env.INSTANCE_DRIVER === "fake" ? new FakeDriver()
    : env.INSTANCE_DRIVER === "container" ? new ContainerDriver({
      ...driverOpts, log: app.log, network: env.INSTANCE_NETWORK,
      hibernate: { enabled: env.HIBERNATE_ENABLED, diskBudgetBytes: env.HIBERNATE_DISK_BUDGET_BYTES, maxAgeMs: env.HIBERNATE_MAX_AGE_MS, epoch: env.HIBERNATE_SNAPSHOT_EPOCH },
    })
    : new DockerDriver(driverOpts));
  const base = {
    env, db, redis, bullRedis, driver,
    clock: o.clock ?? systemClock,
    blobs: o.blobs ?? makeBlobStore(env, () => (o.clock ?? systemClock).now()),
    events: new Events(redis, app.log),
    vault: new Vault(db, env.VAULT_MASTER_KEY),
    email: o.email ?? makeEmailTransport(env, app.log),
    fetch: o.fetch ?? withDefaultTimeout((...a: Parameters<typeof fetch>) => fetch(...a)),
    log: app.log,
  };
  const processor = o.processor !== undefined ? o.processor : makeProcessor({
    ...env, PAYMENTS_PROCESSOR: env.PAYMENTS_PROCESSOR ?? (env.STRIPE_SECRET_KEY ? "stripe" : "none"),
  }, app.log);
  const billing = o.billing !== undefined ? o.billing : makeBilling(processor, base.clock, app.log);
  const chat = o.edu?.chat ?? new LiteLlmChat(base);
  const edu = {
    chat,
    judge: o.edu?.judge ?? new LlmJudge(base, chat),
    // Study-set embeddings: EDU_EMBED_MODEL when set, else the knowledge embedder (LiteLLM `embed`; FakeEmbedder offline).
    embedder: o.edu?.embedder !== undefined ? o.edu.embedder : env.EDU_EMBED_MODEL ? new LiteLlmEmbedder(base, env.EDU_EMBED_MODEL) : null as EduServices["embedder"],
    pdf: o.edu?.pdf ?? new PdfiumRenderer(),
  } as EduServices;
  const ctx: Ctx = { ...base, orchestrator: new Orchestrator(base), processor, billing, edu };
  ctx.orchestrator.attach(ctx);
  edu.grader = new Grader(ctx);
  edu.lms = o.edu?.lms ?? ((userId, provider) => lmsFor(ctx, userId, provider));
  if (o.edu?.embedder === undefined && !edu.embedder) edu.embedder = new KnowledgeEmbedderAdapter(() => kdeps(ctx).embedder);
  const jobsOn = o.jobs ?? env.JOBS_ENABLED;
  const closeKnowledge = initKnowledge(ctx, { jobs: jobsOn, overrides: o.knowledge });
  const closeWorkflows = initWorkflows(ctx);
  const closeSlack = initSlack(ctx, { jobs: jobsOn });
  const closeMail = initMail();
  const closeTeams = initTeams(ctx, { jobs: jobsOn });
  const closeGChat = initGChat(ctx, { jobs: jobsOn });
  initMeetings();
  initPush(ctx);
  app.decorateRequest("auth", null);
  app.decorateRequest("instance", null);
  app.decorateRequest("org", null);

  // Raw uploads (POST /v1/blobs, /internal/blobs, phone capture): buffered; the per-route bodyLimit bounds them.
  app.addContentTypeParser(/^(image\/[\w.+-]+|application\/pdf|application\/octet-stream)$/, { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  // Body deadline: BODY_TIMEOUT_MS plus time for the body at a slow uplink (BODY_MIN_RATE). A small JSON body gets about
  // BODY_TIMEOUT_MS; a 15 MB workflow file or a 20 MB photo from a phone on a bad connection, or a 600 MB runner files
  // upload, gets the time it needs (a flat 60 s or 15 min cut those off), while a trickle is still closed.
  app.addHook("onRequest", (req, _reply, done) => {
    const len = Number(req.headers["content-length"] ?? 0);
    if (len > 0 || req.headers["transfer-encoding"]) {
      const limit = req.routeOptions?.bodyLimit ?? 256 * 1024;
      const bytes = len > 0 ? Math.min(len, limit) : limit;
      const timer = setTimeout(() => {
        req.log.warn({ url: req.url.split("?")[0] }, "request body too slow; connection closed");
        req.raw.destroy();
      }, env.BODY_TIMEOUT_MS + Math.ceil((bytes / BODY_MIN_RATE) * 1000));
      timer.unref();
      const clear = () => clearTimeout(timer);
      req.raw.once("end", clear);
      req.raw.once("close", clear);
      req.raw.once("error", clear);
    }
    done();
  });

  // Public API load shedding (PUBLIC_MAX_INFLIGHT*): /internal/* keeps its way to the DB pool during a burst.
  const inflight = { total: 0, byToken: new Map<string, number>() };
  app.addHook("onRequest", (req, reply, done) => {
    if (!req.url.startsWith("/v1/") || req.method === "OPTIONS") return done();
    const auth = String(req.headers.authorization ?? "");
    const tok = auth ? createHash("sha256").update(auth).digest("base64url").slice(0, 16) : `ip:${req.ip}`;
    const mine = inflight.byToken.get(tok) ?? 0;
    if ((env.PUBLIC_MAX_INFLIGHT && inflight.total >= env.PUBLIC_MAX_INFLIGHT) || (env.PUBLIC_MAX_INFLIGHT_PER_TOKEN && mine >= env.PUBLIC_MAX_INFLIGHT_PER_TOKEN)) {
      reply.header("retry-after", "1");
      return done(new HttpError(429, "rate_limited", "Too many requests at once; retry in a second"));
    }
    inflight.total++;
    inflight.byToken.set(tok, mine + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inflight.total--;
      const n = (inflight.byToken.get(tok) ?? 1) - 1;
      if (n > 0) inflight.byToken.set(tok, n); else inflight.byToken.delete(tok);
    };
    reply.raw.once("finish", release);
    reply.raw.once("close", release);
    done();
  });

  // Empty JSON bodies are treated as {}.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const s = String(body ?? "");
    if (!s.trim()) return done(null, {});
    let v: unknown;
    try { v = JSON.parse(s); } catch { return done(new HttpError(400, "invalid", "Malformed JSON"), undefined); }
    // Postgres text/jsonb cannot hold U+0000: refuse it here instead of failing the query with a 500.
    if (hasNul(v)) return done(new HttpError(400, "invalid", "Text can't contain NUL (\\u0000) characters"), undefined);
    done(null, v);
  });
  // The same for path parameters and the query string (`/v1/workspace-suggestions/a%00b/dismiss`).
  app.addHook("preValidation", async (req) => {
    if (hasNul(req.params) || hasNul(req.query)) throw new HttpError(400, "invalid", "Text can't contain NUL (\\u0000) characters");
  });

  await app.register(cors, {
    origin: (origin, cb) => cb(null, corsOriginAllowed(env, origin)),
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    // Browsers cache the preflight (Chromium caps it at 2 h): app calls from a WebView don't pay one each time.
    maxAge: 7200,
  });
  await app.register(rateLimit, {
    global: false,
    redis,
    nameSpace: o.rateLimitNamespace ?? "hermes-control-rl-",
    errorResponseBuilder: (_req, c) => new HttpError(429, "rate_limited", `Too many requests; retry in ${c.after}`),
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof LmsError) err = lmsHttpError(err);
    if (err instanceof HttpError && typeof err.details?.retryAfterSec === "number") reply.header("retry-after", String(err.details.retryAfterSec));
    if (err instanceof HttpError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
    const e = err as { statusCode?: number; validation?: unknown; message?: string; code?: string };
    if (e.validation) return reply.status(400).send({ error: { code: "invalid", message: e.message ?? "Invalid request" } });
    if (e.statusCode === 429) return reply.status(429).send({ error: { code: "rate_limited", message: "Too many requests" } });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: e.statusCode === 404 ? "not_found" : "invalid", message: e.message ?? "Bad request" } });
    }
    // Bad input that only Postgres noticed (a non-uuid id, an over-long value, an out-of-range number or date) is the
    // caller's mistake, not ours.
    const sqlstate = pgCode(err);
    if (sqlstate && CLIENT_SQLSTATES.has(sqlstate)) {
      // Logged: a class-22 error can also be our own bad cast, which would otherwise vanish as a quiet 400.
      req.log.warn({ err: { message: e.message }, errCode: sqlstate, url: req.url.split("?")[0] }, "data exception answered 400");
      return reply.status(400).send({ error: { code: "invalid", message: "Invalid value in the request" } });
    }
    // `code` is redacted by pino (OAuth codes), so the error code goes under its own key.
    req.log.error({ err: { message: e.message }, errCode: sqlstate ?? e.code }, "unhandled error");
    return reply.status(500).send({ error: { code: "internal", message: "Internal error" } });
  });
  // Security headers on every API response; payment data is never cacheable.
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    reply.header("X-Content-Type-Options", "nosniff");
    if (/^\/v1\/(payments|payment-methods|passkeys|ledger|mandates|devices\/payment-key|audit|billing|orgs\/current\/billing|orgs\/current\/sso)/.test(req.url)) reply.header("Cache-Control", "no-store");
    return compressJson(req.url, req.headers["accept-encoding"], reply, payload);
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: "not_found", message: "Route not found" } }));

  const hooks = authHooks(ctx);
  const authLimit = { rateLimit: { max: env.RATE_LIMIT_AUTH_MAX, timeWindow: env.RATE_LIMIT_WINDOW } };
  publicRoutes(app, ctx);
  discoveryRoutes(app, ctx);
  if (env.SELF_HOSTED) selfHostedRoutes(app, ctx, hooks, authLimit);
  authRoutes(app, ctx, hooks, authLimit);
  accountRoutes(app, ctx, hooks, authLimit);
  feedbackRoutes(app, ctx, hooks);
  sessionRoutes(app, ctx, hooks); // cross-device session index
  projectRoutes(app, ctx, hooks); // software factory: /v1/projects*, /internal/instance/projects*
  workspaceRoutes(app, ctx, hooks); // workspaces: /v1/workspaces*, /internal/instance/workspaces*
  vaultRoutes(app, ctx, hooks);
  connectorRequestRoutes(app, ctx, hooks); // connector request hub
  connectionRoutes(app, ctx, hooks);
  starterRoutes(app, ctx, hooks); // empty-chat starters
  shopifyRoutes(app, ctx, hooks); // S1 stores, approvals, changes
  internalShopifyRoutes(app, ctx, hooks); // S1: Hermes tools
  paymentRoutes(app, ctx, hooks);
  // Plans, store purchases, SSO and SCIM belong to the hosted service, and may not be in this build at all.
  const hosted = closedModules && !env.SELF_HOSTED;
  if (hosted) billingRoutes(app, ctx, hooks);
  else openBillingRoutes(app, ctx, hooks);
  usageRoutes(app, ctx, hooks);
  githubRoutes(app, ctx, hooks); // software factory: GitHub + coding-agent usage meters
  assistTextRoutes(app, ctx, hooks);
  codingAgentRoutes(app, ctx, hooks); // software factory: /v1/coding/agents*, /v1/coding/usage
  runnerRoutes(app, ctx, hooks);
  helperRoutes(app, ctx, hooks); // fair cloud helper leases (docs/handoffs/multi-device.md §3)
  if (hosted) iapRoutes(app, ctx, hooks);
  orgRoutes(app, ctx, hooks);
  if (hosted) {
    await ssoRoutes(app, ctx, hooks, authLimit);
    await scimRoutes(app, ctx);
  }
  agentRoutes(app, ctx, hooks);
  governanceRoutes(app, ctx, hooks);
  internalRoutes(app, ctx, hooks);
  internalWorkRoutes(app, ctx, hooks);
  internalSwarmRoutes(app, ctx, hooks);
  knowledgeRoutes(app, ctx, hooks);
  workflowRoutes(app, ctx, hooks);
  knowledgeHookRoutes(app, ctx);
  exposureRoutes(app, ctx, hooks);
  mcpRoutes(app, ctx, hooks);
  mcpShopifyRoutes(app, ctx); // S1 agents
  shopifyAgentRoutes(app, ctx, hooks); // S1 agents: /v1/shopify/{stores/:id/agents,agents/:id,coding-tasks}
  slackRoutes(app, ctx, hooks);
  mailRoutes(app, ctx, hooks);
  teamsRoutes(app, ctx, hooks);
  gchatRoutes(app, ctx, hooks);
  meetingRoutes(app, ctx, hooks);
  adminRoutes(app, ctx, hooks);
  adminShopifyRoutes(app, ctx, hooks); // S1: GET /v1/admin/shopify[/users/:userId]
  workerRoutes(app, ctx);
  blobRoutes(app, ctx, hooks);
  eduStudyRoutes(app, ctx, hooks);
  eduClassRoutes(app, ctx, hooks);
  eduLmsRoutes(app, ctx, hooks);
  eduBatchRoutes(app, ctx, hooks);
  eduSchoolRoutes(app, ctx, hooks);
  eduProfileRoutes(app, ctx, hooks);
  eduCaptureRoutes(app, ctx, hooks);
  fileLinksPublicRoutes(app, ctx);
  eduExportRoutes(app, ctx, hooks);
  eduInternalRoutes(app, ctx, hooks);
  calendarRoutes(app, ctx, hooks); // TIME lane A
  timeHookRoutes(app, ctx); // TIME lane A
  todoRoutes(app, ctx, hooks);
  userAgentRoutes(app, ctx, hooks);
  automationRoutes(app, ctx, hooks);
  internalTimeRoutes(app, ctx, hooks);
  internalGeoRoutes(app, ctx, hooks, (o.fetch ?? fetch) as unknown as Fetcher);

  const stopJobs: () => void | Promise<void> = jobsOn ? startJobs(ctx) : () => {};
  // F7: Morning brief times saved before the setting owned an automation get theirs, once (calendar/morning-brief.ts).
  if (jobsOn) void (async () => {
    const bfKey = redisKey("morning-brief", "backfill", "v1");
    if (!(await ctx.redis.set(bfKey, String(Date.now()), "NX"))) return;
    const r = await backfillMorningBriefs(ctx);
    ctx.log.info(r, "morning brief backfill done");
  })().catch((e) => { ctx.log.warn({ err: String(e) }, "morning brief backfill failed"); void ctx.redis.del(redisKey("morning-brief", "backfill", "v1")); });
  // Telegram manager bot (Managed Bots): point its webhook here once per boot; unset or not allowed → own-bot flow.
  if (jobsOn) void ensureManagerWebhook(ctx).catch((e) => ctx.log.warn({ err: e }, "telegram manager webhook setup failed"));
  if (o.eduGrader ?? env.EDU_GRADER) edu.grader.start();
  const close = async () => {
    await stopJobs();
    await edu.grader.stop();
    await closeKnowledge().catch(() => {});
    await closeWorkflows().catch(() => {});
    await closeSlack().catch(() => {});
    await closeTeams().catch(() => {});
    await closeGChat().catch(() => {});
    closeMail();
    await app.close();
    await ctx.orchestrator.idle();
    if (driver instanceof DockerDriver) await driver.close();
    sharedBullRedis?.disconnect();
    redis.disconnect();
    await sql.end({ timeout: 5 });
  };
  return { app, ctx, close };
}
