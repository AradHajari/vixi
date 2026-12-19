import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { auditEvent } from "@/db/schema/app";
import { ApiError } from "../api";
import { getAuth } from "../auth";
import { getSession } from "../session";

/**
 * Who may use the admin console: a signed-in account with a verified email listed, exactly, in
 * VIXI_ADMIN_EMAILS (comma-separated; empty means nobody). Everyone else gets a plain 404, so the
 * console's existence is not advertised.
 */

export interface Admin {
  id: string;
  email: string;
  name: string;
}

export function adminEmails(raw = process.env.VIXI_ADMIN_EMAILS): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes("@")),
  );
}

export function isAdmin(u: { email: string; emailVerified: boolean } | null | undefined): boolean {
  return Boolean(u && u.emailVerified && adminEmails().has(u.email.trim().toLowerCase()));
}

/** For admin pages: signed out goes to sign-in (and back); signed in but not an admin is a 404. */
export async function requireAdminPage(returnTo: string): Promise<Admin> {
  const session = await getSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  if (!isAdmin(session.user)) notFound();
  return { id: session.user.id, email: session.user.email, name: session.user.name };
}

/** For admin API routes: session cookie only (no bearer tokens), 404 for anyone else. */
export async function requireAdminApi(req: Request): Promise<Admin> {
  const session = await getAuth().api.getSession({ headers: req.headers });
  if (!session || !isAdmin(session.user)) throw new ApiError(404, "not_found", "Not found.");
  return { id: session.user.id, email: session.user.email, name: session.user.name };
}

/**
 * Mutations must come from the console itself: the browser's Origin (or, without one, its
 * Sec-Fetch-Site) must be this site. Blocks cross-site form posts riding on the session cookie.
 */
export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  const own = new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
  if (origin ? origin === own : req.headers.get("sec-fetch-site") === "same-origin") return;
  throw new ApiError(403, "cross_origin", "This action must come from the admin console.");
}

/** Record an admin action against the account it concerns. */
export async function auditAdmin(
  admin: Admin,
  action: string,
  subjectUserId: string | null,
  data: Record<string, unknown> = {},
): Promise<void> {
  await getDb()
    .insert(auditEvent)
    .values({ userId: subjectUserId, action, data: { ...data, adminId: admin.id, adminEmail: admin.email } });
}
