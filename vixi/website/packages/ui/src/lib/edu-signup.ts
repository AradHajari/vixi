// Landing → sign up → chat (docs/education/ACCESS.md, "Onboarding"). The education pages link to
// /signup?for=student|teacher (schools are set up by sales: ?for=school goes to /for/schools). After signing in or
// up, the role goes on the learner profile (PATCH /edu/profile), which picks the chat's suggestions; everyone lands
// in chat.
import { eduApi } from "@hermes/client/edu";
import type { EduProfileRole } from "@hermes/protocol";
import type { HermesClient } from "@hermes/client";

/** sessionStorage key carrying the chosen role through an OAuth round trip (read by components/oauth-callback.tsx). */
export const OAUTH_EDU_ROLE_KEY = "hermes.oauth.eduRole";

/** The roles a person can pick on the sign-up form. */
export const PICKABLE_ROLES = ["student", "teacher"] as const satisfies readonly EduProfileRole[];
export type PickableRole = (typeof PICKABLE_ROLES)[number];
export const isPickableRole = (v: unknown): v is PickableRole => typeof v === "string" && (PICKABLE_ROLES as readonly string[]).includes(v);

/** Where `?for=` sends someone instead of the sign-up form (schools talk to sales), or null. */
export function forRedirect(forParam: string | null): string | null {
  return forParam?.toLowerCase() === "school" ? "/for/schools" : null;
}

/** `?for=student|teacher` → that role; anything else → none. */
export function roleFromParams(forParam: string | null): PickableRole | null {
  const f = forParam?.toLowerCase() ?? null;
  return isPickableRole(f) ? f : null;
}

/** Keeps `next` and `for` when switching between /signin and /signup. */
export function authSwitchHref(to: "/signin" | "/signup", next: string | null, role: EduProfileRole | null): string {
  const q = new URLSearchParams();
  if (next && next !== "/app") q.set("next", next);
  if (role) q.set("for", role);
  const s = q.toString();
  return s ? `${to}?${s}` : to;
}

/**
 * After a successful sign-in/up: saves the role (always on sign-up; on sign-in only if none is set yet) and returns
 * where to go: the explicit `next` if there was one, else chat. Never throws: a profile hiccup must not strand
 * someone on the sign-in page.
 */
export async function finishAuth(client: HermesClient, o: { role: EduProfileRole | null; mode: "signin" | "signup"; explicitNext: string | null; notice?: string | null }): Promise<string> {
  const role = o.role;
  if (role) {
    try {
      const edu = eduApi(client);
      if (o.mode === "signup") await edu.updateProfile({ role });
      else if (!(await edu.profile()).role) await edu.updateProfile({ role });
    } catch { /* profile is best-effort */ }
  }
  // A sign-in notice (e.g. "password_cleared": AuthResult.notice) rides to the destination once; app-root shows it and strips it.
  const notice = o.notice ?? client.lastNotice;
  client.lastNotice = null;
  return withNotice(o.explicitNext ?? "/app", notice);
}

/** `to` with `?notice=<n>` added (relative paths only; anything else is returned unchanged). */
export function withNotice(to: string, notice: string | null | undefined): string {
  if (!notice || !to.startsWith("/")) return to;
  const [path, hash = ""] = to.split("#", 2) as [string, string?];
  return `${path}${path.includes("?") ? "&" : "?"}notice=${encodeURIComponent(notice)}${hash ? `#${hash}` : ""}`;
}
