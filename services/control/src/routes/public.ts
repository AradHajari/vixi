import { PUBLIC_PLANS, type ClientConfig } from "@hermes/protocol";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { endpoints, serverInfo } from "../services/self-hosted";

export function publicRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/healthz", async (_req, reply) => {
    const db = await ctx.db.execute(sql`select 1`).then(() => true, () => false);
    const redis = await ctx.redis.ping().then((r) => r === "PONG", () => false);
    return reply.status(db && redis ? 200 : 503).send({ ok: db && redis, db, redis });
  });

  // Which build is this? (TST-dep-016: staging and production once ran different branches and nothing said so.) `commit` is
  // the short git sha scripts/ship passes at build time; "unknown" for a local run.
  app.get("/version", async (_req, reply) => reply.header("cache-control", "no-store").send({ service: "control", version: ctx.env.VERSION, commit: ctx.env.GIT_SHA ?? "unknown" }));

  app.get("/v1/config", async (): Promise<ClientConfig> => ({
    ...(await serverInfo(ctx)),
    endpoints: endpoints(ctx.env),
    apiUrl: ctx.env.HERMES_API_URL,
    edgeUrl: ctx.env.HERMES_EDGE_URL,
    webUrl: ctx.env.HERMES_WEB_URL,
    version: ctx.env.VERSION,
    features: {
      google: !!(ctx.env.GOOGLE_CLIENT_ID && ctx.env.GOOGLE_CLIENT_SECRET),
      apple: false,
      // Email codes need a transport that really delivers mail (not the log-only one); staging without one delivers
      // codes through the gated dev echo instead (G-7).
      magicLinkEmail: ctx.env.MAGIC_DEV_ECHO || ctx.email.name !== "log",
      // Vixi AI for Education classes (EDU_CLASSES_ENABLED): off = personal only, clients hide class UI.
      eduClasses: ctx.env.EDU_CLASSES_ENABLED,
      // Passkey sign-in (POST /v1/auth/passkey/options|verify). Older servers omit it and clients hide the button.
      passkeys: true,
    },
    payments: { processor: ctx.processor?.name ?? null, publishableKey: ctx.processor?.publishableKey ?? null, country: "CA", testMode: ctx.processor?.testMode ?? false },
    plans: PUBLIC_PLANS.map((p) => ({ ...p, prices: { ...p.prices }, features: [...p.features] })),
  }));
}
