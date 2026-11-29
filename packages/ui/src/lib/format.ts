// Small formatting helpers (unit tested).
// Subpaths, not the barrels: this module reaches the marketing site (through the crash screen and the nav), and the
// barrels bring the whole client, the protocol schemas and zod with them.
import { stripProtocolMarkers } from "@hermes/client/markers";
import type { ConnectionDef, ConnectionState } from "@hermes/protocol";
import connectionsJson from "@hermes/protocol/connections.json";
import { uiLocale, uiText } from "./ui-text";

export function relativeTime(input: string | number | null | undefined, now = Date.now()): string {
  if (input === null || input === undefined || input === "") return uiText("time.never", "never");
  const t = typeof input === "number" ? (input < 1e12 ? input * 1000 : input) : Date.parse(input);
  if (!Number.isFinite(t)) return uiText("time.unknown", "unknown");
  const s = Math.round((now - t) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 60) return uiText("time.inFewSeconds", "in a few seconds");
    if (f < 3600) return uiText("time.inMinutes", "in {n} min", { n: Math.round(f / 60) });
    if (f < 86400) return uiText("time.inHours", "in {n} h", { n: Math.round(f / 3600) });
    return uiText("time.inDays", "in {n} d", { n: Math.round(f / 86400) });
  }
  if (s < 45) return uiText("time.justNow", "just now");
  if (s < 3600) return uiText("time.minutesAgo", "{n} min ago", { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return uiText("time.hoursAgo", "{n} h ago", { n: Math.round(s / 3600) });
  if (s < 86400 * 7) return uiText("time.daysAgo", "{n} d ago", { n: Math.round(s / 86400) });
  return new Date(t).toLocaleDateString(uiLocale(), { month: "short", day: "numeric", year: "numeric" });
}

export function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(uiLocale(), { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function connectionLabel(state: ConnectionState, account?: string | null): string {
  switch (state) {
    case "connected": return account ? uiText("connection.connectedAs", "Connected as {account}", { account }) : uiText("connection.connected", "Connected");
    case "connecting": return uiText("connection.connecting", "Connecting…");
    case "needs_attention": return uiText("connection.needsAttention", "Needs attention");
    default: return uiText("connection.notConnected", "Not connected");
  }
}

export type KeepAwake = "off" | "1h" | "8h" | "24h";
export function keepAwakeUntil(choice: KeepAwake, now = Date.now()): string | null {
  const h = { off: 0, "1h": 1, "8h": 8, "24h": 24 }[choice];
  return h ? new Date(now + h * 3600_000).toISOString() : null;
}

// Mirrors @hermes/client continuedFrom / stripRecoveryNote (activity.ts) without pulling the client barrel into the site.
const CONTINUE_OPEN = "[VIXI CONTINUE]";
const CONTINUE_CLOSE = "[/VIXI CONTINUE]";
const RECOVERY_NOTE = /^\s*\[System note:[^]*?\]\s*\n\s*\n/;

/**
 * A chat's first message as the person wrote it, for a list preview or a title. A chat continued from a full one opens
 * with the `[VIXI CONTINUE]` block (context UX-2), which is for the model: the preview is the words after it, or "Continued
 * from an earlier chat" when the server cut the preview inside the block. Upstream's restart recovery note is dropped too.
 */
export function chatPreviewText(raw: string | null | undefined): string {
  const s = (raw ?? "").trimStart();
  if (s.startsWith(CONTINUE_OPEN)) {
    const end = s.indexOf(CONTINUE_CLOSE);
    const words = end < 0 ? "" : s.slice(end + CONTINUE_CLOSE.length).trim();
    return words || uiText("chats.continued", "Continued from an earlier chat");
  }
  return RECOVERY_NOTE.test(s) && !/^\s*\[System note:\s*The following is recalled memory/.test(s) ? s.replace(RECOVERY_NOTE, "") : (raw ?? "");
}

export function sessionTitle(s: { title?: string | null; preview?: string }): string {
  // The agent's out-of-band marker is protocol, never part of a chat's name (QA-017).
  const t = stripProtocolMarkers(chatPreviewText(s.title)).trim();
  if (t) return t;
  const p = stripProtocolMarkers(chatPreviewText(s.preview)).trim();
  return p ? p.slice(0, 40) : uiText("newChat", "New chat");
}

/** Only same-origin paths may be used as a post-login redirect. */
const BROWSER_NAMES: Record<string, string> = { chrome: "Chrome", edge: "Edge", brave: "Brave", arc: "Arc", chromium: "Chromium", safari: "Safari", firefox: "Firefox" };
/** Display name for a pairing os (`chrome` → "Chrome"); unknown values are capitalised. */
export function browserName(os: string | null | undefined): string {
  const k = (os ?? "").toLowerCase();
  return BROWSER_NAMES[k] ?? (k ? k[0]!.toUpperCase() + k.slice(1) : uiText("browser", "Browser"));
}
/** Devices list label for a platform-browser device: "Chrome extension", "Edge extension", "Safari". */
export function browserDeviceLabel(os: string | null | undefined): string {
  const k = (os ?? "chrome").toLowerCase();
  return k === "safari" ? "Safari" : uiText("browserExtension", "{browser} extension", { browser: browserName(k) });
}

export function safeNext(n: string | null): string {
  // Browsers drop tabs/newlines and treat "\\" like "/" when resolving, so "/\t/evil.com" becomes "//evil.com": no control characters or backslashes at all, and it must still resolve on our own origin.
  if (!n || !n.startsWith("/") || n.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(n)) return "/app";
  try { return new URL(n, "http://safe.invalid").origin === "http://safe.invalid" ? n : "/app"; } catch { return "/app"; }
}

/** Control reports services by connection id ("telegram"); show the display name when we know it. */
export function serviceName(service: string): string {
  return (connectionsJson as ConnectionDef[]).find((c) => c.id === service)?.name ?? service;
}

/**
 * Server/protocol copy can still carry the internal product name; users always see Vixi AI (the company: plans, the
 * team) or Vixi (the assistant).
 */
export function brandCopy(s: string): string {
  return s.replace(/\bHermes (Free|Plus|Pro|team|plans?|free trial|account)\b/g, "Vixi AI $1").replace(/\bHermes['’](?!s)/g, "Vixi’s").replace(/\bHermes\b/g, "Vixi");
}
