// Realtime wire shared by control, the edge and every client: account events on the edge socket (`{ch:"events", kind,
// body}`), device presence, in-band re-auth, the hands JSON-RPC names, close codes and the limits both sides must agree on.
// One place, so control, edge and clients stop declaring these separately.
import { z } from "zod";

// ───────────────────────────── Limits ─────────────────────────────
/** Largest client -> edge WebSocket frame (the edge's `maxPayload`); a larger frame closes the socket (1009). */
export const CLIENT_FRAME_MAX_BYTES = 1024 * 1024;
/** Frames per second a client may send on one socket. The edge closes (1008) above its own, slightly higher, limit. */
export const CLIENT_MSG_PER_SEC = 40;
/** The edge's default enforcement limit (SOCKET_MSG_PER_SEC); kept above CLIENT_MSG_PER_SEC so a compliant client never trips it. */
export const EDGE_SOCKET_MSG_PER_SEC = 50;
/** Contract B: how long a node's running tool calls are held across a disconnect. */
export const RECONNECT_GRACE_S = 45;

// ───────────────────────────── Close codes ─────────────────────────────
/** WebSocket close codes of the edge (`/v1/connect` client sockets and `/v1/tunnel`). */
export const EDGE_CLOSE = {
  /** Tunnel only: a newer tunnel of the same instance replaced this one. */
  replaced: 4001,
  /** Tunnel only: the instance is going to sleep. */
  sleeping: 4002,
  /** The device was revoked (signed out or removed): do not reconnect, the tokens are dead. */
  revoked: 4003,
  /** The access token of the socket expired without an in-band `auth` refresh: reconnect with a fresh token. */
  tokenExpired: 4004,
  /** Sent more than the per-socket frame rate. */
  rateLimited: 1008,
} as const;
export type EdgeCloseCode = (typeof EDGE_CLOSE)[keyof typeof EDGE_CLOSE];

// ───────────────────────────── Hands (JSON-RPC 2.0 inside `{ch:"hands", kind:"rpc", body}`) ─────────────────────────────
export const HANDS_METHODS = [
  // node -> instance
  "node.register", "node.heartbeat", "node.info", "node.status", "node.attention", "node.stop",
  "tool.stream", "tool.result", "approval.request", "approval.cancel", "policy.get",
  // instance -> node
  "node.ping", "tool.invoke", "tool.cancel", "approval.resolve", "coder.detect",
  // edge -> instance (about a device)
  "device.offline", "node.revoked",
] as const;
export type HandsMethod = (typeof HANDS_METHODS)[number];
/** JSON-RPC error codes the edge itself answers a hands request with. */
export const HANDS_ERROR = {
  /** device -> instance: no tunnel (the instance is asleep or waking). `message: "instance_unavailable"`. */
  instanceUnavailable: -32003,
  /** instance -> device: the device has no socket. `message: "device_offline"`, `data: {deviceId}`. */
  deviceOffline: -32004,
} as const;
export type HandsErrorCode = (typeof HANDS_ERROR)[keyof typeof HANDS_ERROR];

// ───────────────────────────── Client -> edge frames ─────────────────────────────
/** Contract A: `{ch:"auth", kind:"token", body}`; the edge answers `{ch:"auth", kind:"ok", body:{exp}}` or `kind:"error"`. */
export const AuthTokenBody = z.object({ token: z.string().min(10).max(8192) });
export type AuthTokenBody = z.infer<typeof AuthTokenBody>;
export interface AuthOkBody { exp: number }
export interface AuthErrorBody { code: "invalid" }
/** Contract D: body of `{ch:"presence", kind:"foreground"}`. `viewing` = the chat on screen (null/absent = none). */
export const ForegroundBody = z.object({ foreground: z.boolean().catch(false), viewing: z.string().min(1).max(200).nullable().optional().catch(undefined) });
export type ForegroundBody = z.infer<typeof ForegroundBody>;
/** How often a foreground client repeats its foreground frame, and how long control believes a `viewing` claim. */
export const VIEWING_REPEAT_S = 60;
export const VIEWING_TTL_S = 90;

// ───────────────────────────── Device presence (contract C) ─────────────────────────────
/** A device's last socket must stay closed this long before it is announced offline (a reconnect does not flap). */
export const PRESENCE_OFFLINE_DEBOUNCE_MS = 5_000;
/** TTL of the edge's `<prefix>:online:<deviceId>` key; refreshed by the 4-minute seen beat. */
export const PRESENCE_ONLINE_TTL_S = 6 * 60;
/** Redis key the edge keeps while a device has a socket. */
export const presenceOnlineKey = (prefix: string, deviceId: string) => `${prefix}:online:${deviceId}`;
/**
 * Marker the edge writes with the same TTL while it maintains online keys at all. Control trusts the per-device keys only
 * while this exists; without it (an older edge, or an edge with no Redis) it falls back to the last_seen window.
 */
export const presenceEdgeMarkerKey = (prefix: string) => `${prefix}:online:_edge`;
export const DevicePresenceEvent = z.object({ deviceId: z.string(), online: z.boolean(), at: z.string() });
export type DevicePresenceEvent = z.infer<typeof DevicePresenceEvent>;
/** Extra field of the first `{ch:"presence", kind:"instance"}` frame on a socket: the id the edge logs this connection under. */
export interface PresenceConnInfo { connId?: string }

// ───────────────────────────── Chat sessions ─────────────────────────────
export const SessionOriginOs = z.enum(["macos", "windows", "linux", "ios", "android", "web"]);
export type SessionOriginOs = z.infer<typeof SessionOriginOs>;
/** Where a chat started: the cloud, or one of the person's computers (a node). */
export const SessionOrigin = z.object({
  kind: z.enum(["cloud", "node"]),
  deviceId: z.string().uuid().nullable(),
  name: z.string().trim().min(1).max(120),
  os: SessionOriginOs.nullable(),
});
export type SessionOrigin = z.infer<typeof SessionOrigin>;
export const SessionRunState = z.enum(["idle", "running", "waiting_for_approval", "completed", "failed", "cancelled"]);
export type SessionRunState = z.infer<typeof SessionRunState>;
/** A chat's device as clients see it (the reported row joined with the person's devices; revoked / unknown are dropped). */
export const SessionDeviceInfo = z.object({
  id: z.string(),
  name: z.string(),
  os: z.string().nullable(),
  online: z.boolean(),
  state: z.enum(["connected", "disconnected"]),
  isDefault: z.boolean(),
  lastUsedAt: z.number().nullable(),
});
export type SessionDeviceInfo = z.infer<typeof SessionDeviceInfo>;

// ───────────────────────────── Account events ─────────────────────────────
/** Every `kind` control publishes as `{ch:"events", kind, body}` (plus `device.presence`, which the edge sends itself). */
export const ACCOUNT_EVENT_KINDS = [
  "credential_request", "payment", "payment_method", "approval", "run_done", "connection", "billing", "edu", "capture",
  "node_approval", "reminder_done", "session.activity", "session.deleted", "session.approval_mode", "session.steered",
  "shopify_approval", "shopify_store", "shopify_agent", "shopify_coding_task", "shopify_change", "account_export",
  "calendar.changed", "todo.changed", "automation.changed", "automation.run", "agent.changed",
  "workspace.updated", "workspace.deleted", "session.workspace", "workspace.suggestion",
  "device.presence",
  "swarm.ask", "swarm.ask.done", "swarm.event",
  "settings.notify",
  "runner.placement",
] as const;
export type AccountEventKind = (typeof ACCOUNT_EVENT_KINDS)[number];
/** The kinds control itself publishes (`device.presence` and `swarm.event` come from the edge). */
export type ControlEventKind = Exclude<AccountEventKind, "device.presence" | "swarm.event">;

export const SessionActivityEvent = z.object({
  sessionId: z.string(),
  runId: z.string().nullable(),
  runState: SessionRunState,
  lastSeq: z.number(),
  title: z.string().nullable(),
  origin: SessionOrigin,
  lastActive: z.number(),
  devices: z.array(SessionDeviceInfo),
  /** Workspaces contract A (shape owned by the workspaces module). */
  workspace: z.unknown().nullable().optional(),
  /** The chat is an agent's (or a background task's) own run (docs/AGENTS.md): shown under Agents / Tasks, not in the chat list. */
  background: z.boolean().optional(),
});
export type SessionActivityEvent = z.infer<typeof SessionActivityEvent>;
export const SessionDeletedEvent = z.object({ sessionId: z.string() });
export type SessionDeletedEvent = z.infer<typeof SessionDeletedEvent>;
export const SessionApprovalModeEvent = z.object({ sessionId: z.string().min(1).max(100) });
export type SessionApprovalModeEvent = z.infer<typeof SessionApprovalModeEvent>;
export const SessionSteeredEvent = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), text: z.string().min(1).max(4000) });
export type SessionSteeredEvent = z.infer<typeof SessionSteeredEvent>;
/** A computer is asking to act: a pending count and (contract E, optional) which chat and call; never content. */
export const NodeApprovalEvent = z.object({
  pending: z.number().int().min(0).max(1000),
  sessionId: z.string().min(1).max(200).optional(),
  callId: z.string().min(1).max(200).optional(),
});
export type NodeApprovalEvent = z.infer<typeof NodeApprovalEvent>;
export const ReminderDoneEvent = z.object({ sessionId: z.string().min(1).max(100), summary: z.string().max(200) });
export type ReminderDoneEvent = z.infer<typeof ReminderDoneEvent>;

/** SWARM.md §14.2: a helper's approval or question opened in one of the person's chats (`ask` = protocol SwarmAsk;
 *  sessionId = the root chat). Control publishes it (and pushes once per requestId when no screen shows that chat). */
export const SwarmAskAccountEvent = z.object({
  sessionId: z.string().min(1).max(200),
  ask: z.object({ request_id: z.string().min(1).max(200), kind: z.enum(["approval", "question"]), swarm_run_id: z.string().min(1).max(100), member_id: z.string().min(1).max(200) }).passthrough(),
});
export type SwarmAskAccountEvent = z.infer<typeof SwarmAskAccountEvent>;
/** SWARM.md §14.2: that ask is settled, however it was answered (any screen, the timer, Auto, a computer's own sheet). */
export const SwarmAskDoneAccountEvent = z.object({
  sessionId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  outcome: z.enum(["allowed", "denied", "answered", "expired"]),
  choice: z.string().max(100).nullish(),
  via: z.string().max(40).nullish(),
});
export type SwarmAskDoneAccountEvent = z.infer<typeof SwarmAskDoneAccountEvent>;
/** SWARM.md §14.2: a swarm/subagent stream event of one of the person's chats (sessionId = the root chat), relayed by the
 *  edge from the instance's tunnel (`{t:"event"}` frame): no control hop, no DB write. `event.type` is a SWARM_EVENT_TYPES
 *  entry or a helper's `approval.*`. */
export const SwarmAccountEvent = z.object({
  sessionId: z.string().min(1).max(200),
  event: z.object({ type: z.string().min(1).max(60) }).passthrough(),
});
export type SwarmAccountEvent = z.infer<typeof SwarmAccountEvent>;

/** Bodies with a shared schema, by kind; kinds not listed are owned by their module (payments, time, workspaces...). */
export const ACCOUNT_EVENT_BODIES = {
  "session.activity": SessionActivityEvent,
  "session.deleted": SessionDeletedEvent,
  "session.approval_mode": SessionApprovalModeEvent,
  "session.steered": SessionSteeredEvent,
  "device.presence": DevicePresenceEvent,
  node_approval: NodeApprovalEvent,
  reminder_done: ReminderDoneEvent,
  "swarm.ask": SwarmAskAccountEvent,
  "swarm.ask.done": SwarmAskDoneAccountEvent,
  "swarm.event": SwarmAccountEvent,
} as const;
export type AccountEventBodies = { [K in keyof typeof ACCOUNT_EVENT_BODIES]: z.infer<(typeof ACCOUNT_EVENT_BODIES)[K]> };
/** Parses the body of a typed account event; null when the kind has no shared schema or the body does not match. */
export function parseAccountEvent<K extends keyof AccountEventBodies>(kind: K, body: unknown): AccountEventBodies[K] | null {
  const r = ACCOUNT_EVENT_BODIES[kind].safeParse(body);
  return r.success ? (r.data as AccountEventBodies[K]) : null;
}
