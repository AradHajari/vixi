// OpenStreetMap fair use for every user container at once (F6, docs/INTEGRATIONS.md §4 "Fair use").
// The agent's maps / weather tools call POST /internal/instance/geo/fetch (hermes_plugin/geo.py) instead of the public
// servers. Here: one upstream base per service (env, so a self-hosted OSRM or Nominatim is one change), one shared Redis
// cache, one shared minimum interval per upstream across all instances (Nominatim: max 1 request/s per application), a
// per-user daily cap, and one identifying User-Agent.
import { createHash } from "node:crypto";
import type { Ctx } from "../context";
import { HttpError, invalid } from "../lib/errors";
import { contactEmail, webUrl } from "../lib/server-identity";
import { redisKey } from "../lib/redis";

export type GeoService = "nominatim" | "osrm-driving" | "osrm-walking" | "osrm-cycling" | "osrm-table" | "overpass";

type Spec = { base: string; minIntervalMs: number; ttlS: number; post?: boolean; path: RegExp };
const env = (k: string, d: string) => (process.env[k] || "").trim() || d;
const num = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };

export function geoSpecs(): Record<GeoService, Spec> {
  const coords = /^[a-z]*\/?v1\/[a-z]+\/-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?(;-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?){1,40}$|^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?(;-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?){1,40}$/;
  return {
    // Nominatim usage policy: absolute max 1 req/s, identifying UA, cache results. 1100 ms leaves a margin.
    nominatim: { base: env("GEO_NOMINATIM_URL", "https://nominatim.openstreetmap.org"), minIntervalMs: num("GEO_NOMINATIM_INTERVAL_MS", 1100), ttlS: 7 * 86400, path: /^(search|reverse|lookup)$/ },
    // OSRM demo / FOSSGIS: fair use, no stated number; keep it gentle until self-hosted (docs/benchmarks/answers/F6.md).
    "osrm-driving": { base: env("GEO_OSRM_DRIVING_URL", "https://router.project-osrm.org/route/v1/driving"), minIntervalMs: num("GEO_OSRM_INTERVAL_MS", 500), ttlS: 3600, path: coords },
    "osrm-walking": { base: env("GEO_OSRM_FOOT_URL", "https://routing.openstreetmap.de/routed-foot/route/v1/foot"), minIntervalMs: num("GEO_OSRM_INTERVAL_MS", 500), ttlS: 3600, path: coords },
    "osrm-cycling": { base: env("GEO_OSRM_BIKE_URL", "https://routing.openstreetmap.de/routed-bike/route/v1/bike"), minIntervalMs: num("GEO_OSRM_INTERVAL_MS", 500), ttlS: 3600, path: coords },
    "osrm-table": { base: env("GEO_OSRM_TABLE_URL", "https://router.project-osrm.org/table/v1/driving"), minIntervalMs: num("GEO_OSRM_INTERVAL_MS", 500), ttlS: 3600, path: coords },
    overpass: { base: env("GEO_OVERPASS_URL", "https://overpass-api.de/api/interpreter"), minIntervalMs: num("GEO_OVERPASS_INTERVAL_MS", 1000), ttlS: 3600, post: true, path: /^$/ },
  };
}

const geoUa = () => `VixiAI/1.0 (+${webUrl}; ${contactEmail}) maps`;
const WAIT_MAX_MS = 8000;
const USER_DAILY_CAP = () => num("GEO_USER_DAILY_CAP", 400);

export type GeoRequest = { service: string; path?: string; query?: string; data?: string; lang?: string };
export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; text: () => Promise<string> }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for this upstream's shared slot (SET NX PX across all control replicas); false after WAIT_MAX_MS. */
async function takeSlot(ctx: Ctx, service: string, intervalMs: number): Promise<boolean> {
  if (intervalMs <= 0) return true;
  const deadline = Date.now() + WAIT_MAX_MS;
  for (;;) {
    if (await ctx.redis.set(redisKey("geo", "slot", service), "1", "PX", intervalMs, "NX")) return true;
    if (Date.now() >= deadline) return false;
    const left = await ctx.redis.pttl(redisKey("geo", "slot", service));
    await sleep(Math.min(Math.max(left, 20), 250) + Math.floor(Math.random() * 40));
  }
}

export async function geoFetch(ctx: Ctx, userId: string, req: GeoRequest, fetcher: Fetcher = fetch as unknown as Fetcher): Promise<{ data: unknown; cached: boolean }> {
  const specs = geoSpecs();
  const spec = (specs as Record<string, Spec | undefined>)[req.service];
  if (!spec) throw invalid("unknown geo service");
  const path = String(req.path ?? "").replace(/^\/+/, "");
  if (path.length > 2000 || !spec.path.test(path)) throw invalid("path not allowed for this service");
  const query = String(req.query ?? "");
  if (query.length > 2000 || /[\s#]/.test(query)) throw invalid("bad query");
  const data = spec.post ? String(req.data ?? "") : undefined;
  if (spec.post && (!data || data.length > 8000)) throw invalid("body required (max 8000 chars)");
  if (!spec.post && req.data) throw invalid("no body for this service");
  const lang = /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})?$/.test(req.lang ?? "") ? req.lang! : "en";
  const url = `${spec.base.replace(/\/+$/, "")}${path ? `/${path}` : ""}${query ? `?${query}` : ""}`;
  const key = redisKey("geo", "c", createHash("sha256").update(`${url}\n${lang}\n${data ?? ""}`).digest("hex"));

  const hit = await ctx.redis.get(key);
  if (hit != null) return { data: JSON.parse(hit), cached: true };

  const day = new Date().toISOString().slice(0, 10);
  const capKey = redisKey("geo", "u", userId, day);
  const used = await ctx.redis.incr(capKey);
  if (used === 1) await ctx.redis.expire(capKey, 2 * 86400);
  if (used > USER_DAILY_CAP()) throw new HttpError(429, "busy", "Map lookups are paused for today on this account; try again tomorrow.");

  if (!(await takeSlot(ctx, req.service, spec.minIntervalMs))) throw new HttpError(503, "busy", "The map service is busy; try again in a moment.");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  let status = 0; let text = "";
  try {
    const r = await fetcher(url, {
      method: spec.post ? "POST" : "GET", signal: ac.signal,
      headers: { "User-Agent": geoUa(), Accept: "application/json", "Accept-Language": lang, ...(spec.post ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
      ...(spec.post ? { body: data } : {}),
    });
    status = r.status; text = await r.text();
  } catch (e) {
    throw new HttpError(502, "upstream_error", `map service did not answer (${(e as Error).name})`);
  } finally { clearTimeout(timer); }
  if (status === 429) throw new HttpError(503, "busy", "The map service is busy; try again in a moment.");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new HttpError(502, "upstream_error", `map service answered ${status} without JSON`); }
  // OSRM answers 400 with JSON {code:"NoRoute"} etc.: pass it through (the tool explains it) but do not cache it long.
  await ctx.redis.set(key, text, "EX", status === 200 ? spec.ttlS : 60);
  return { data: parsed, cached: false };
}
