// Learner profile (docs/education/CONTRACT.md §2.8): GET|PATCH /v1/edu/profile, the caller's own only.
import { EduProfilePatch } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import { getProfile, updateProfile } from "../services/edu/profile";

export function eduProfileRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const user = { preHandler: hooks.requireUser };
  app.get("/v1/edu/profile", user, async (req) => getProfile(ctx, userAuth(req).user.id));
  app.patch("/v1/edu/profile", { ...user, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) =>
    updateProfile(ctx, userAuth(req).user.id, parse(EduProfilePatch, req.body ?? {})));
}
