// Shared client types, error classes, SSE/approval parsers, and protocol utilities (BE-22).
import type {
  ApprovalWhat, AutoAction, BillingSource, BrowserFrame, BrowserInput, BrowserView,
  FileInfo, Platform, PlanId, ReviewMode, SessionApprovalMode, SessionModelTier, User,
} from "@hermes/protocol";
import { FILES_EDGE_PATH, PLAN_IDS, shapeApprovalRequest } from "@hermes/protocol";
import type { SecretStore, DeviceKey } from "./keys";
import type { SseEvent } from "./sse";
import type { KickSource } from "./resilient-stream";
import { parseToolResult, stripProtocolMarkers, type RunOutcome, type ToolResult } from "./activity";
import type { AnswerTimerState } from "./answer-timer";
import type { ChangeActionResult, ChangeDiff, ChangeRecord } from "./changes";

export const HISTORY_REDIRECTED = "history_redirected";

export class HermesApiError extends Error {
  /** Parsed JSON error body, when there was one (e.g. `received` on a 409 upload offset mismatch). */
  body?: Record<string, unknown>;
  /** Structured extras, e.g. `{ runId }` on a 409 `run_active` (another run is going in that session: attach to it). */
  details?: Record<string, unknown>;
  /** Milliseconds the server asked us to wait (Retry-After on a 429/503), when it said. */
  retryAfterMs?: number;
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** 429 code of an instance that is in the capacity queue: nothing is running yet, so polling it only adds load (QA-084). */
export const INSTANCE_UNAVAILABLE = "instance_unavailable";
export const isInstanceUnavailable = (e: unknown): boolean => e instanceof HermesApiError && e.status === 429 && e.code === INSTANCE_UNAVAILABLE;
export const HOLD_DEFAULT_MS = 15_000;
export const HOLD_MAX_MS = 60_000;

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date; undefined when absent or unreadable. */
export function parseRetryAfter(v: string | null | undefined, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/**
 * Sign-in needs a newer client than this one (HTTP 426, code `client_update_required`): an old client started Google/SSO
 * sign-in without its device key, which the server now requires (the exchange is bound to that key).
 */
export const CLIENT_UPDATE_REQUIRED = "client_update_required";
export const CLIENT_UPDATE_MESSAGE = "Please update Vixi AI to sign in.";
export const isClientUpdateRequired = (e: unknown): boolean => e instanceof HermesApiError && (e.code === CLIENT_UPDATE_REQUIRED || e.status === 426);
/** 403 `upgrade_required`: the account's plan does not include the feature (e.g. a second computer on Free). */
export const isUpgradeRequired = (e: unknown): boolean => e instanceof HermesApiError && e.code === "upgrade_required";
/** The stable code of a turn refused or stopped at the plan's daily AI allowance (docs/BILLING.md "Plan usage limits"). */
export const PLAN_LIMIT = "plan_limit";
/**
 * 429 `plan_limit` on a send: the plan's daily AI allowance is used up, so the whole chat is stopped (the message says
 * why and when it resets). `upgradeTo`: the next plan up, null on the top plan. Else null.
 */
export function planLimitOf(e: unknown): { upgradeTo: PlanId | null; resetsAt: string | null } | null {
  if (!(e instanceof HermesApiError) || e.code !== PLAN_LIMIT) return null;
  const d = e.details ?? {};
  const up = typeof d.upgradeTo === "string" && (PLAN_IDS as readonly string[]).includes(d.upgradeTo) ? (d.upgradeTo as PlanId) : null;
  return { upgradeTo: up, resetsAt: typeof d.resetsAt === "string" ? d.resetsAt : null };
}
/** The same condition arriving as text: SSO redirects land on /auth/callback?error=… with the message. */
export const isClientUpdateMessage = (m: unknown): boolean => typeof m === "string" && m.startsWith(CLIENT_UPDATE_MESSAGE);

/**
 * Field paths a 400 `invalid` rejected ("email", "password", ...): from error.details.fields, else parsed from an older
 * server's "path: msg; ..." text. [] for anything that is not an `invalid` HermesApiError.
 */
export function invalidFields(e: unknown): string[] {
  if (!(e instanceof HermesApiError) || e.code !== "invalid") return [];
  const fields = e.details?.fields;
  if (Array.isArray(fields)) {
    const paths = fields.map((f) => (f && typeof f === "object" ? (f as { path?: unknown }).path : undefined)).filter((p): p is string => typeof p === "string" && p.length > 0);
    if (paths.length) return [...new Set(paths)];
  }
  return [...new Set([...e.message.matchAll(/(?:^|;\s*)([A-Za-z_][\w.]*):\s/g)].map((m) => m[1]!))];
}

/**
 * A full email address: something@ a dotted domain whose last label is 2+ letters (Unicode letters allowed, or an IDN
 * `xn--` label), at most 254 characters, checked after trim(). Mirrors the server's zod `.email()` closely enough that
 * anything accepted here the server accepts too; `name@example` (valid for HTML `type=email`) is rejected, like the server.
 */
export function isFullEmail(s: string): boolean {
  const v = s.trim();
  if (!v || v.length > 254) return false;
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.(\p{L}{2,}|xn--[a-z0-9-]+)$/iu.test(v);
}

/** Where a session executes (docs/handoffs/cross-device-contract.md): the cloud instance, or a named paired computer. */
export type OriginKind = "cloud" | "node";
export type OriginOs = "macos" | "windows" | "linux" | "ios" | "android" | "web";
export interface Origin { kind: OriginKind; deviceId: string | null; name: string; os: OriginOs | null }
export const CLOUD_ORIGIN: Origin = { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null };
/** Run lifecycle of a session (control index / journal `runs` table). */
export type SessionRunState = "idle" | "running" | "waiting_for_approval" | "completed" | "failed" | "cancelled";
/** `chat()`: the stream went quiet (no bytes for `idleMs`) after the instance took the message. The run goes on: follow it. */
export class StreamStalledError extends Error {
  readonly code = "stream_stalled";
  constructor() { super("The connection went quiet."); this.name = "StreamStalledError"; }
}
/** How long an accepted chat stream may stay silent before it is dropped (the instance's own streams beat every 15 s). */
export const CHAT_IDLE_MS = 90_000;
/** 409 `duplicate_message`: this idempotency key was already received for the chat (the first send did arrive). */
export const isDuplicateMessage = (e: unknown): boolean => e instanceof HermesApiError && e.code === "duplicate_message";
/** WS frame `ch:"events", kind:"device.presence"` (contract C): a device's first socket opened, or its last one stayed closed for 5 s. */
export const DEVICE_PRESENCE = "device.presence";
/** True while a run is going in the session (another device may be driving it: attach to follow). */
export const isRunActive = (s: unknown): boolean => s === "running" || s === "waiting_for_approval";
/** Where to attach for a followed run: from its run.started (seq − 1), else after the cursor /state saw; 0 = old instance (full replay). */
export function followCursor(st: SessionState | null | undefined, runId: string): number {
  if (!st || st.activeRunId !== runId || st.runStartSeq === undefined) return 0;
  return typeof st.runStartSeq === "number" && st.runStartSeq > 0 ? st.runStartSeq - 1 : Math.max(0, st.lastSeq);
}

export interface Session {
  id: string; title?: string | null; source?: string; started_at?: number | string; last_active?: number | string;
  message_count?: number; preview?: string;
  /** From control's account-level index; absent on rows only the instance knows. */
  origin?: Origin & { online?: boolean };
  run_state?: string;
  run_id?: string | null;
  /** The paired computers this chat uses or used (control's index, devices-live contract C); absent = unknown. */
  devices?: SessionDeviceInfo[];
  /** The workspace this chat belongs to (control's index, workspaces contract C); null = none, absent = unknown. */
  workspace?: SessionWorkspace | null;
  /** An agent's (or a background task's) own run: it lives under Agents / Tasks and is left out of the chat list. */
  background?: boolean;
  [k: string]: unknown;
}
// ---------- Session devices (docs/handoffs/devices-live-contract.md A-C) ----------
/** A chat's device as the instance stores it (`GET /hermes-cloud/sessions/:id/devices`); times epoch ms. */
export interface SessionDevice {
  deviceId: string; state: "connected" | "disconnected"; addedBy: "origin" | "user" | "agent";
  addedAt: number; lastUsedAt: number | null; isDefault: boolean;
}
/** A chat's device joined with the account's devices (`GET /v1/sessions` rows, `session.activity`). */
export interface SessionDeviceInfo {
  id: string; name: string; os: string | null; online: boolean; state: "connected" | "disconnected"; isDefault: boolean; lastUsedAt: number | null;
}
/** The devices routes' answer. `defaultDeviceId` = the device node tools use when the agent names none. */
export interface SessionDevices { devices: SessionDevice[]; defaultDeviceId: string | null }
/** Tolerant parse of a row's `devices` (control rows / activity frames). */
export function parseSessionDeviceInfos(v: unknown): SessionDeviceInfo[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.flatMap((d): SessionDeviceInfo[] => {
    if (!d || typeof d !== "object" || typeof (d as { id?: unknown }).id !== "string") return [];
    const x = d as Record<string, unknown>;
    return [{
      id: x.id as string, name: typeof x.name === "string" && x.name ? x.name : "Computer", os: typeof x.os === "string" ? x.os : "",
      online: x.online !== false, state: x.state === "disconnected" ? "disconnected" : "connected", isDefault: x.isDefault === true,
      lastUsedAt: typeof x.lastUsedAt === "number" ? x.lastUsedAt : null,
    }];
  });
}
// ---------- Workspaces (docs/handoffs/workspaces-contract.md A, C); times epoch ms ----------
export type WorkspaceKind = "general" | "learning" | "jobs" | "coding" | "research" | "personal";
export type WorkspaceStatus = "active" | "paused" | "done";
export type WorkspaceAddedBy = "user" | "agent" | "auto";
/** Vixi-maintained short state of a workspace. "Next up" lives in the workspace's todo list, not here. */
export interface WorkspaceBrief { summary: string; done: string[]; facts: string[] }
export interface WorkspaceSummary {
  id: string; name: string; emoji: string | null; color: string | null; kind: WorkspaceKind; status: WorkspaceStatus; goal: string;
  pinned: boolean; archived: boolean; sessionCount: number; openTodos: number; lastActiveAt: number; createdAt: number; todoListId: string | null;
}
export interface WorkspaceTodo { id: string; title: string; done: boolean; assignee: "me" | "vixi"; dueDate: string | null; sessionId: string | null }
export interface WorkspaceLogEntry { sessionId: string; title: string | null; summary: string; done: string[]; next: string[]; updatedAt: number }
export interface WorkspaceDetail extends WorkspaceSummary {
  brief: WorkspaceBrief; briefVersion: number;
  /** Open first, then the 10 most recently done. */
  todos: WorkspaceTodo[];
  /** Newest first, at most 50. */
  log: WorkspaceLogEntry[];
}
/** A chat's workspace (`GET /v1/sessions` rows, `session.activity`, `session.workspace`). */
export interface SessionWorkspace { id: string; name: string; emoji: string | null; color: string | null; addedBy: WorkspaceAddedBy }
export interface WorkspaceSuggestion {
  sessionId: string; workspace: { id: string; name: string; emoji: string | null } | null; newName: string | null; newEmoji: string | null;
  relatedSessionIds: string[]; confidence: number; createdAt: number;
}
export interface WorkspaceBriefVersion { version: number; actor: "user" | "agent"; sessionId: string | null; createdAt: number; brief: WorkspaceBrief }
export interface CreateWorkspaceBody { name: string; emoji?: string | null; color?: string | null; kind?: WorkspaceKind; goal?: string; sessionIds?: string[] }
export interface UpdateWorkspaceBody {
  name?: string; emoji?: string | null; color?: string | null; kind?: WorkspaceKind; goal?: string; status?: WorkspaceStatus; pinned?: boolean; archived?: boolean;
}
/** WS frame `ch:"events", kind:"workspace.updated"`. */
export interface WorkspaceUpdatedEvent { workspace: WorkspaceSummary }
export const WORKSPACE_UPDATED = "workspace.updated";
/** WS frame `ch:"events", kind:"workspace.deleted"` (its chats stay, unassigned). */
export interface WorkspaceDeletedEvent { workspaceId: string }
export const WORKSPACE_DELETED = "workspace.deleted";
/** WS frame `ch:"events", kind:"session.workspace"`: a chat was (un)assigned. */
export interface SessionWorkspaceEvent { sessionId: string; workspace: SessionWorkspace | null }
export const SESSION_WORKSPACE = "session.workspace";
/** WS frame `ch:"events", kind:"workspace.suggestion"`: Vixi thinks a chat belongs to a (new) workspace. */
export interface WorkspaceSuggestionEvent { suggestion: WorkspaceSuggestion }
export const WORKSPACE_SUGGESTION = "workspace.suggestion";
/** The list with one `session.workspace` frame applied (pure; unknown sessions are left alone). */
export function applySessionWorkspace(list: Session[], e: SessionWorkspaceEvent): Session[] {
  if (!e || typeof e.sessionId !== "string") return list;
  const i = list.findIndex((s) => s.id === e.sessionId);
  return i < 0 ? list : list.map((s, j) => (j === i ? { ...s, workspace: e.workspace ?? null } : s));
}
/** The list without a deleted workspace's assignment (pure). */
export function applyWorkspaceDeleted(list: Session[], workspaceId: string): Session[] {
  return list.some((s) => s.workspace?.id === workspaceId) ? list.map((s) => (s.workspace?.id === workspaceId ? { ...s, workspace: null } : s)) : list;
}
// ---------- "What Vixi knows" (docs/handoffs/knowledge-api-2026-10-29.md) ----------
/** How private a fact is. "sensitive" (shown as "Private") is only used when the user asks about it. */
export type FactSensitivity = "normal" | "personal" | "sensitive";
/** One remembered fact. `source` = the session it was learned in, "user" (added in the app), "import" or "".
 *  Everything after `source` comes from the memory v2 sidecar; older instances omit it. `tier` "short" = temporary,
 *  `until` = the day a dated fact is for ("" = none), `english` = English rendering of a fact in another language. */
export interface Fact {
  date: string; text: string; source: string;
  id?: string; tier?: "short" | "long"; sensitivity?: FactSensitivity; until?: string; english?: string;
  mention_count?: number; sessions?: number; created_at?: string; last_edited_at?: string; last_reinforced_at?: string; last_used_at?: string;
  user_edited?: boolean; expired?: boolean;
  degree?: number; link_strength?: number; last_activated?: string; strength?: number;
  linked?: Array<{ path: string; fact: string; weight: number }>;
}
/** Why a fact left the live memory by itself. */
export type ArchiveReason = "expired" | "replaced" | "merged" | "project" | "review";
/** A fact in the archive (GET /memory/archive, newest first). `id` may be "" for old rows: use `text` as the key then. */
export interface ArchivedFact { id: string; path: string; text: string; date: string; why: ArchiveReason | ""; archived_at: string; replaced_by?: string }
/** What the user can set on one fact. `keep: true` = keep for good (never archived by itself); `false` = temporary again. */
export interface FactMetaPatch { sensitivity?: FactSensitivity; until?: string; keep?: boolean }
/** Memory review (sidecar vixi-memory/sweep.py): one proposed change. `merge` folds `facts` into `text` (the first fact
 *  stays); `resolve` keeps `facts[0]` over the others (they disagree; the newer comes first); `update` rewrites the one
 *  fact to `text`; `remove` takes it out of the live memory. Whatever leaves goes to the archive (restorable). `reason`:
 *  the model's own sentence, or "duplicate" / "conflict" for a rule proposal. */
export interface ReviewProposal {
  id: string; kind: "merge" | "resolve" | "update" | "remove";
  facts: Array<{ path: string; text: string; date: string; id: string }>;
  text: string; reason: string; source: "rules" | "model";
  status: "pending" | "applied" | "dismissed" | "failed"; error?: string;
}
export interface MemoryReview { id: string; created: string; facts: number; proposals: ReviewProposal[]; model: boolean }
/** GET /memory/review: `due` = offer a review now (about every 3 months); `running` = one is being prepared. */
export interface MemoryReviewStatus {
  due: boolean; last_run: string; next_due: string; facts: number; running: boolean; review: MemoryReview | null; pending: number;
  /** POST /memory/review/apply: how many memory edits it made. */
  applied?: number;
}
/** A memory node; `path` is its position in the tree ("people/dana"). Folder-only nodes have no summary and no facts. */
export interface MemNode { path: string; name: string; summary: string; facts: Fact[]; count: number; children: MemNode[] }
/** A reset that can still be undone (once, until `expires`). */
export interface Undo { id: string; at: string; scope: "memory" | "memory+skills"; expires: string }
export type ResetScope = Undo["scope"];
export interface MemoryOverview { tree: MemNode[]; outline: string; facts: number; undo: Undo | null; /** How many facts are in the archive. */ archived?: number }
/** `archived` = the hit is in the archive (not in the live memory), with the reason. */
export interface MemorySearchResult { path: string; text: string; date?: string; archived?: ArchiveReason }
export interface MemoryImportResult { ok: boolean; facts: number; skills: number; skipped: unknown[] }
/** The export file (`format=json`), also what import takes. */
export interface MemoryExport {
  format: "vixi-memory"; version: 1 | 2; exported: string;
  memory: Array<{ path: string; summary: string; facts: Fact[] }>;
  /** Version 2: the archive at export time (import does not read it back). */
  archived?: ArchivedFact[];
  skills: Array<{ path: string; text: string }>;
}
/** A node of the capability tree (`$HERMES_HOME/skills`). Branches: `learned` = some leaf below is learned.
 *  `locked` = the user locked the leaf: the agent cannot change it (older instances omit it). */
export interface SkillNode {
  path: string; kind: "branch" | "leaf"; name: string; description: string; tools: string[];
  learned: boolean; edited: boolean; locked?: boolean; children: SkillNode[];
}
/** The saved code of a learned skill: a tool the agent wrote (`skill_tool`, docs/SKILLS-REGISTRY.md section 6).
 *  `review.verdict`: approved | pending (the reviewer was unreachable: saved, never runs until reviewed) |
 *  rejected | changed (its files changed outside Vixi: it refuses to run). `review.at` = epoch seconds.
 *  `permissions` = plain-language lines ("Internet: none"). `runnable` = approved and intact. */
export interface SkillTool {
  version: string | null; permissions: string[]; code: string; runnable: boolean;
  review: { verdict: "approved" | "pending" | "rejected" | "changed"; reasons: string[]; at: number | null; model: string | null; risk?: string | null; warnings?: string[] };
}
/** A skill leaf in full. `original` = the shipped body, when the agent edited a shipped leaf. `tool` = its saved code
 *  (agent-made tools only; older instances omit it). */
export interface SkillLeaf {
  path: string; name: string; description: string; tools: string[]; triggers?: string[]; related?: string[];
  body: string; learned: boolean; edited: boolean; locked?: boolean; original?: string; tool?: SkillTool | null;
}

/** `GET /hermes-cloud/sessions/:id/state`. */
/** `rewindSession`: how many stored messages left the chat, and the text of the message you picked. */
export interface SessionRewind { rewound_count: number; text: string; target_timestamp?: number | null }
export interface SessionBranch { session: Session; text: string }
/** Steer text a turn ended before reading (on its run.completed / run.failed / run.cancelled): send it as the next message. */
export function pendingSteerOf(e: { type: string; raw?: unknown }): string | null {
  if (e.type !== "run.completed" && e.type !== "run.failed" && e.type !== "run.cancelled" && e.type !== "run.backgrounded") return null;
  const v = (e.raw as { pending_steer?: unknown } | null)?.pending_steer;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
export interface SessionState {
  sessionId: string; activeRunId: string | null; runState: "idle" | "running" | "waiting_for_approval";
  /** Raw `approval.request` payloads of the active run that are not resolved yet. */
  pendingApprovals: unknown[];
  lastSeq: number; origin: Origin | null;
  /** Nothing runs, but a restart of Vixi cut the last turn off and it can be continued (`resumeSession`). */
  interrupted?: boolean;
  /** Why, when the person's own sign-out, quitting the app or an update cut it off (the notice then says so). */
  interruptedReason?: "signed_out" | "app_quit" | "app_restarted";
  /** Seq of the active run's `run.started` (attach from `runStartSeq - 1`); null while idle or not journaled yet
   *  (attach after `lastSeq`). Absent = an older instance (full replay). */
  runStartSeq?: number | null;
  /** The active run's user message, text only (image parts dropped; `<attachments>` kept); `timestamp` = its
   *  `run.started` stamp (epoch seconds). Absent = older instance. */
  userMessage?: { role: "user"; content: unknown; timestamp?: number | null } | null;
}
/** WS frame `ch:"events", kind:"session.activity"`: a session's run state / title / origin changed.
 *  `lastActive` (epoch ms) = the chat's last activity as control stores it; absent on older control builds. */
export interface SessionActivity {
  sessionId: string; runId: string | null; runState: string; lastSeq: number; title?: string | null; origin?: (Origin & { online?: boolean }) | null;
  lastActive?: number | null;
  /** Absent on older control builds. */
  devices?: SessionDeviceInfo[];
  /** The chat's workspace; null = none, absent = older control build. */
  workspace?: SessionWorkspace | null;
  /** An agent's (or a background task's) own run (see Session.background). */
  background?: boolean;
}
export const SESSION_ACTIVITY = "session.activity";
/** WS frame `ch:"events", kind:"session.deleted"`: the instance no longer has this chat (deleted, archived or hidden). */
export interface SessionDeleted { sessionId: string }
export const SESSION_DELETED = "session.deleted";
/** WS frame `ch:"events", kind:"session.approval_mode"`: a chat's approval mode changed on another device (refetch it). */
export const SESSION_APPROVAL_MODE = "session.approval_mode";
/** WS frame `ch:"events", kind:"session.steered"`: another device steered the running turn of a chat (show the text now). */
export const SESSION_STEERED = "session.steered";
export interface SessionSteered { sessionId: string; runId: string; text: string }
/** The list without a deleted session (pure). */
export function applySessionDeleted(list: Session[], id: string): Session[] {
  return list.some((s) => s.id === id) ? list.filter((s) => s.id !== id) : list;
}
/** Quiet this long (ms) and a followed run is checked against the instance's session state. */
export const ATTACH_IDLE_MS = 20_000;
/** After the instance says the run is gone, the journal is replayed once for this long before the run counts as lost. */
export const ATTACH_GRACE_MS = 1_500;
/** Reconnect backoff of a followed journal: quick after a healthy stream, up to 5 s while it keeps failing. */
export const ATTACH_RECONNECT_MIN_MS = 250;
export const ATTACH_RECONNECT_MAX_MS = 5_000;
export interface AttachOpts {
  after?: number; signal?: AbortSignal;
  /** The run being followed. With it, a run that is gone without a terminal event ends with a synthetic `run.failed` (`run_lost`). */
  watchRun?: string; idleMs?: number; graceMs?: number;
  /** No bytes (keepalives included) for this long and the connection is replaced (default 35 s). */
  silenceMs?: number;
  /** null = no reconnect kicks (default: browser `online` / visible). React Native passes its own source. */
  kicks?: KickSource | null;
}
const TERMINAL_TYPES = new Set(["run.completed", "run.failed", "run.cancelled"]);
export function isTerminalFor(e: ChatEvent, runId: string): boolean {
  if (!TERMINAL_TYPES.has(e.type)) return false;
  const id = (e.raw as { run_id?: unknown } | null)?.run_id;
  return typeof id !== "string" || id === "" || id === runId;
}
/** The terminal event a client makes up when the run vanished without one. */
export function lostRunEvent(runId: string): SeqChatEvent {
  return { type: "run.failed", raw: { run_id: runId, code: "run_lost", error: "Vixi lost track of this run. Try again.", retryable: true } };
}
/** A chat event with its journal sequence number (`id:` on /stream, or `seq` stamped in the payload). */
export type SeqChatEvent = ChatEvent & { seq?: number };

/** The device's IANA zone ("America/Toronto"), or null when the runtime can't tell. */
export function deviceTimeZone(): string | null {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return z && z !== "Etc/Unknown" ? z : null;
  } catch { return null; }
}

/**
 * The list with one activity frame applied (pure; unknown sessions are added on top).
 * Every row carries a time, because the sidebar groups and sorts by it (a row without one fell into "Older" at the
 * bottom: a reminder's chat, which arrives idle with no run): a running chat is active now; else the frame's own
 * `lastActive`; else (an unknown row from an older control) now, since a chat that just reported is fresh.
 */
export function applySessionActivity(list: Session[], a: SessionActivity, now = Date.now()): Session[] {
  if (!a || typeof a.sessionId !== "string") return list;
  const i = list.findIndex((s) => s.id === a.sessionId);
  // Ordering guard: frames can cross on the way (two control replicas, a late retry). One about the same run that is
  // behind what this row already shows (older journal seq) is stale: dropped, so a "running" never overwrites "idle".
  const cur = i >= 0 ? list[i]! : null;
  if (cur && typeof a.lastSeq === "number" && a.lastSeq > 0 && typeof cur.last_seq === "number" && a.lastSeq < cur.last_seq
    && (a.runId ?? null) === (cur.run_id ?? null)) return list;
  const patch: Partial<Session> = { run_state: a.runState, run_id: a.runId ?? null };
  if (typeof a.lastSeq === "number" && a.lastSeq > 0 && !(cur && typeof cur.last_seq === "number" && a.lastSeq < cur.last_seq)) patch.last_seq = a.lastSeq;
  if (a.title) patch.title = a.title;
  if (a.origin) patch.origin = a.origin;
  if (Array.isArray(a.devices)) patch.devices = a.devices;
  if (a.workspace !== undefined) patch.workspace = a.workspace ?? null;
  if (a.background) patch.background = true;
  const reported = typeof a.lastActive === "number" && a.lastActive > 0 ? epochS(a.lastActive) : 0;
  if (isRunActive(a.runState)) patch.last_active = now / 1000;
  else if (i < 0) patch.last_active = reported || now / 1000;
  else if (reported > epochS(list[i]!.last_active)) patch.last_active = reported;   // never backwards
  if (i < 0) return [{ id: a.sessionId, title: a.title ?? null, ...patch }, ...list];
  return list.map((s, j) => (j === i ? { ...s, ...patch } : s));
}

/** The run that is already going, from a 409 `run_active` (sending into a session another device is running); else null. */
export function runActiveId(e: unknown): string | null {
  if (!(e instanceof HermesApiError) || e.code !== "run_active") return null;
  const id = e.details?.runId;
  return typeof id === "string" && id ? id : null;
}

/** A session time (seconds, ms or ISO) as epoch seconds; unknown -> 0. */
export function epochS(v: number | string | undefined): number {
  if (typeof v === "number") return v > 1e11 ? v / 1000 : v;
  if (typeof v === "string" && v) { const t = Date.parse(v); return Number.isFinite(t) ? t / 1000 : Number(v) || 0; }
  return 0;
}

/** Control row (`GET /v1/sessions`) -> Session fields. */
export function fromControlRow(r: Record<string, unknown>): Session {
  const la = r.lastActive;
  const out: Session = { id: String(r.id) };
  if (typeof r.title === "string" && r.title) out.title = r.title;
  if (r.origin && typeof r.origin === "object") out.origin = r.origin as Origin & { online?: boolean };
  if (Array.isArray(r.devices)) out.devices = parseSessionDeviceInfos(r.devices);
  if (r.workspace !== undefined) out.workspace = r.workspace && typeof r.workspace === "object" ? r.workspace as SessionWorkspace : null;
  if (typeof r.runState === "string") out.run_state = r.runState;
  if (r.runId !== undefined) out.run_id = (r.runId as string | null) ?? null;
  if (typeof r.lastSeq === "number") out.last_seq = r.lastSeq;
  if (r.background === true) out.background = true;
  if (typeof la === "number") out.last_active = la / 1000;
  else if (typeof la === "string" && la) { const t = Date.parse(la); if (!Number.isNaN(t)) out.last_active = t / 1000; }
  return out;
}
/** `display_kind: "failed_turn"`: a boundary the instance wrote, not Vixi's words (see `turnNoticeOf`). */
export interface SessionMessage {
  id?: number | string; role: string; content: unknown; timestamp?: number | string; tool_calls?: unknown; display_kind?: string | null;
  /** User rows only: the device that sent this turn, stamped by the instance sidecar from the edge-authenticated device. */
  vixi_origin?: { deviceId: string };
  /** Set by the instance (patch p19) on the last row of a turn Send now moved to the background: `status` "running"
   *  until it ends; follow its run (`run_id`) in the session journal from `seq` to see the rest live, in place. */
  vixi_background_turn?: BackgroundTurnStamp;
  /** A compaction archived this row (image patch p35): Vixi now knows it through the summary. Shown, read-only. */
  vixi_compacted?: boolean;
  /** The live compaction carrier (p35): what Vixi kept of the rows above it (`text`, for the person; `fallback` = written
   *  without the summarizer). The divider above the first live message opens to it. */
  vixi_summary?: { text: string; fallback?: boolean } | null;
  /** Tool rows the instance sidecar cut to a preview on this read (tool_preview.py): the whole output's size. */
  vixi_output?: { bytes: number; truncated: boolean };
  [k: string]: unknown;
}
export interface BackgroundTurnStamp { id: string; run_id: string | null; status: "running" | "done" | "stopped" | "failed"; seq?: number }

export interface ConnectorRequest { id: string; service: string; url?: string | null; reason: string; status: "requested" | "planned" | "available" | "declined"; createdAt: string }

export type ApprovalChoice = "once" | "session" | "always" | "deny";
/** A flagged action waiting for the user (`approval.request` on the chat stream). Resolve with respondApproval. */
/** The price line of a paid-tool approval (`approval.request` `cost`): this call's range and the chat's running total. `unit` is the server's label. */
export interface ApprovalCost {
  server: string; unit: string; low: number; high: number; note: string | null; spent: number; limit: number | null; over: boolean;
}
export interface ApprovalRequest {
  /** Set on a paid tool's card: what the call costs. */
  cost?: ApprovalCost | null;
  runId: string; requestId: string | null; command: string; description: string; choices: ApprovalChoice[];
  /** `execution_generation` of the request; the gateway's run authority refuses an answer without it (400 invalid_params). */
  generation?: number;
  /** Set by the server: Allow needs Face ID / Touch ID on installed apps (payments, merges, releases, signing, deletion...). Absent on older servers. */
  sensitive?: boolean;
  /** Why it is sensitive: payment | money | merge | release | signing | destructive | deletion. */
  kind?: string;
  /** Allow needs a 1 s hold plus Face ID / fingerprint (a destructive delete beyond the cloud workspace, or on the user's own computer; UX-DEV-7). Such a card never offers "always" or "session". */
  hold?: boolean;
  /** Set on a Vixi Auto-mode card: the Auto key that isn't allowed yet (the card can offer "Allow in Auto from now on"). */
  autoKey?: AutoAction;
  /** Set on any Vixi ask (an Auto-mode card or an Ask-every-time one): never offers "always". */
  askKey?: string;
  /** A plain headline the clients localise (`what.<id>`, `{target}`); absent → show `description`. */
  what?: ApprovalWhat;
  /** Raised by a swarm helper (docs/SWARM.md §4): who asks. `description` then has the "Helper “…” on …:" prefix removed. */
  helper?: { runId: string; memberId: string; goal: string; node: string | null; childSessionId: string | null };
  /** A paid tool call (an MCP server that declares per-call costs, gateway patch p10) that would take the chat past its spend
   *  limit: the card says so plainly (no prices on cards; costs live in Settings → Usage) and Auto/Smart never settle it. */
  overLimit?: true;
}

/** What answering an approval card did. Not ok: `answered` = someone or something answered it first (`via` "timer" / "auto",
 *  `afterS` for the timer); otherwise it expired (nothing will run). */
export type ApprovalAnswerResult =
  | { ok: true }
  | { ok: false; answered?: { choice: ApprovalChoice; via?: "timer" | "auto"; afterS?: number } };

/** The instance's 409 for a card that is no longer waiting (`already_answered` carries the answer in `details`). */
export function approvalRefusal(e: HermesApiError): Extract<ApprovalAnswerResult, { ok: false }> {
  const d = e.details ?? {};
  const choice = d.choice;
  if (e.code !== "already_answered" || (choice !== "once" && choice !== "session" && choice !== "always" && choice !== "deny")) return { ok: false };
  return { ok: false, answered: {
    choice, ...(d.via === "timer" || d.via === "auto" ? { via: d.via } : {}),
    ...(typeof d.after_s === "number" ? { afterS: d.after_s } : {}),
  } };
}

/** `{overLimit: true}` when an approval event's p10 `cost` object says this call passes the chat's spend limit, else nothing. */
export function approvalOverLimitOf(v: unknown): { overLimit: true } | Record<string, never> {
  return v && typeof v === "object" && (v as Record<string, unknown>).over === true ? { overLimit: true } : {};
}

/** A chat search hit (`GET /u/api/sessions/search`, gateway patch p11): `snippet` marks the match with `>>>`…`<<<`. */
export interface SessionSearchHit { sessionId: string; title: string | null; snippet: string; role: "user" | "assistant" | null; lastActive: number | null }

/** A search snippet split at upstream's `>>>`/`<<<` match markers (`hit` = the matched words), whitespace collapsed. */
export function snippetParts(snippet: string): Array<{ text: string; hit: boolean }> {
  const out: Array<{ text: string; hit: boolean }> = [];
  for (const [i, part] of snippet.replace(/\s+/g, " ").split(/>>>|<<</).entries()) if (part) out.push({ text: part, hit: i % 2 === 1 });
  return out;
}

/**
 * A process the agent left running in the background (`GET /u/hermes-cloud/background`). `sessionId` = the chat that started it.
 * `where: "computer"`: a command running on the person's own computer (`node` = its name), not on the cloud computer; the
 * turn's Stop never ends it, only its own Stop button or Vixi.
 */
export interface BackgroundProcess {
  id: string; sessionId: string | null; command: string; startedAt: string | null; where?: "computer"; node?: string | null;
  /** `"turn"`: a whole turn Send now moved to the background (`id` bt_…, `command` = what was asked, `tail` = its latest
   *  text or step, `runId` = the run whose place it finishes in). Its Stop is the same route. */
  kind?: "turn"; runId?: string | null; tail?: string;
}
/** A background process that ended in the last few minutes (the chip's "finished" line). `stoppedBy`: "user" = a Stop in the app, "vixi" = Vixi closed it. */
export interface FinishedBackgroundProcess extends BackgroundProcess { exitCode: number | null; stoppedBy: "user" | "vixi" | null; endedAt: string | null }

export type ChatEvent =
  | { type: "approval.request"; approval: ApprovalRequest; raw: unknown }
  /** Some device answered an approval (journaled by the gateway); `requestId` null = the run's oldest open one. */
  | { type: "approval.responded"; runId: string; requestId: string | null; choice: ApprovalChoice | null; raw: unknown }
  | { type: "assistant.delta"; delta: string; raw: unknown }
  | { type: "assistant.commentary"; text: string; raw: unknown }
  | { type: "tool.started" | "tool.completed" | "tool.failed"; name: string; raw: unknown }
  | { type: "run.completed" | "run.failed" | "run.cancelled"; raw: unknown }
  /** Legacy (instances from before 2026-11-22, patch p19): Send now moved the turn to the background. Retired: the clients end
   *  the bubble like a stop and no background turn is followed. */
  | { type: "run.backgrounded"; raw: unknown }
  | { type: string; raw: unknown };

export interface ClientOptions {
  apiUrl: string;
  edgeUrl: string;
  /** The API's own origin when `apiUrl` is a same-origin path on the website (https://vixi.ai/_api): requests that
   *  set cookies the API itself must read back (`credentials: "include"`) and full-page SSO starts go there. */
  directApiUrl?: string;
  store: SecretStore;
  deviceKey: () => Promise<DeviceKey>;
  device: { name: string; platform: Platform };
  fetch?: typeof fetch;
  /** fetch used for streaming responses (e.g. `expo/fetch` on React Native). */
  streamFetch?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  onAuthChange?: (signedIn: boolean) => void;
  /** Staging/test only: sent as x-hermes-dev-key so staging echoes magic-link codes (MAGIC_DEV_ECHO_KEY). */
  devEchoKey?: string;
}

export interface Tokens { accessToken: string; refreshToken: string; deviceId: string; expiresAt: number }
/** Storage key of the session tokens (web tabs watch it to follow a sign-out in another tab). */
export const TOKENS_KEY = "hermes.tokens";
/** Sidecar knowledge routes through the edge (wakes a sleeping instance). */
export const KNOW = "/u/hermes-cloud";

/** `?a=1&b=2` from the defined values of `o` ("" when none). */
export const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** The account socket pings this often; no frame at all for two beats and it is replaced. */
export const SOCKET_PING_MS = 20_000;
/** Contract D: a foreground client repeats its presence frame this often (control believes `viewing` for 90 s). */
export const VIEWING_REPEAT_MS = 60_000;
/** The socket's owner refreshes the access token this long before it expires (contract A: no 4004 cut on an idle tab). */
export const TOKEN_RENEW_AHEAD_MS = 90_000;
export const TOKEN_RENEW_MIN_MS = 5_000;
const TOKEN_RENEW_RETRY_MAX_MS = 60_000;
/** Wait before renewal retry number `failures` (>= 1): 5 s doubling to 60 s, jittered ±25 %. */
export function renewRetryMs(failures: number, random: () => number = Math.random): number {
  return Math.min(TOKEN_RENEW_RETRY_MAX_MS, TOKEN_RENEW_MIN_MS * 2 ** Math.min(Math.max(0, failures - 1), 16)) * (0.75 + random() * 0.5);
}

export type ConnectionStart =
  /** `upgrade`: adds access to a working connection (the card stays connected while the user decides). */
  | { kind: "oauth"; url: string; flowId?: string; upgrade?: true }
  /** Telegram (UX-CONN-7). managed: open `link` (Telegram's Create bot window; `claimLink` if they renamed it). own: @BotFather + telegramOwnToken. */
  | { kind: "telegram_bot"; mode: "managed"; flowId: string; link: string; claimLink: string; suggested: string; expiresIn: number }
  | { kind: "telegram_bot"; mode: "own"; flowId: string; botFatherUrl: string; expiresIn: number }
  | { kind: "device_code"; userCode: string; verificationUri: string; flowId: string; expiresIn: number; /** seconds between polls */ interval?: number }
  | { kind: "secret"; requestId: string; fields?: Array<{ name: string; label: string; secret: boolean }> }
  | { kind: "paste_token"; flowId: string; authorizeUrl?: string; fields?: Array<{ name: string; label: string; secret: boolean }> }
  /** `via:"edge"` + `path`: drive the link with whatsappLinkStart/Status/Unlink (POST/GET/DELETE `{edge}{path}`). */
  | { kind: "qr_link"; message: string; via?: "edge"; path?: string; flowId?: string }
  | { kind: "node_pair"; message: string }
  /** Hermes for Chrome / Safari on a Mac: install steps; the browser pairs itself and the user approves its code (approveNode). */
  | { kind: "extension"; browser: "chrome" | "safari"; installUrl: string; steps: string[] }
  /** Shopify: ask for the store address, then one-tap install (`client.shopify.connectStart`) or an Admin API token (`connectToken`). */
  | { kind: "shop_install"; oauthConfigured: boolean; message: string };
/** A start kind this build doesn't know (a newer server): show `message`, never fail silently. */
export type UnknownConnectionStart = { kind: string; message?: string };

export const BROWSER_PATH = "/u/hermes-cloud/browser";
export const WHATSAPP_LINK_PATH = "/u/hermes-cloud/whatsapp/link";
export const TELEGRAM_LINK_PATH = "/u/hermes-cloud/telegram/link";

/**
 * Instance-side Telegram account linking. `qr` is a `tg://login?token=…` URL to render as a QR (it rotates; keep
 * polling); `password` = the account has a cloud password: send it with telegramLinkPassword (`hint` from Telegram).
 */
export interface TelegramLink {
  status: "idle" | "starting" | "qr" | "password" | "linking" | "connected" | "error";
  qr?: string; account?: string; error?: string; hint?: string; expiresIn?: number; qrExpiresIn?: number;
}

/**
 * Instance-side WhatsApp pairing state. `qr` is the raw string to render as a QR code (it rotates about every
 * 20 s, so keep polling); `linking` = scanned, Hermes is being configured; `connected` carries `account` ("+<number>").
 */
export interface WhatsAppLink {
  status: "idle" | "starting" | "qr" | "linking" | "connected" | "error";
  qr?: string; account?: string; error?: string; /** seconds left before this pairing attempt expires */ expiresIn?: number;
}

export function filePath(id: string, opts: { thumb?: boolean; width?: number; preview?: boolean; download?: boolean }): string {
  // `width`: a cached WebP rendition of an image (docs/FILES.md §2 `/img?w=`); the server rounds up to its width ladder.
  if (opts.width) return `${FILES_EDGE_PATH}/${encodeURIComponent(id)}/img?w=${Math.max(1, Math.round(opts.width))}`;
  const sub = opts.thumb ? "/thumb" : opts.preview ? "/preview" : "";
  return `${FILES_EDGE_PATH}/${encodeURIComponent(id)}${sub}${opts.download && !sub ? "?download=1" : ""}`;
}

/** Hermes' API server wraps single sessions as `{object, session}`; mocks return the bare session. */
/** A chat row without the agent's out-of-band protocol marker in its title or preview (QA-017). */
export function cleanSession(s: Session): Session {
  const title = typeof s.title === "string" ? stripProtocolMarkers(s.title) : s.title;
  const preview = typeof s.preview === "string" ? stripProtocolMarkers(s.preview) : s.preview;
  return title === s.title && preview === s.preview ? s : { ...s, title: title || null, preview };
}

export function unwrapSession(r: Session | { session: Session }): Session {
  const inner = (r as { session?: unknown }).session;
  return inner && typeof inner === "object" ? (inner as Session) : (r as Session);
}

/** Sets `details.runId` on a 409 `run_active` (the gateway puts `run_id` in the error object, or in `details`). */
export function withRunActive(e: unknown): unknown {
  if (!(e instanceof HermesApiError) || e.code !== "run_active") return e;
  const err = (e.body?.error ?? {}) as { run_id?: unknown; details?: { run_id?: unknown; runId?: unknown } };
  const id = err.run_id ?? err.details?.run_id ?? err.details?.runId ?? e.body?.run_id;
  e.details = { ...(e.details ?? {}), runId: typeof id === "string" ? id : null };
  return e;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((r) => {
    if (signal?.aborted) return r();
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal?.removeEventListener("abort", done); r(); }
    signal?.addEventListener("abort", done);
  });
}

/** The source that already provides the plan, from a 409 `already_subscribed` / `store_managed` error; else null. */
export function alreadySubscribedSource(e: unknown): BillingSource | null {
  if (!(e instanceof HermesApiError) || (e.code !== "already_subscribed" && e.code !== "store_managed")) return null;
  const err = e.body?.error as { details?: { source?: BillingSource } } | undefined;
  return err?.details?.source ?? null;
}

export async function toError(res: Response): Promise<HermesApiError> {
  let code = "http_" + res.status;
  let message = res.statusText || "Request failed";
  let body: Record<string, unknown> | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    const j = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } | string; message?: string };
    if (j && typeof j === "object") body = j as Record<string, unknown>;
    if (typeof j.error === "object" && j.error) {
      code = j.error.code ?? code; message = j.error.message ?? message;
      if (j.error.details && typeof j.error.details === "object") details = j.error.details as Record<string, unknown>;
    }
    else if (typeof j.error === "string") message = j.error;
    else if (j.message) message = j.message;
  } catch { /* non-JSON */ }
  const e = new HermesApiError(res.status, code, message);
  const ra = parseRetryAfter(res.headers?.get?.("retry-after"));
  if (ra !== undefined) e.retryAfterMs = ra;
  if (body) e.body = body;
  if (details) e.details = details;
  return e;
}

/** The approval carried by a chat event, or null (the catch-all ChatEvent member stops `type` narrowing). */
export function approvalOf(e: ChatEvent): ApprovalRequest | null {
  return e.type === "approval.request" && "approval" in e ? (e as { approval: ApprovalRequest }).approval : null;
}

/** One journaled approval card (`sessionApprovals`): the card, when it was asked (ms), and how it ended (`answer`: the
 *  `approval.responded` payload's choice / via / after_s; `expired`: nobody answered); neither = still open. */
export interface StoredApproval { approval: ApprovalRequest; at: number; answer: { choice: string; via: string | null; afterS: number | null } | null; expired: boolean }
export function storedApprovals(v: unknown): StoredApproval[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): StoredApproval[] => {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : null;
    if (!o?.card || typeof o.card !== "object" || typeof o.at !== "number" || !Number.isFinite(o.at)) return [];
    const approval = approvalOf(toChatEvent({ event: "approval.request", data: JSON.stringify(o.card) }));
    if (!approval?.requestId) return [];
    const a = o.answer && typeof o.answer === "object" ? (o.answer as Record<string, unknown>) : null;
    return [{
      approval, at: o.at < 1e12 ? o.at * 1000 : o.at, expired: o.expired === true,
      answer: a ? { choice: String(a.choice ?? ""), via: typeof a.via === "string" ? a.via : null, afterS: typeof a.after_s === "number" ? a.after_s : null } : null,
    }];
  });
}

/** A helper's approval (`swarm: {run_id, member_id, goal, node, child_session_id}` on approval.request). */
function helperOf(v: unknown): { helper: NonNullable<ApprovalRequest["helper"]> } | Record<string, never> {
  if (!v || typeof v !== "object") return {};
  const s = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" && x ? x : null);
  if (!str(s.member_id) && !str(s.goal)) return {};
  return { helper: { runId: str(s.run_id) ?? "", memberId: str(s.member_id) ?? "", goal: str(s.goal) ?? "", node: str(s.node), childSessionId: str(s.child_session_id) } };
}
/** "Helper “Test on Mac” on Arad's Mac: recursive delete" → "recursive delete" (the card shows the helper itself). */
export const stripHelperLabel = (d: string): string => d.replace(/^Helper “[^”]*”(?: on [^:]+)?:\s*/, "");

export function toChatEvent(e: SseEvent): ChatEvent {
  let raw: unknown = e.data;
  try { raw = JSON.parse(e.data); } catch { /* text */ }
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const type = e.event !== "message" ? e.event : String(o.type ?? o.event ?? "message");
  if (type === "assistant.delta") return { type, delta: String(o.delta ?? o.text ?? o.content ?? ""), raw };
  if (type === "assistant.commentary") return { type, text: String(o.text ?? ""), raw };
  if (type === "approval.request") {
    // Journaled / replayed approvals may not have passed the edge's annotator: shape them the same way (idempotent).
    const o = shapeApprovalRequest(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {});
    const known: ApprovalChoice[] = ["once", "session", "always", "deny"];
    const choices = Array.isArray(o.choices) ? (o.choices.filter((c) => known.includes(c as ApprovalChoice)) as ApprovalChoice[]) : [];
    return {
      type, raw,
      approval: {
        runId: String(o.run_id ?? ""), requestId: typeof o.request_id === "string" ? o.request_id : null,
        command: String(o.command ?? ""), description: o.swarm ? stripHelperLabel(String(o.description ?? "")) : String(o.description ?? ""),
        choices: choices.length ? choices : ["once", "deny"],
        ...(typeof o.sensitive === "boolean" ? { sensitive: o.sensitive } : {}),
        ...(typeof o.kind === "string" && o.kind ? { kind: o.kind } : {}),
        ...(o.hold === true ? { hold: true } : {}),
        ...(typeof o.execution_generation === "number" ? { generation: o.execution_generation } : {}),
        ...(typeof o.auto_key === "string" ? { autoKey: o.auto_key as AutoAction } : {}),
        ...(typeof o.ask_key === "string" ? { askKey: o.ask_key } : {}),
        ...(o.what && typeof o.what === "object" ? { what: o.what as ApprovalWhat } : {}),
        ...helperOf(o.swarm),
        ...approvalOverLimitOf(o.cost),
      },
    };
  }
  if (type === "approval.responded") {
    const c = o.choice;
    return {
      type, raw, runId: String(o.run_id ?? ""), requestId: typeof o.request_id === "string" && o.request_id ? o.request_id : null,
      choice: c === "once" || c === "session" || c === "always" || c === "deny" ? c : null,
    };
  }
  // Instances that predate the journaled terminal event send a bare `error`: it ends the run as failed.
  if (type === "error") return { type: "run.failed", raw: { ...o, code: typeof o.code === "string" ? o.code : "agent_error", error: String(o.error ?? o.message ?? "") } };
  if (type === "tool.started" || type === "tool.completed" || type === "tool.failed")
    return { type, name: String(o.tool_name ?? o.name ?? o.tool ?? "tool"), raw };
  return { type, raw };
}

export function memoryStore(): SecretStore {
  const m = new Map<string, string>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
}

/** GET /v1/runner/placement (docs/handoffs/multi-device.md §3). */
export interface RunnerPlacement {
  primary: { kind: "cloud" | "device"; deviceId: string | null; name?: string | null };
  handoff: string | null;
  reason: string;
  devices: { id: string; name: string; os?: string | null; platform: string; online: boolean;
    role: "primary" | "helper" | "standby" | "ineligible"; reason: string;
    /** Placement facts the computer reported (newer servers); `preferred` = "Prefer this computer" is on. */
    facts?: { preferred?: boolean } | null }[];
}

/**
 * A message sent right after Stop or Send now must not hit the run that is still ending (the instance answers 409
 * `run_active`, which used to bounce the text into the composer with a "running elsewhere" toast, owner 2026-11-23).
 * Wait, up to `maxMs`, until none of `ending` is the chat's active run any more. Never throws; a state read that fails
 * counts as "not ending" so a send is never blocked by it.
 */
export async function waitRunsEnded(active: () => Promise<string | null>, ending: ReadonlySet<string>, maxMs = 10_000, gap = 250, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  let polls = 0;
  for (let waited = 0; ending.size && waited <= maxMs; waited += gap) {
    polls++;
    let id: string | null = null;
    try { id = await active(); } catch { return polls; }
    if (!id || !ending.has(id)) return polls;
    await wait(gap);
  }
  return polls;
}
