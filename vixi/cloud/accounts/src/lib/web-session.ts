import { randomBytes } from "node:crypto";
import { isNotNull, lt, or } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { webSessionCode } from "@/db/schema/app";
import { agentUrl, parseAgentsOrigin } from "./agent-url";
import { ApiError, type ApiUser } from "./api";
import { getInstanceForUser } from "./instances";
import { hashCode, WEB_SESSION_PATH, WEB_SESSION_TTL_MS } from "./web-session-code";

/**
 * `POST /api/me/web-session`: the mobile app holds OAuth tokens, but its WebView has no browser
 * session, so an agent's own OIDC sign-in would ask again. The app trades its access token for a
 * one-time link on the accounts host; opening it sets the session cookie and goes on to `next`.
 *
 * - Bearer only: a cookie session already is a browser session, and a link minted from a cookie
 *   would turn any CSRF into a session transfer.
 * - `next` must be the accounts host or the caller's own agent host, exactly (no open redirect).
 * - The code is 256 bits, stored only as a hash, valid for 60 seconds, bound to the token's user,
 *   and consumed with one conditional UPDATE, so a replay or a race finds nothing.
 */

function baseOrigin(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
}

/**
 * The normalized `next` URL, or an ApiError. Allowed: an absolute URL whose origin is exactly the
 * accounts origin or the caller's agent origin (scheme, host and port), https unless the deployment
 * itself is configured with http (tests), with no credentials and no fragment.
 */
const bad = (why: string) => new ApiError(400, "invalid_next", `next ${why}.`);

export async function validateNext(next: string, userId: string, db: Db = getDb()): Promise<string> {
  if (next.length > 2048) throw bad("is too long");
  let url: URL;
  try {
    url = new URL(next);
  } catch {
    throw bad("must be an absolute URL");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && baseOrigin().startsWith("http:"))) throw bad("must use https");
  if (url.username || url.password) throw bad("must not carry credentials");
  if (next.includes("\\")) throw bad("must not contain backslashes");
  url.hash = "";
  const allowed = new Set([baseOrigin()]);
  const inst = await getInstanceForUser(userId, db);
  if (inst && inst.status !== "deleting") {
    allowed.add(new URL(agentUrl(inst.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? ""))).origin);
  }
  if (!allowed.has(url.origin)) throw bad("must be on the Vixi accounts host or your own agent");
  return url.toString();
}

export async function createWebSession(u: ApiUser, next: string, db: Db = getDb()): Promise<{ url: string; expiresAt: Date }> {
  if (u.via !== "bearer") throw new ApiError(401, "bearer_required", "Use an access token from the Vixi app.");
  if (!u.emailVerified) throw new ApiError(403, "email_unverified", "Verify your email address first.");
  const target = await validateNext(next, u.id, db);
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + WEB_SESSION_TTL_MS);
  // Housekeeping: codes are worthless once expired or used.
  await db.delete(webSessionCode).where(or(lt(webSessionCode.expiresAt, new Date(Date.now() - 3_600_000)), isNotNull(webSessionCode.usedAt)));
  await db.insert(webSessionCode).values({ codeHash: hashCode(code), userId: u.id, next: target, expiresAt });
  const url = new URL(WEB_SESSION_PATH, baseOrigin());
  url.searchParams.set("code", code);
  return { url: url.toString(), expiresAt };
}
