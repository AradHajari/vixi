// App pages that talk only to the control plane: they must open (and Sign out / Delete account stay reachable) while the
// instance is asleep, waking or at capacity, instead of sitting behind the "Waking Vixi" gate.
const PREFIXES = ["/app/billing", "/app/work", "/app/learn", "/app/settings", "/app/devices", "/app/payments", "/app/calendar", "/app/automations"];

// Pages that read the instance: the chat and its siblings. An unknown /app URL is in neither list, so it renders the
// not-found page instead of "You're in line" (QA-145).
const INSTANCE_PAGES = ["/app/activity", "/app/connections", "/app/files", "/app/memory", "/app/w"];

export const needsInstance = (pathname: string | null | undefined): boolean => {
  if (pathname == null) return true;
  const path = pathname.split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  if (path === "/app") return true;
  if (PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return false;
  return INSTANCE_PAGES.some((p) => path === p || (p === "/app/w" && path.startsWith("/app/w/")));
};

export type GateMode = "full" | "inline" | "none";
type GateStatus = "provisioning" | "asleep" | "waking" | "running" | "draining" | "error" | (string & {});

/**
 * How the app covers a page while Vixi is not running:
 * - "none": running, or a control-plane page;
 * - "full": the full-screen gate (first start with its setup steps, the error/Retry screen, and instance pages with
 *   nothing to type into: connections, activity, memory);
 * - "inline": the chat while Vixi sleeps or wakes. You can type and send at once (the edge holds the request and wakes
 *   Vixi), so the wake overlaps with typing instead of coming before it.
 * `firstStart`: the account was never up (no wokeAt and no lastActiveAt), shown as "Creating your Vixi…".
 */
export function instanceGate(pathname: string | null | undefined, status: GateStatus, firstStart: boolean): GateMode {
  if (status === "running" || !needsInstance(pathname)) return "none";
  if (status === "error" || status === "provisioning" || firstStart) return "full";
  const chat = (pathname ?? "").split(/[?#]/, 1)[0] === "/app";
  return chat && (status === "asleep" || status === "draining" || status === "waking") ? "inline" : "full";
}
