// Self-hosted servers: discovery (every edition), and the first-run setup and owner API, which exist only with
// SELF_HOSTED=true (otherwise they are 404 like any unknown path).
import { SelfHostedSettingsPatch, SetupInitRequest, type VixiDiscovery } from "@hermes/protocol";
import argon2 from "argon2";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { type AuthHooks, userAuth } from "../lib/auth";
import { HttpError } from "../lib/errors";
import { parse } from "../lib/validate";
import { applyServerLlmInBackground, createOwner, endpoints, patchSettings, requireOwner, serverInfo, serverUsers, settingsOf, setupTokenOk } from "../services/self-hosted";
import { assertUsableEmail, Email, Name, Password, SignInDevice, signIn } from "./auth";

export function discoveryRoutes(app: FastifyInstance, ctx: Ctx) {
  // Any origin may read it (no credentials): an app on another origin finds a server by its address. The onSend hook runs
  // after the app's own CORS headers, which only allow known origins.
  const open = { onSend: async (_req: unknown, reply: { header(k: string, v: string): unknown; removeHeader(k: string): unknown }) => {
    reply.header("access-control-allow-origin", "*");
    reply.removeHeader("access-control-allow-credentials");
  } };
  app.get("/.well-known/vixi.json", open, async (_req, reply): Promise<VixiDiscovery> => {
    reply.header("cache-control", "no-store");
    return { service: "vixi", version: ctx.env.VERSION, ...endpoints(ctx.env), ...(await serverInfo(ctx)) };
  });
}

export function selfHostedRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks, limit: object) {
  const stops: Array<() => void> = [];
  app.addHook("onClose", async () => { for (const stop of stops) stop(); });
  app.addHook("onReady", async () => { stops.push(applyServerLlmInBackground(ctx)); });

  const Setup = SetupInitRequest.extend({ email: Email, password: Password, name: Name.optional(), device: SignInDevice });
  app.post("/v1/setup/init", { config: limit }, async (req, reply) => {
    const b = parse(Setup, req.body);
    if (!setupTokenOk(ctx.env, b.setupToken)) {
      throw new HttpError(403, "bad_setup_token", ctx.env.SETUP_TOKEN ? "That setup token isn't right. Use the link the installer printed." : "Set SETUP_TOKEN on the server, then try again.");
    }
    assertUsableEmail(b.email);
    // Answered before the (slow) password hash; createOwner checks again under its lock.
    if (!(await serverInfo(ctx)).needsSetup) throw new HttpError(409, "setup_complete", "This server is already set up. Sign in instead.");
    const passwordHash = await argon2.hash(b.password, { type: argon2.argon2id });
    const user = await createOwner(ctx, { email: b.email, name: b.name ?? b.email.split("@")[0]!, passwordHash, registrationMode: b.registrationMode, llm: b.llm });
    stops.push(applyServerLlmInBackground(ctx));
    ctx.orchestrator.provisionInBackground(user.id);
    return reply.header("cache-control", "no-store").send(await signIn(ctx, user, b.device, "password_signup", { ip: req.ip }));
  });

  const auth = { preHandler: hooks.requireUser };
  app.get("/v1/self-hosted/settings", auth, async (req, reply) => {
    const row = await requireOwner(ctx, userAuth(req).user.id);
    return reply.header("cache-control", "no-store").send(settingsOf(ctx, row));
  });
  app.patch("/v1/self-hosted/settings", { ...auth, config: limit }, async (req, reply) => {
    const { id } = userAuth(req).user;
    await requireOwner(ctx, id);
    return reply.header("cache-control", "no-store").send(await patchSettings(ctx, id, parse(SelfHostedSettingsPatch, req.body)));
  });
  app.get("/v1/self-hosted/users", auth, async (req, reply) => {
    const row = await requireOwner(ctx, userAuth(req).user.id);
    return reply.header("cache-control", "no-store").send({ users: await serverUsers(ctx, row.ownerId) });
  });
}
