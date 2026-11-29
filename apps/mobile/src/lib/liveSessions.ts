// Cross-device sessions (docs/handoffs/cross-device-contract.md): where a chat runs (its origin) and whether a run is
// live right now. Pure helpers shared by the store (list rows, WS `session.activity`) and useChat (attach, 409).
import { applySessionActivity, toChatEvent, type ApprovalRequest, type ChatEvent, type ComputerNode, type Session, type SessionActivity as ClientActivity, type SessionDeviceInfo, type SessionWorkspace } from "@hermes/client";

export type OriginKind = "cloud" | "node";
export interface SessionOrigin {
  kind: OriginKind; deviceId: string | null; name: string;
  os: "macos" | "windows" | "linux" | "ios" | "android" | "web" | null;
  online?: boolean;
}
/** Phones never host tools: every chat started here runs in the cloud. */
export const CLOUD_ORIGIN: SessionOrigin = { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null };

/** WS `events/session.activity` body. */
export interface SessionActivity {
  sessionId: string; runId: string | null; runState: string; lastSeq?: number; title?: string | null; origin?: SessionOrigin | null;
  /** Epoch ms, as control stores it; absent on older control. */
  lastActive?: number | null;
  /** The chat's computers; absent on older control. */
  devices?: SessionDeviceInfo[];
  /** Workspaces contract: null = none, absent = older control. */
  workspace?: SessionWorkspace | null;
}

const ACTIVE = new Set(["running", "waiting_for_approval"]);
export const isActiveState = (s: unknown) => typeof s === "string" && ACTIVE.has(s);

const rec = (s: Session) => s as Record<string, unknown>;
export function originOf(s: Session | null | undefined): SessionOrigin | null {
  const o = s ? rec(s).origin : null;
  if (!o || typeof o !== "object") return null;
  const v = o as Partial<SessionOrigin>;
  return v.kind === "cloud" || v.kind === "node" ? { kind: v.kind, deviceId: v.deviceId ?? null, name: v.name || (v.kind === "cloud" ? "Vixi cloud" : "Computer"), os: v.os ?? null, online: v.online } : null;
}
export const runStateOf = (s: Session | null | undefined): string | null => {
  if (!s) return null;
  const v = rec(s).run_state ?? rec(s).runState;
  return typeof v === "string" ? v : null;
};
export const runIdOf = (s: Session | null | undefined): string | null => {
  if (!s) return null;
  const v = rec(s).run_id ?? rec(s).runId;
  return typeof v === "string" && v ? v : null;
};
export const isRunning = (s: Session | null | undefined) => isActiveState(runStateOf(s));

/** "Vixi cloud" or the computer's name; `(offline)` when a computer origin is known to be offline. */
export function originLabel(o: SessionOrigin | null): string | null {
  if (!o) return null;
  return o.kind === "node" && o.online === false ? `${o.name} (offline)` : o.name;
}

/**
 * UX-DEV-6f: a chat started on the phone has the cloud as its origin even when the agent drove one of the user's computers.
 * The name of the computer the chat's tool calls used (computer_use / node_run / node_write_file / node_put_file; "Your
 * computer" when the call names none), or null when it used none. The latest call wins.
 */
export function usedNodeOf(turns: ReadonlyArray<{ steps?: ReadonlyArray<{ name: string; args: Record<string, unknown> | null }> }>): string | null {
  let used: string | null = null;
  for (const t of turns) {
    for (const c of t.steps ?? []) {
      if (c.name !== "computer_use" && !/^node_(run|write_file|put_file)$/.test(c.name)) continue;
      const n = c.args && typeof c.args.node === "string" ? c.args.node.trim() : "";
      used = n ? n.slice(0, 60) : used ?? "Your computer";
    }
  }
  return used;
}

export function isActivity(b: unknown): b is SessionActivity {
  const o = b as Partial<SessionActivity> | null;
  return !!o && typeof o === "object" && typeof o.sessionId === "string" && typeof o.runState === "string";
}

/**
 * Applies one `session.activity` frame to the list with the shared client reducer (run state, title, origin, the chat's
 * `devices`, `lastActive`, workspace). Also says whether the row was unknown here (a chat started on another device: it
 * is added on top and the caller refetches the list for its preview) and whether a run just ended.
 */
export function applyActivity(list: Session[], a: SessionActivity, now = Date.now()): { sessions: Session[]; unknown: boolean; ended: boolean } {
  const cur = list.find((s) => s.id === a.sessionId);
  const was = isRunning(cur);
  // A frame's origin without `online` keeps the flag this list already knows.
  const online = a.origin && a.origin.online === undefined ? originOf(cur)?.online : undefined;
  const frame = { ...a, lastSeq: a.lastSeq ?? 0, ...(a.origin && online !== undefined ? { origin: { ...a.origin, online } } : {}) } as ClientActivity;
  return { sessions: applySessionActivity(list, frame, now), unknown: !cur, ended: was && !isActiveState(a.runState) };
}

/** WS `events/device.presence` body (Contract C): a computer or phone came online / went offline. */
export interface DevicePresence { deviceId: string; online: boolean; at?: string }
export function isDevicePresence(b: unknown): b is DevicePresence {
  const o = b as Partial<DevicePresence> | null;
  return !!o && typeof o === "object" && typeof o.deviceId === "string" && typeof o.online === "boolean";
}
/** The sessions with that device's online flag set on their origin and device chips (same list when nothing changed). */
export function applyPresenceToSessions(list: Session[], p: DevicePresence): Session[] {
  let changed = false;
  const next = list.map((s) => {
    const o = originOf(s);
    const hitOrigin = o?.kind === "node" && o.deviceId === p.deviceId && o.online !== p.online;
    const hitDevice = Array.isArray(s.devices) && s.devices.some((d) => d.id === p.deviceId && d.online !== p.online);
    if (!hitOrigin && !hitDevice) return s;
    changed = true;
    return {
      ...s,
      ...(hitOrigin ? { origin: { ...(rec(s).origin as object), online: p.online } as Session["origin"] } : {}),
      ...(hitDevice ? { devices: s.devices!.map((d) => (d.id === p.deviceId ? { ...d, online: p.online } : d)) } : {}),
    };
  });
  return changed ? next : list;
}
/** The computers with that device's online flag set (same list when nothing changed; null stays null). */
export function applyPresenceToComputers(list: ComputerNode[] | null, p: DevicePresence): ComputerNode[] | null {
  if (!list || !list.some((c) => (c.id === p.deviceId || c.node_id === p.deviceId) && c.online !== p.online)) return list;
  return list.map((c) => (c.id === p.deviceId || c.node_id === p.deviceId ? { ...c, online: p.online, ...(p.at ? { last_seen: p.at } : {}) } : c));
}

/** The run id a 409 `run_active` carries (client puts it in the error; older shapes keep the raw body). */
export function runActiveId(e: unknown): string | null | undefined {
  const x = e as { code?: string; runId?: unknown; details?: { runId?: unknown; run_id?: unknown }; body?: Record<string, unknown> } | null;
  if (!x || x.code !== "run_active") return undefined;
  const err = (x.body?.error ?? {}) as Record<string, unknown>;
  const v = x.runId ?? x.details?.runId ?? x.details?.run_id ?? x.body?.run_id ?? x.body?.runId ?? err.run_id;
  return typeof v === "string" && v ? v : null;
}

/** The run an attached event belongs to (`run_id` is stamped on every journaled event). */
export const eventRunId = (raw: unknown): string | null => {
  const v = raw && typeof raw === "object" ? (raw as { run_id?: unknown }).run_id : undefined;
  return typeof v === "string" && v ? v : null;
};
export const isTerminalEvent = (type: string) => type === "run.completed" || type === "run.failed" || type === "run.cancelled";

/** A `pendingApprovals[]` entry from session state as a chat event: the raw `approval.request` payload, or an already parsed request. */
export function pendingApprovalEvent(p: unknown): ChatEvent {
  const o = p as Partial<ApprovalRequest> | null;
  if (o && typeof o === "object" && typeof o.runId === "string" && Array.isArray(o.choices)) return { type: "approval.request", approval: o as ApprovalRequest, raw: p };
  return toChatEvent({ event: "approval.request", data: JSON.stringify(p ?? {}) });
}
