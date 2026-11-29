export type ErrorCode =
  | "unauthorized" | "forbidden" | "not_found" | "invalid" | "conflict" | "rate_limited"
  | "instance_asleep" | "instance_unavailable" | "not_configured" | "upstream_error"
  | "over_cap" | "over_mandate" | "reauth_required" | "device_scope" | "update_required" | "client_update_required" | "payment_failed"
  | "upgrade_required" | "trial_unavailable" | "card_required"
  // In-app purchases: the plan already comes from another store / a Stripe-only action on a store plan.
  | "already_subscribed" | "store_managed"
  // not_verified also carries details.reason "dns_txt_missing" for domain verification; clients localise by it.
  | "no_route" | "not_verified" | "verification_unavailable" | "refund_by_merchant"
  | "expired" | "too_large" | "contains_secret" | "engine_not_connected"
  // Public file links (services/file-links.ts).
  | "revoked" | "too_many_links" | "school_invite_only"
  | "not_linked" | "not_in_lms" | "sync_running" | "lms_not_connected" | "lms_missing_scopes" | "lms_passback_not_allowed"
  | "sso_required" | "policy_locked"
  // Teammate email refused by the server-side policy check (E3.2 send_email).
  | "policy_denied" | "approval_required" | "proposed"
  // Classes and school orgs outside a school (Vixi AI for schools is sales-provisioned).
  | "schools_only"
  // Calendar writes without the provider's write tier (services/calendar): details {connection, access} drive the Allow card.
  | "needs_access"
  // Workspaces (docs/handoffs/workspaces-contract.md A): 200-per-user cap, stale brief write, agent moving a chat the user placed.
  | "limit" | "version_conflict" | "user_choice"
  // Self-hosted servers (routes/self-hosted.ts): first-run setup, and sign-ups the owner has closed.
  | "setup_complete" | "bad_setup_token" | "registration_closed"
  // Renaming a device to a name another of the person's active devices already has.
  | "name_taken"
  // On-device runner (routes/runner.ts).
  | "runner_superseded" | "runner_other" | "runner_preparing" | "runner_update" | "runner_import_pending" | "busy"
  | "runner_standby" | "runner_handoff" | "not_eligible";

export class HttpError extends Error {
  /** `details` is sent as `error.details` (e.g. partial results next to a 409). */
  constructor(public status: number, public code: ErrorCode, message: string, public details?: Record<string, unknown>) { super(message); }
}

export const unauthorized = (m = "Not signed in") => new HttpError(401, "unauthorized", m);
export const forbidden = (m = "Not allowed") => new HttpError(403, "forbidden", m);
export const notFound = (m = "Not found") => new HttpError(404, "not_found", m);
export const invalid = (m = "Invalid request") => new HttpError(400, "invalid", m);
/** A client too old to bind its sign-in to its device key (security review H1). HTTP 426; apps and the web show "update Vixi AI". */
export const CLIENT_UPDATE_MESSAGE = "Please update Vixi AI to sign in.";
export const clientUpdateRequired = () => new HttpError(426, "client_update_required", CLIENT_UPDATE_MESSAGE);
/** SAML IdP-initiated sign-in has no device that started it, so it is never honored (docs/handoffs/security-review.md). */
export const IDP_INITIATED_MESSAGE = "Start sign-in from the Vixi AI app or website.";
export const conflict = (m = "Conflict") => new HttpError(409, "conflict", m);
/** Classes, join codes and school orgs are Vixi AI for schools. No price and no "buy on the web": iOS-safe copy. */
export const SCHOOLS_ONLY_MESSAGE = "Classes are part of Vixi AI for schools. Contact our team to set one up for your school.";
export const schoolsOnly = () => new HttpError(403, "schools_only", SCHOOLS_ONLY_MESSAGE, { contactPath: "/for/schools" });
export const notConfigured = (m: string) => new HttpError(501, "not_configured", m);
export const upstream = (m: string) => new HttpError(502, "upstream_error", m);
/** Backpressure: the worker is full, so refuse cleanly (429 + Retry-After) rather than start an instance that would OOM the host. */
export const atCapacity = (retryAfterSec = 30, extra?: Record<string, unknown>) => new HttpError(429, "instance_unavailable", "Vixi AI is busy right now. You're in line and will be let in as soon as a spot opens up.", { retryAfterSec, reason: "capacity", ...extra });
export const isCapacity = (e: unknown): e is HttpError => e instanceof HttpError && e.details?.reason === "capacity";
