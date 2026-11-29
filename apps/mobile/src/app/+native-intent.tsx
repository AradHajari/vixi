// Incoming links (and, once G-16 lands, push payload URLs) → in-app routes. Expo Router calls this before routing.
// vixi://chat?q=… opens Home with the composer pre-filled (never sends); tavix://ask?text=… does too; tavix://pair?code=…
// opens the Mac pairing confirm; tavix://work/approvals/:id, https://<web>/app/work/join?token=… land in the Work tab.
// https://<web>/app/connections?connect=<id> (a Connect link) opens the Connections tab with that card highlighted.
import { appPathFor, isAppScheme } from "@/lib/deepLink";
import { connectPathFor } from "@/lib/connections";

/** First path part of the real routes a custom-scheme link may name as-is. A new route that links should reach goes here. */
export const PASS_THROUGH = new Set(["auth", "scan", "session", "c", "connections", "inbox", "sessions", "settings", "work", "computers", "activity", "billing", "payments", "creating", "knows", "learn", "places", "sign-in", "shopify", "calendar", "automations", "calendar-settings", "w"]);

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const mapped = appPathFor(path) ?? connectPathFor(path);
    if (mapped) return mapped;
    if (isAppScheme(path)) {
      const host = /^[a-z]+:\/{0,3}([^/?#]*)/i.exec(path.trim())?.[1]?.toLowerCase() ?? "";
      // Unknown host: Home, never Expo's not-found screen from outside the app.
      return PASS_THROUGH.has(host) ? path : "/";
    }
    return path;
  } catch {
    return path;
  }
}
