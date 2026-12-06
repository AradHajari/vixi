import { eq } from "drizzle-orm";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { getDb } from "@/db";
import { user } from "@/db/schema/auth";
import { AUTH_BASE_PATH, getAuth } from "./auth";
import { getInstanceByToken, type Instance } from "./instances";
import { logger } from "./logger";
import { verifyOpaqueAccessToken } from "./oauth-tokens";

/** Shared helpers for the Vixi API route handlers. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function json<T>(body: T, init: ResponseInit = {}): NextResponse {
  return NextResponse.json(body, {
    ...init,
    headers: { "Cache-Control": "no-store", ...(init.headers as Record<string, string> | undefined) },
  });
}

export function errorResponse(err: unknown): NextResponse {
  if (err instanceof ApiError) {
    return json({ error: err.code, message: err.message }, { status: err.status, headers: err.headers });
  }
  logger.error({ err }, "unhandled API error");
  return json({ error: "internal", message: "Something went wrong on our side. Try again in a moment." }, { status: 500 });
}

/** Wrap a handler so thrown ApiErrors become JSON responses. */
export function handler<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export async function parseBody<S extends z.ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "The request body must be JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ApiError(400, "invalid_request", first ? `${first.path.join(".") || "body"}: ${first.message}` : "Invalid request.");
  }
  return parsed.data;
}

export interface ApiUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  createdAt: Date;
  via: "session" | "bearer";
}

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m?.[1] ?? null;
}

/** The audience a desktop/mobile access token must carry to call the Vixi API. */
export function vixiApiAudience(): string {
  return `${new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin}/api`;
}

let jwksCache: { at: number; set: ReturnType<typeof createLocalJWKSet> } | undefined;

async function localJwks(): Promise<ReturnType<typeof createLocalJWKSet>> {
  if (!jwksCache || Date.now() - jwksCache.at > 5 * 60 * 1000) {
    const keys = (await getAuth().api.getJwks()) as unknown as JSONWebKeySet;
    jwksCache = { at: Date.now(), set: createLocalJWKSet(keys) };
  }
  return jwksCache.set;
}

export function issuerUrl(): string {
  return `${new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin}${AUTH_BASE_PATH}`;
}

/** Verify an OAuth access token (JWT) minted by our issuer for the Vixi API audience. */
export async function verifyAccessToken(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, await localJwks(), {
      issuer: issuerUrl(),
      audience: vixiApiAudience(),
      clockTolerance: 30,
    });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/** The signed-in user from the session cookie or a Bearer access token; 401 otherwise. */
export async function requireUser(req: Request): Promise<ApiUser> {
  const token = bearer(req);
  if (token && !token.startsWith("vxi_")) {
    // A JWT for the Vixi API audience (desktop), else an opaque token from an allowed client (mobile).
    const sub = token.split(".").length === 3 ? await verifyAccessToken(token) : await verifyOpaqueAccessToken(token);
    if (!sub) throw new ApiError(401, "unauthorized", "The access token is invalid or expired.");
    const rows = await getDb().select().from(user).where(eq(user.id, sub)).limit(1);
    const u = rows[0];
    if (!u) throw new ApiError(401, "unauthorized", "The account no longer exists.");
    return { id: u.id, email: u.email, name: u.name, emailVerified: u.emailVerified, createdAt: u.createdAt, via: "bearer" };
  }
  const session = await getAuth().api.getSession({ headers: req.headers });
  if (!session) throw new ApiError(401, "unauthorized", "Sign in to continue.");
  const u = session.user;
  return { id: u.id, email: u.email, name: u.name, emailVerified: u.emailVerified, createdAt: u.createdAt, via: "session" };
}

/** The calling agent instance, from its `Bearer vxi_…` instance token; 401 otherwise. */
export async function requireInstance(req: Request): Promise<Instance> {
  const token = bearer(req);
  if (!token) throw new ApiError(401, "unauthorized", "Missing instance token.");
  const inst = await getInstanceByToken(token);
  if (!inst) throw new ApiError(401, "unauthorized", "Unknown instance token.");
  return inst;
}
