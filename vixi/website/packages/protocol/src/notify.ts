// Chat notifications (docs/NOTIFICATIONS.md): which events tell the person, and where they are switched off.
// Stored server-side in the user's settings (`settings.notify`), so every device follows the same choice. Delivery per
// device (web push, native push, desktop local notices) stays in packages/ui/src/lib/device-notify.ts; this is only the
// "should this chat tell me at all" part, shared by control (pushes) and the apps (local notices).
import { z } from "zod";

/** done = a run finished (or stopped with an error); question = a helper asks the person something; approval = a run
 *  waits for the person's OK (its own approval card, a helper's, or a computer's). */
export const NOTIFY_EVENTS = ["done", "question", "approval"] as const;
/** Device events (not chat notices): each has its own switch (default on); the chat switches (global `on`, scopes) do not apply. */
export const NOTIFY_DEVICE_EVENTS = ["devicePaired", "deviceRemoved", "computerOffline", "workMoved", "computerAttention"] as const;
export type NotifyDeviceEvent = (typeof NOTIFY_DEVICE_EVENTS)[number];
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number] | NotifyDeviceEvent;
export type NotifyScope = "workspace" | "project" | "chat";

/** Per-scope overrides: id -> on/off. A missing id inherits from the next wider scope. */
const Overrides = z.record(z.string().min(1).max(200), z.boolean());

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** Quiet hours: done / results arrive without sound; anything that needs the person (OK, question, payment, security) still alerts. */
export const NotifyQuiet = z.object({ on: z.boolean(), start: HHMM, end: HHMM, tz: z.string().max(80).nullable() });
export type NotifyQuiet = z.infer<typeof NotifyQuiet>;
const NotifyEvents = z.object({
  done: z.boolean(), question: z.boolean(), approval: z.boolean(),
  devicePaired: z.boolean().default(true), deviceRemoved: z.boolean().default(true), computerOffline: z.boolean().default(true),
  workMoved: z.boolean().default(true), computerAttention: z.boolean().default(true),
});

export const NotifyPrefs = z.object({
  /** The global switch. */
  on: z.boolean(),
  /** Which events notify at all (global only). */
  events: NotifyEvents,
  workspaces: Overrides,
  projects: Overrides,
  chats: Overrides,
  /** Lock-screen text of content notices (automation results, reminders, payments, meeting notes): "hide" = generic words. */
  previews: z.enum(["show", "hide"]).default("hide"),
  quiet: NotifyQuiet.nullable().default(null),
  /** Devices that get no alert pushes (silent clears still go). */
  mutedDevices: z.array(z.string().min(1).max(200)).max(100).default([]),
});
export type NotifyPrefs = z.infer<typeof NotifyPrefs>;
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  on: true, events: { done: true, question: true, approval: true, devicePaired: true, deviceRemoved: true, computerOffline: true, workMoved: true, computerAttention: true },
  workspaces: {}, projects: {}, chats: {}, previews: "hide", quiet: null, mutedDevices: [],
};
/** At most this many overrides per scope are kept (the oldest go first): a bounded settings row. */
export const NOTIFY_OVERRIDES_MAX = 2000;

/** One change: the global switch / an event (`scope: "global"`), or one scope's override (`on: null` = inherit again). */
export const NotifyPrefPatch = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("global"), on: z.boolean().optional(), events: z.object({ done: z.boolean(), question: z.boolean(), approval: z.boolean(),
    devicePaired: z.boolean(), deviceRemoved: z.boolean(), computerOffline: z.boolean(), workMoved: z.boolean(), computerAttention: z.boolean() }).partial().optional(),
    previews: z.enum(["show", "hide"]).optional(), quiet: NotifyQuiet.nullable().optional() }),
  z.object({ scope: z.enum(["workspace", "project", "chat"]), id: z.string().min(1).max(200), on: z.boolean().nullable() }),
  /** Mute / unmute one device (it gets no alert pushes). */
  z.object({ scope: z.literal("device"), id: z.string().min(1).max(200), muted: z.boolean() }),
]);
export type NotifyPrefPatch = z.infer<typeof NotifyPrefPatch>;

const KEY: Record<NotifyScope, "workspaces" | "projects" | "chats"> = { workspace: "workspaces", project: "projects", chat: "chats" };

/** The prefs after one change (pure; the oldest overrides drop past NOTIFY_OVERRIDES_MAX). */
export function applyNotifyPatch(prev: NotifyPrefs, p: NotifyPrefPatch): NotifyPrefs {
  if (p.scope === "global") return { ...prev, ...(p.on !== undefined ? { on: p.on } : {}), events: { ...prev.events, ...(p.events ?? {}) },
    ...(p.previews ? { previews: p.previews } : {}), ...(p.quiet !== undefined ? { quiet: p.quiet } : {}) };
  if (p.scope === "device") {
    const rest = (prev.mutedDevices ?? []).filter((d) => d !== p.id);
    return { ...prev, mutedDevices: p.muted ? [...rest, p.id].slice(-100) : rest };
  }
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
  if ((p.events as Record<string, boolean | undefined>)[event] === false) return false;
  // A device event is not a chat notice: only its own switch applies.
  return (NOTIFY_DEVICE_EVENTS as readonly string[]).includes(event) || notifyScopeOn(p, t).on;
}

/** The notify event of a push / notice kind (null: not a chat notice, the prefs do not apply). */
export function notifyEventOf(kind: string, askKind?: string | null): NotifyEvent | null {
  if (kind === "session_done" || kind === "automation_done" || kind === "automation_failed" || kind === "reminder_done" || kind === "watch_done") return "done";
  if (kind === "session_input" || kind === "node_approval") return "approval";
  if (kind === "automation_needs_input") return "question";
  if (kind === "helper_input") return askKind === "question" ? "question" : "approval";
  return DEVICE_KIND_EVENT[kind] ?? null;
}
const DEVICE_KIND_EVENT: Record<string, NotifyDeviceEvent> = {
  device_paired: "devicePaired", device_removed: "deviceRemoved", computer_offline: "computerOffline", work_moved: "workMoved", computer_attention: "computerAttention",
};

/** Kinds that still alert (sound, high priority) during quiet hours: the person is needed, or it is about their account's security. */
export const QUIET_EXEMPT_KINDS = ["session_input", "helper_input", "node_approval", "approval", "automation_needs_input", "device_paired", "device_removed",
  "computer_attention", "payment_completed", "payment_request"] as const;

/** Whether `nowMs` falls in the quiet window (start..end in its zone; a window may cross midnight). Bad zone = UTC. */
export function inQuietHours(q: NotifyQuiet | null | undefined, nowMs: number, fallbackTz?: string | null): boolean {
  if (!q?.on || q.start === q.end) return false;
  const tz = q.tz || fallbackTz || "UTC";
  let hm: string;
  try { hm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(nowMs)); }
  catch { hm = new Date(nowMs).toISOString().slice(11, 16); }
  return q.start < q.end ? hm >= q.start && hm < q.end : hm >= q.start || hm < q.end;
}
