// POST /internal/instance/geo/fetch: the agent's OSM calls (maps, weather) with one shared rate limit and cache
// (services/geo-proxy.ts). requireInstance; the user is the instance owner (per-user daily cap).
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { invalid } from "../lib/errors";
import { geoFetch, type Fetcher, type GeoRequest } from "../services/geo-proxy";

export function internalGeoRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks, fetcher?: Fetcher) {
  app.post("/internal/instance/geo/fetch", { preHandler: hooks.requireInstance }, async (req) => {
    const b = req.body;
    if (!b || typeof b !== "object") throw invalid("JSON body required");
    return geoFetch(ctx, instanceAuth(req).userId, b as GeoRequest, fetcher);
  });
}
