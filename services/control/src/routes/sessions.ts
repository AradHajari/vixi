// GET /v1/sessions: the signed-in user's account-level session index (docs/handoffs/cross-device-contract.md, Control).
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import { listSessions, recentBackgroundSessionIds } from "../services/sessions";

export function sessionRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.get("/v1/sessions", { preHandler: hooks.requireUser }, async (req, reply) => {
    const q = parse(z.object({
      limit: z.coerce.number().int().min(1).max(500).default(100),
      device: z.union([z.literal("cloud"), z.string().uuid()]).optional(),   // devices-live contract B: filter by device
      workspace: z.union([z.literal("none"), z.string().uuid()]).optional(), // workspaces contract A: filter by workspace
    }), req.query ?? {});
    reply.header("cache-control", "no-store");
    const uid = userAuth(req).user.id;
    // `background`: the run chats of the person's agents (docs/AGENTS.md); clients leave them out of the chat list.
    const background = await recentBackgroundSessionIds(ctx, uid);
    return { sessions: await listSessions(ctx, uid, q.limit, q.device, q.workspace), ...(background.length ? { background } : {}) };
  });
}
