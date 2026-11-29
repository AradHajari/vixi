// LMS entry point: an adapter for a user's Classroom (`google_classroom` OAuth connection on the Google app) or
// Canvas (`canvas` secret connection: domain + token), or the mock-api fakes when LMS_MOCK_URL is set.
import { CLASSROOM_SCOPES } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connections } from "../../db/schema";
import { assertSafeTarget } from "../../lib/safe-fetch";
import { publicOnlyDispatcher } from "../../lib/ssrf";
import { findDef, freshOAuthValues, missingScopes } from "../connections";
import { CanvasAdapter, canvasOrigin } from "./canvas";
import { ClassroomAdapter } from "./classroom";
import { LmsNotConnected, type LmsAdapter, type LmsProvider, type TokenProvider } from "./types";

export * from "./types";
export { CanvasAdapter, canvasOrigin } from "./canvas";
export { ClassroomAdapter } from "./classroom";

/** Tokens the mock-api fakes accept out of the box. */
export const MOCK_TOKENS = { classroom: "mock-classroom-token", canvas: "mock-canvas-token" } as const;

/** Connection id backing each provider. */
const CONNECTION: Record<LmsProvider, string> = { classroom: "google_classroom", canvas: "canvas" };
const CLASSROOM_SET = new Set<string>([...CLASSROOM_SCOPES, "drive.readonly"]);

async function row(ctx: Ctx, userId: string, provider: LmsProvider) {
  const [r] = await ctx.db.select().from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.connectionId, CONNECTION[provider])));
  return r && r.vaultItemId && (r.state === "connected" || r.state === "needs_attention") ? r : null;
}

/** Classroom scopes (and drive.readonly) the stored grant lacks (a grant from before a scope was added). */
function classroomMissing(scopes: string[] | null | undefined): string[] {
  const def = findDef("google_classroom");
  return def ? missingScopes(def, scopes).filter((s) => CLASSROOM_SET.has(s)) : [];
}

export interface LmsStatus {
  classroom: { connected: boolean; missingScopes: string[] };
  canvas: { connected: boolean; host: string | null };
}

/** Contract §2.5 `GET /edu/lms/status`. */
export async function lmsStatus(ctx: Ctx, userId: string): Promise<LmsStatus> {
  if (ctx.env.LMS_MOCK_URL) return { classroom: { connected: true, missingScopes: [] }, canvas: { connected: true, host: "canvas.mock" } };
  const [g, c] = await Promise.all([row(ctx, userId, "classroom"), row(ctx, userId, "canvas")]);
  let host: string | null = null;
  if (c) {
    const item = await ctx.vault.get(userId, c.vaultItemId!, { kinds: ["user"] }).catch(() => null);
    try { host = item?.values.domain ? new URL(canvasOrigin(item.values.domain)).host : null; } catch { host = null; }
  }
  return { classroom: { connected: !!g, missingScopes: g ? classroomMissing(g.scopes) : [] }, canvas: { connected: !!c && !!host, host } };
}

export interface LmsForOptions { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; pageSize?: number; guard?: (url: string) => Promise<void> }

/** A Canvas host is whatever the teacher typed: every request (and redirect hop) must go to a public https address. */
export const canvasGuard = async (url: string) => { await assertSafeTarget(url, { what: "Canvas address" }); };

/**
 * The adapter for this user's provider. Throws LmsNotConnected (code `not_connected`, or `missing_scopes` with the
 * list when the user declined a Classroom permission or the grant predates one: the UI offers "Reconnect").
 */
export async function lmsFor(ctx: Ctx, userId: string, provider: LmsProvider, o: LmsForOptions = {}): Promise<LmsAdapter> {
  const common = { fetch: o.fetch ?? ctx.fetch, sleep: o.sleep, pageSize: o.pageSize };
  const mock = ctx.env.LMS_MOCK_URL?.replace(/\/$/, "");
  if (mock) {
    const token: TokenProvider = async () => MOCK_TOKENS[provider];
    return provider === "classroom"
      ? new ClassroomAdapter({ ...common, token, classroomBase: `${mock}/classroom/v1`, driveBase: `${mock}/drive/v3` })
      : new CanvasAdapter({ ...common, token, baseUrl: `${mock}/canvas` });
  }

  const r = await row(ctx, userId, provider);
  if (!r) throw new LmsNotConnected(provider);
  const itemId = r.vaultItemId!;

  if (provider === "classroom") {
    const missing = classroomMissing(r.scopes);
    if (missing.length) throw new LmsNotConnected("classroom", missing);
    let cached: string | null = null;
    const token: TokenProvider = async (opts) => {
      if (cached && !opts?.force) return cached;
      const item = await ctx.vault.get(userId, itemId, { kinds: ["user"] });
      // A forced refresh (the API said 401) refreshes even though the stored token looks fresh.
      const v = await freshOAuthValues(ctx, userId, itemId, { service: item.service, values: item.values }, { force: !!opts?.force });
      if (!v.access_token) throw new LmsNotConnected("classroom");
      cached = v.access_token;
      return cached;
    };
    return new ClassroomAdapter({ ...common, token });
  }

  const item = await ctx.vault.get(userId, itemId, { kinds: ["user"] });
  const { domain, token: pat } = item.values;
  if (!domain || !pat) throw new LmsNotConnected("canvas");
  // Personal access tokens don't refresh; a 401 surfaces as LmsError code "auth" ("reconnect Canvas").
  // The connection re-checks the address too (DNS rebinding between the guard's lookup and fetch's own).
  const f = common.fetch;
  const pinned = ((u: string, init?: RequestInit) => f(u, { ...init, dispatcher: publicOnlyDispatcher() } as RequestInit)) as typeof fetch;
  return new CanvasAdapter({ ...common, fetch: pinned, token: async () => pat, baseUrl: canvasOrigin(domain), guard: o.guard ?? canvasGuard });
}
