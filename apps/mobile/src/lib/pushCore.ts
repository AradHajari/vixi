// Pure logic for chat push notices (no React Native imports, unit tested in pushCore.test.ts).
// Control pushes kind "session_done" (a chat finished), "session_input" (a chat needs you) and "reminder_done" (a
// reminder or scheduled job ran; its chat is a cron session) with data {url: "/app?s=<sessionId>", kind, sessionId,
// runId?} to every device that registered a push token. Tapping any of them opens that chat.

export const SESSION_NOTICE_KINDS = ["session_done", "session_input", "reminder_done"] as const;
export type SessionNoticeKind = (typeof SESSION_NOTICE_KINDS)[number];

/** Android channels: chats that need you go on the high-importance channel (same one as approvals). */
// Calendar/automation pushes (docs/TIME.md §7.6): "event_reminder" and "todo_due" go on the reminders channel (control
// sends channelId "reminders" + categoryId from lib/time/core.ts categoryFor), "automation_run" on the default one.
export const ANDROID_CHANNELS = { default: "default", approvals: "approvals", reminders: "reminders" } as const;
export const TIME_PUSH_KINDS = ["automation_run", "event_reminder", "todo_due"] as const;
export const channelFor = (kind: string): string =>
  kind === "session_input" || kind === "approval" ? ANDROID_CHANNELS.approvals : kind === "event_reminder" || kind === "todo_due" ? ANDROID_CHANNELS.reminders : ANDROID_CHANNELS.default;

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The session id in a notice url: `/app?s=<id>` (also full https urls, and `/app/session/<id>` / `/session/<id>`). */
export function sessionIdFromUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  let u: URL;
  try { u = new URL(url, "https://app.invalid"); } catch { return null; }
  const s = u.searchParams.get("s");
  if (s && SESSION_ID.test(s)) return s;
  const m = /\/session\/([^/?#]+)/.exec(u.pathname);
  return m && SESSION_ID.test(m[1]!) ? m[1]! : null;
}

export interface SessionNotice { kind: SessionNoticeKind; sessionId: string }

/** A session_done / session_input / reminder_done notice from its data payload, or null for anything else. */
export function sessionNotice(data: unknown): SessionNotice | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const kind = d.kind;
  if (typeof kind !== "string" || !(SESSION_NOTICE_KINDS as readonly string[]).includes(kind)) return null;
  const sessionId = sessionIdFromUrl(d.url) ?? (typeof d.sessionId === "string" && SESSION_ID.test(d.sessionId) ? d.sessionId : null);
  return sessionId ? { kind: kind as SessionNoticeKind, sessionId } : null;
}

/** In-app route for a tapped notice. */
export const routeForNotice = (n: SessionNotice) => `/session/${encodeURIComponent(n.sessionId)}`;

/**
 * Foreground decision: a chat notice is hidden only when the app is in front AND that same chat is open
 * (the person is already looking at it). Everything else (other chats, other kinds, local alerts) shows.
 */
export function shouldShowForeground(data: unknown, view: { active: boolean; openSessionId: string | null }): boolean {
  const n = sessionNotice(data);
  if (!n) return true;
  return !(view.active && view.openSessionId === n.sessionId);
}

/** Chat push can work in this build: Android, or an iOS build with the aps-environment entitlement (iOS QA r2). */
export function pushPossible(os: string, iosPush: boolean): boolean {
  return os === "android" || (os === "ios" && iosPush);
}
