// Chat notifications (docs/NOTIFICATIONS.md): whether one chat's notice may go out at all (the person's settings: the
// global switch, the event type, and the workspace / project / chat overrides; the most specific one set wins), and to
// which devices (the one the person is at, when they are at one).
import { notifyAllowed, notifyEventOf } from "@hermes/protocol";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { devices } from "../db/schema";
import { projectChats } from "../db/project-schema";
import { workspaceSessions } from "../db/workspace-schema";
import { CHANNEL_PREFIX } from "../lib/events";
import { notifyPrefs } from "./settings";

/** The chat's workspace and project (either may be null). */
export async function chatScopes(ctx: Pick<Ctx, "db">, userId: string, sessionId: string): Promise<{ workspaceId: string | null; projectId: string | null }> {
  const [[w], [p]] = await Promise.all([
    ctx.db.select({ id: workspaceSessions.workspaceId }).from(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, sessionId))).limit(1),
    ctx.db.select({ id: projectChats.projectId }).from(projectChats).where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, sessionId))).limit(1),
  ]);
  return { workspaceId: w?.id ?? null, projectId: p?.id ?? null };
}

/**
 * Whether a push of `kind` about `sessionId` may go out under the person's notification settings. Kinds that are not
 * chat notices (reminders, payments, work approvals...) are never filtered here. Trouble reading = allowed.
 */
export async function chatNoticeAllowed(ctx: Pick<Ctx, "db" | "log">, userId: string, sessionId: string | null, kind: string, askKind?: string | null): Promise<boolean> {
  const event = notifyEventOf(kind, askKind);
  if (!event) return true;
  try {
    const prefs = await notifyPrefs(ctx.db, userId);
    // Nothing chat-specific is set and the global answer is known: no lookup of the chat's scopes.
    const scoped = Object.keys(prefs.workspaces).length + Object.keys(prefs.projects).length > 0;
    const scopes = sessionId && scoped ? await chatScopes(ctx, userId, sessionId) : { workspaceId: null, projectId: null };
    return notifyAllowed(prefs, event, { sessionId, ...scopes });
  } catch (err) {
    ctx.log.warn({ err: String(err) }, "notify prefs unreadable: notice allowed");
    return true;
  }
}

/**
 * The devices the person is at right now: a focused window with a chat open (contract D `viewing` keys, 90 s). When there
 * are any, a chat notice goes to those only, so the phone in a pocket does not buzz while the person works at the
 * computer. None (or Redis trouble) = every device.
 */
export async function attendedDevices(ctx: Pick<Ctx, "db" | "redis" | "log">, userId: string): Promise<string[]> {
  try {
    const ids = (await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))).map((d) => d.id);
    if (!ids.length) return [];
    const v = await ctx.redis.mget(...ids.map((id) => `${CHANNEL_PREFIX}:viewing:${userId}:${id}`));
    return ids.filter((_, i) => !!v[i]);
  } catch (err) { ctx.log.warn({ err: String(err) }, "attended devices lookup failed"); return []; }
}

/** session id -> project id for the chats of these projects (at most 2000). */
export async function projectChatsOf(ctx: Pick<Ctx, "db">, userId: string, projectIds: string[]): Promise<Record<string, string>> {
  const ids = projectIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return {};
  const rows = await ctx.db.select({ sid: projectChats.sessionId, pid: projectChats.projectId }).from(projectChats)
    .where(and(eq(projectChats.userId, userId), inArray(projectChats.projectId, ids))).limit(2000);
  return Object.fromEntries(rows.map((r) => [r.sid, r.pid]));
}
