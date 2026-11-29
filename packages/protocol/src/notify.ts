// Chat notifications (docs/NOTIFICATIONS.md): which events tell the person, and where they are switched off.
// Stored server-side in the user's settings (`settings.notify`), so every device follows the same choice. Delivery per
// device (web push, native push, desktop local notices) stays in packages/ui/src/lib/device-notify.ts; this is only the
// "should this chat tell me at all" part, shared by control (pushes) and the apps (local notices).
import { z } from "zod";

/** done = a run finished (or stopped with an error); question = a helper asks the person something; approval = a run
 *  waits for the person's OK (its own approval card, a helper's, or a computer's). */
export const NOTIFY_EVENTS = ["done", "question", "approval"] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];
export type NotifyScope = "workspace" | "project" | "chat";

/** Per-scope overrides: id -> on/off. A missing id inherits from the next wider scope. */
const Overrides = z.record(z.string().min(1).max(200), z.boolean());

export const NotifyPrefs = z.object({
  /** The global switch. */
  on: z.boolean(),
  /** Which events notify at all (global only). */
  events: z.object({ done: z.boolean(), question: z.boolean(), approval: z.boolean() }),
  workspaces: Overrides,
  projects: Overrides,
  chats: Overrides,
});
export type NotifyPrefs = z.infer<typeof NotifyPrefs>;
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = { on: true, events: { done: true, question: true, approval: true }, workspaces: {}, projects: {}, chats: {} };
/** At most this many overrides per scope are kept (the oldest go first): a bounded settings row. */
export const NOTIFY_OVERRIDES_MAX = 2000;

/** One change: the global switch / an event (`scope: "global"`), or one scope's override (`on: null` = inherit again). */
export const NotifyPrefPatch = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("global"), on: z.boolean().optional(), events: z.object({ done: z.boolean(), question: z.boolean(), approval: z.boolean() }).partial().optional() }),
  z.object({ scope: z.enum(["workspace", "project", "chat"]), id: z.string().min(1).max(200), on: z.boolean().nullable() }),
]);
export type NotifyPrefPatch = z.infer<typeof NotifyPrefPatch>;

const KEY: Record<NotifyScope, "workspaces" | "projects" | "chats"> = { workspace: "workspaces", project: "projects", chat: "chats" };

/** The prefs after one change (pure; the oldest overrides drop past NOTIFY_OVERRIDES_MAX). */
export function applyNotifyPatch(prev: NotifyPrefs, p: NotifyPrefPatch): NotifyPrefs {
  if (p.scope === "global") return { ...prev, ...(p.on !== undefined ? { on: p.on } : {}), events: { ...prev.events, ...(p.events ?? {}) } };
  const k = KEY[p.scope];
  const map = { ...prev[k] };
  delete map[p.id];
  if (p.on !== null) map[p.id] = p.on; // re-inserted last: insertion order = age
  const ids = Object.keys(map);
  for (const id of ids.slice(0, Math.max(0, ids.length - NOTIFY_OVERRIDES_MAX))) delete map[id];
  return { ...prev, [k]: map };
}

export interface NotifyTarget { sessionId?: string | null; workspaceId?: string | null; projectId?: string | null }
export type NotifySource = "chat" | "project" | "workspace" | "global";

/** Whether chats at `t` notify (any event), and which setting decided it: the most specific one set wins
 *  (chat, then project, then workspace, then the global switch). */
export function notifyScopeOn(prefs: NotifyPrefs | null | undefined, t: NotifyTarget): { on: boolean; from: NotifySource } {
  const p = prefs ?? DEFAULT_NOTIFY_PREFS;
  const pick = (m: Record<string, boolean>, id: string | null | undefined) => (id && Object.hasOwn(m, id) ? m[id] : undefined);
  const chat = pick(p.chats, t.sessionId);
  if (chat !== undefined) return { on: chat, from: "chat" };
  const project = pick(p.projects, t.projectId);
  if (project !== undefined) return { on: project, from: "project" };
  const ws = pick(p.workspaces, t.workspaceId);
  if (ws !== undefined) return { on: ws, from: "workspace" };
  return { on: p.on, from: "global" };
}

/** Whether `event` in the chat at `t` tells the person: the event type is on (global) and the most specific scope is on. */
export function notifyAllowed(prefs: NotifyPrefs | null | undefined, event: NotifyEvent, t: NotifyTarget): boolean {
  const p = prefs ?? DEFAULT_NOTIFY_PREFS;
  return p.events[event] !== false && notifyScopeOn(p, t).on;
}

/** The notify event of a push / notice kind (null: not a chat notice, the prefs do not apply). */
export function notifyEventOf(kind: string, askKind?: string | null): NotifyEvent | null {
  if (kind === "session_done") return "done";
  if (kind === "session_input" || kind === "node_approval") return "approval";
  if (kind === "helper_input") return askKind === "question" ? "question" : "approval";
  return null;
}
