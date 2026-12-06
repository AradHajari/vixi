// Vixi swarms: runs, members, board, mailboxes (docs/SWARM.md). Wire shapes for the §6 events and the §7 HTTP routes.
// Field names are what the instance sends (snake_case, like every other sidecar payload). Times are epoch SECONDS
// (float allowed); clients also accept an ISO string. Every field the contract marks optional may be absent on an
// older instance: clients must render without it.
import type { ApprovalWhat } from "./approvals.ts";

export const SWARM_RUN_STATUSES = ["running", "waiting", "done", "failed", "stopped", "interrupted"] as const;
export type SwarmRunStatus = (typeof SWARM_RUN_STATUSES)[number];
export const SWARM_MEMBER_STATUSES = ["queued", "running", "waiting", "done", "failed", "stopped", "interrupted"] as const;
export type SwarmMemberStatus = (typeof SWARM_MEMBER_STATUSES)[number];
export const SWARM_MEMBER_KINDS = ["root", "child", "session", "teammate"] as const;
export type SwarmMemberKind = (typeof SWARM_MEMBER_KINDS)[number];
export const SWARM_BOARD_STATUSES = ["todo", "claimed", "doing", "blocked", "done", "failed"] as const;
export type SwarmBoardStatus = (typeof SWARM_BOARD_STATUSES)[number];
export const SWARM_MESSAGE_KINDS = ["text", "question", "answer", "steer", "system"] as const;
export type SwarmMessageKind = (typeof SWARM_MESSAGE_KINDS)[number];

/** Epoch seconds (the store's unit); an ISO string is tolerated. */
export type SwarmTime = number | string;

/** `runs` row (§2). `id` = `run_<12 hex>`. */
export interface SwarmRun {
  id: string;
  root_session_id: string;
  title: string;
  status: SwarmRunStatus;
  created_at: SwarmTime;
  updated_at: SwarmTime;
  budget_usd: number | null;
  spent_usd: number;
  max_depth?: number;
  auto_resume?: boolean | 0 | 1;
  spec?: Record<string, unknown> | null;
  finished_at?: SwarmTime | null;
  /** The root's `delegate_task` tool_call_id that opened the run (first call wins), so the app draws the run card exactly
   *  where that call was. Absent → the client matches by time. */
  call_id?: string | null;
  /** Smart team / Full team made for this run, on the run payload (`runs.spec.choice` in a stored run). */
  choice?: { mode: "smart" | "full"; cap: number | null; used: number; plan: string | null; via: string | null } | null;
}

/** Device an agent is pinned to, as the member row/event carries it (`node`): a name or id like `node_*` tools take. */
export type SwarmNodeRef = string;

/** `members` row (§2). `id` = upstream subagent_id for children, `root`, `session:<id>`, `teammate:<agentId>`. */
export interface SwarmMember {
  run_id: string;
  id: string;
  kind: SwarmMemberKind;
  parent_id: string | null;
  session_id: string | null;
  goal: string;
  node: SwarmNodeRef | null;
  status: SwarmMemberStatus;
  model?: string | null;
  depth: number;
  started_at: SwarmTime | null;
  finished_at: SwarmTime | null;
  tool_count: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  summary: string | null;
  result?: SwarmResult | Record<string, unknown> | null;
  result_ref?: string | null;
  /** Optional extras an instance may add (not stored): the member's current tool, so a reload shows a live step. */
  current_tool?: { name: string; args?: Record<string, unknown> | null; preview?: string | null } | null;
  /** The board item it owns from the start (delegate_task `board_item`). */
  board_item?: string | null;
  /** The interrupted member this one re-runs (resume after a restart). */
  resume_of?: string | null;
  /** Short live step label the store may keep (often null). */
  step?: string | null;
  background?: boolean;
  /** The named model option the helper runs on (`smart` | `fast`, a ModelTier); null/absent = unnamed. */
  tier?: string | null;
  /** §14.3: what a `waiting` (or queued) member waits for; null while it works. */
  waiting_on?: SwarmWaitingOn | null;
}

/** §14.1: one step of a member's path in the tree, from the root chat's direct helper down to the member itself. */
export interface SwarmPathStep { member_id: string; goal: string; node?: string | null }
/** §14.3: why a member is idle. `until` = epoch s when a timed wait ends. */
export interface SwarmWaitingOn {
  kind: "mail" | "answer" | "approval" | "children" | "slot" | "time" | "event";
  detail?: string | null;
  until?: SwarmTime | null;
}

/** The default child output schema (§4) when the caller gave none. */
export interface SwarmResult {
  status: "done" | "partial" | "failed" | "blocked";
  summary: string;
  findings?: string[];
  artifacts?: Array<{ path?: string; ref?: string; what: string }>;
  next_steps?: string[];
  questions?: string[];
}

/** `board` row (§2). `id` = `b<n>`; writes are CAS on `version`. */
export interface SwarmBoardItem {
  run_id?: string;
  id: string;
  title: string;
  detail?: string | null;
  status: SwarmBoardStatus;
  /** Member id, `root`, or null (unowned). */
  owner: string | null;
  deps: string[];
  output?: unknown;
  /** Relative path under `$HERMES_HOME/swarm/<run>/` (or a stored file ref) for a large output. */
  output_ref?: string | null;
  created_by?: string | null;
  created_at?: SwarmTime;
  updated_at?: SwarmTime;
  version: number;
}

/** Free-form extras on a message (`meta`): a question's `options`/`goal`/`timeout_s`, an expired question's
 *  `expired: true`, a teammate reply's `teammate`/`status`/`task_id`, a broadcast's `broadcast: true`. */
export interface SwarmMessageMeta {
  options?: string[]; recommended?: string; goal?: string; timeout_s?: number; expired?: boolean;
  /** A Smart team / Full team question (team-choice.ts `parseTeamChoiceMeta`); `timer_s`: its own countdown (20 s). */
  choice?: Record<string, unknown>; timer_s?: number; via?: string; broadcast?: boolean;
  teammate?: { id?: string; name?: string } | string; status?: string; task_id?: string; [k: string]: unknown;
}
/** A `messages` row AS THE INSTANCE SENDS IT (HTTP bodies and `swarm.message` events): `from`/`to`, extras in `meta`.
 *  `to` = member id | `root` | `user` | `*`. Bodies ≤ 2 KB on events (the full body: `GET runs/<id>`). On the stream the
 *  row carries `swarm_run_id`; HTTP bodies carry `run_id`. */
export interface SwarmWireMessage {
  id: number;
  run_id?: string;
  swarm_run_id?: string;
  from: string;
  to: string;
  kind: SwarmMessageKind;
  body: string;
  ref?: string | null;
  created_at: SwarmTime;
  read_at?: SwarmTime | null;
  /** The message it answers (`answer` to a `question`, or the `system` note of an expired question). */
  reply_to?: number | null;
  meta?: SwarmMessageMeta | null;
}
/** A message as the clients keep it (`@hermes/client` normalises every wire message to this). */
export interface SwarmMessage {
  run_id?: string;
  id: number;
  from_id: string;
  to_id: string;
  kind: SwarmMessageKind;
  body: string;
  ref?: string | null;
  created_at: SwarmTime;
  read_at?: SwarmTime | null;
  /** `kind: question` from `ask_user`: the choices offered (absent = free text only); from `meta.options`. */
  options?: string[] | null;
  /** `kind: answer`: the question message id it answers. */
  reply_to?: number | null;
  meta?: SwarmMessageMeta | null;
}

/** A helper's approval still waiting (snapshot `approvals`; lane A2's `pending_approvals` rows: upstream's approval
 *  data plus who asks). Answer with `POST runs/<id>/approvals {request_id, choice}` (works after the root turn ended). */
export interface SwarmApproval {
  request_id: string;
  command?: string;
  description?: string;
  pattern_key?: string;
  member_id: string;
  goal?: string;
  node?: string | null;
  swarm_run_id?: string | null;
  child_session_id?: string | null;
  /** §14.1: where the asker sits in the tree (root's helper first, the asker last), its depth and parent member. */
  path?: SwarmPathStep[];
  depth?: number;
  parent_id?: string | null;
  /** §14.1: the root chat's API run the ask was raised in (answerable there while that turn is live), its generation. */
  chat_run_id?: string | null;
  generation?: number | null;
  /** §14.1: copied from the approval payload so every view renders the same card. */
  sensitive?: boolean;
  /** §14.1: the plain headline the live card has (`approvalWhat`, from the helper's own description); a plain string from
   *  instances before that (Hermes's description again), null when there is none. */
  what?: ApprovalWhat | string | null;
  /** §14.1: epoch s when the "answer for me" timer would decide; null = no timer counts (no screen shows the card). */
  timer_ends_at?: SwarmTime | null;
  /** §14.1: the gateway did not answer in time; this is the store's last-known copy. */
  stale?: boolean;
  [k: string]: unknown;
}
/** §14.1: the `swarm` object on an `approval.request` / `approval.responded` / `approval.expired` for a helper's ask. */
export interface SwarmAskRef {
  run_id: string;
  member_id: string;
  goal?: string;
  node?: string | null;
  child_session_id?: string | null;
  path?: SwarmPathStep[];
  depth?: number;
  parent_id?: string | null;
}
/** §14.2: an open ask (a helper's approval or question) of one of the person's chats: the account event `swarm.ask` and
 *  `GET asks`. `session_id` = the ROOT chat. Questions carry `message_id` + `options` (their `request_id` is
 *  `q:<message_id>`); approvals `command`/`description`. `stale: true` on `GET asks` rows when the gateway did not answer. */
export interface SwarmAsk {
  session_id: string;
  request_id: string;
  kind: "approval" | "question";
  swarm_run_id: string;
  member_id: string;
  path: SwarmPathStep[];
  goal?: string;
  node?: string | null;
  /** Approvals: as the live card reads once shaped (shapeApprovalRequest): a plugin ask's real command, its description
   *  without the `[[vixi-ask:<key>]]` line, that key in `ask_key` (older instances: the raw card text). */
  command?: string;
  description?: string;
  ask_key?: string;
  /** Like `SwarmApproval.what`: `{id, target?}` (approvalWhat), or a plain string from older instances. */
  what?: ApprovalWhat | string | null;
  sensitive?: boolean;
  message_id?: number;
  options?: string[];
  chat_run_id?: string | null;
  /** The answers the gateway offers (["once", "deny"] when it limits the ask; absent = all). */
  choices?: string[];
  /** The root chat run's execution generation the ask was raised in, and the approval's pattern key. */
  generation?: number | null;
  pattern_key?: string;
  timer_ends_at?: SwarmTime | null;
  at: SwarmTime;
}
export type SwarmAskOutcome = "allowed" | "denied" | "answered" | "expired";
export interface SwarmApprovalBody { request_id: string; choice: "once" | "session" | "deny"; reason?: string }
/** A run notice kept on the run (snapshot `notices`; the same as the `swarm.notice` events). */
export interface SwarmRunNotice { level: "info" | "warn"; text: string; at: SwarmTime }

/** Screen lease on one computer (§5); also the node payload's `screen`. `holder` = the holding session (a helper's
 *  child session id); `member_id` when it is a member of the run. */
export interface SwarmScreenLease { holder: string | null; holder_goal: string | null; since?: SwarmTime | null; member_id?: string | null }

/* ---------------- §6 events (session-chat stream + journal) ---------------- */

/** Keys `subagent.start|tool|complete` carry (vixi_events.SUBAGENT_KEYS + the swarm additions). All optional. */
export interface SubagentEventFields {
  goal?: string;
  task_count?: number;
  task_index?: number;
  subagent_id?: string;
  child_session_id?: string;
  delegation_id?: string;
  parent_id?: string | null;
  depth?: number;
  model?: string;
  tool_count?: number;
  status?: string;
  summary?: string;
  duration_seconds?: number;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  api_calls?: number;
  cost_usd?: number;
  files_read?: number;
  files_written?: number;
  // swarm additions (§6, as landed by A2): the swarm run is `swarm_run_id`. `run_id` on every stream payload is the
  // API (chat) run, stamped by the gateway queue; replay filters on it. Never a swarm id.
  swarm_run_id?: string;
  run_id?: string;
  member_id?: string;
  node?: string | null;
  board_item?: string | null;
  // p01 envelope
  message_id?: string;
  /** subagent.tool: the child's tool; start/complete: upstream's label. */
  tool_name?: string | null;
  preview?: string | null;
  /** subagent.tool only. */
  args?: Record<string, unknown> | null;
  /** §14.3 subagent.tool / subagent.tool_done: pairs a tool's start with its result. */
  tool_call_id?: string | null;
  /** §14.3 subagent.tool_done. `preview` (above) carries the result, ≤ 1 KB. */
  is_error?: boolean;
  duration_ms?: number;
  /** §14.3 subagent.text: assistant text since the last batch (≤ 4 batches/s, only while a screen watches the member). */
  delta?: string;
  /** §14.3 subagent.text: consecutive per member. */
  seq?: number;
  /** §14.3 subagent.text positions (an older instance sends none): `delta` is the chars `[at, at + len)` of generation
   *  `gen` (it restarts at each tool call, new model turn and completion, and only grows). `dropped`: text before it was
   *  lost (re-read the transcript). */
  gen?: number;
  at?: number;
  dropped?: boolean;
}
export type SubagentEvent =
  | ({ type: "subagent.start" } & SubagentEventFields)
  | ({ type: "subagent.tool" } & SubagentEventFields)
  | ({ type: "subagent.tool_done" } & SubagentEventFields)
  | ({ type: "subagent.text" } & SubagentEventFields)
  | ({ type: "subagent.complete" } & SubagentEventFields);

export interface SwarmRunEvent {
  type: "swarm.run";
  /** The swarm run. `run_id` is the API (chat) run envelope, as on every stream payload. */
  swarm_run_id: string; run_id?: string; title: string; status: SwarmRunStatus; budget_usd: number | null; spent_usd: number; members_count: number;
  /** Extras (see SwarmRun): when it started, the opening delegate_task call id, the root session. */
  created_at?: SwarmTime; call_id?: string | null; root_session_id?: string;
  /** The Smart team / Full team choice made for this run (team-choice.ts). */
  choice?: { mode: "smart" | "full"; cap: number | null; used: number; plan: string | null; via: string | null } | null;
  /** The member that changed (status, step, cost), so the card updates without a GET. */
  member?: { id: string; kind?: SwarmMemberKind; status?: SwarmMemberStatus; goal?: string; node?: string | null; parent_id?: string | null; depth?: number; cost_usd?: number; step?: string | null; board_item?: string | null; tier?: string | null; waiting_on?: SwarmWaitingOn | null } | null;
}
export interface SwarmBoardEvent { type: "swarm.board"; swarm_run_id: string; /** the API run (envelope) */ run_id?: string; item: SwarmBoardItem }
export interface SwarmMessageEvent { type: "swarm.message"; swarm_run_id: string; /** the API run (envelope) */ run_id?: string; message: SwarmWireMessage }
/** `node` = the device id; `holder` null = released. */
export interface SwarmScreenEvent { type: "swarm.screen"; node: string; holder: string | null; holder_goal: string | null; since?: SwarmTime | null; member_id?: string | null; swarm_run_id?: string; run_id?: string }
export interface SwarmNoticeEvent { type: "swarm.notice"; swarm_run_id?: string | null; run_id?: string | null; level: "info" | "warn"; text: string; at?: SwarmTime }
export type SwarmEvent = SwarmRunEvent | SwarmBoardEvent | SwarmMessageEvent | SwarmScreenEvent | SwarmNoticeEvent;
export const SWARM_EVENT_TYPES = ["subagent.start", "subagent.tool", "subagent.tool_done", "subagent.text", "subagent.complete", "swarm.run", "swarm.board", "swarm.message", "swarm.screen", "swarm.notice"] as const;
export type SwarmEventType = (typeof SWARM_EVENT_TYPES)[number];
export const isSwarmEventType = (t: string): t is SwarmEventType => (SWARM_EVENT_TYPES as readonly string[]).includes(t);

/* ---------------- §7 HTTP (`/u/hermes-cloud/swarm/...` from the app) ---------------- */

export const SWARM_EDGE_PATH = "/u/hermes-cloud/swarm";

/** `GET runs?session=<root>` */
export interface SwarmRunsReply { runs: SwarmRun[] }
/** `GET runs/<id>` (messages = the last 100). `screens`: leases held by this run's helpers, keyed by device id.
 *  `approvals`: helpers' asks still waiting. `notices`: the run's last 20 notices. */
export interface SwarmRunSnapshot {
  run: SwarmRun; members: SwarmMember[]; board: SwarmBoardItem[]; messages: Array<SwarmWireMessage | SwarmMessage>;
  screens?: Record<string, SwarmScreenLease>; approvals?: SwarmApproval[]; notices?: SwarmRunNotice[];
}
/** `POST runs/<id>/members/<mid>/steer` */
export interface SwarmSteerBody { text: string }
/** `POST runs/<id>/answer` */
export interface SwarmAnswerBody { message_id: number; text: string }
/** `POST runs/<id>/messages` */
export interface SwarmPostMessageBody { to: string; text: string }
/** `PATCH runs/<id>` */
export interface SwarmPatchRunBody { budget_usd: number }
/** `GET members/<mid>/transcript?run=<id>[&after=<cursor>]`: the member's messages, always `{messages}`. §14.3: `cursor`
 *  (pass back as `after` for only newer messages), `source` (gateway = the child session; remote = replayed from another
 *  computer; store = kept by the swarm store), `live_text` (assistant text streaming right now), `status` (member). */
export interface SwarmTranscriptReply {
  session_id?: string;
  messages: Array<{ role: string; content: unknown; timestamp?: number | string; tool_calls?: unknown; [k: string]: unknown }>;
  cursor?: string | null;
  source?: "gateway" | "remote" | "store";
  live_text?: string | null;
  /** §14.3 positions of `live_text`: the chars `[live_end - len(live_text), live_end)` of generation `live_gen`. */
  live_gen?: number | null;
  live_end?: number | null;
  status?: SwarmMemberStatus;
  truncated?: boolean;
}
/** §14.3 `POST runs/<id>/members/<mid>/watch {watch_id?}`: live text for that member while watched (renew within `ttl_s`).
 *  `watch_id`: this screen's lease (send it back on renewals and on DELETE); an older instance sends none. */
export interface SwarmWatchReply { ok: boolean; ttl_s: number; watch_id?: string }
/** §14.4 `POST runs/<id>/members/<mid>/steer`: `delivered` = the member's model will see it on its next step (live). */
export interface SwarmSteerReply { ok: boolean; message?: SwarmWireMessage; live?: boolean; delivered?: boolean }
/** §14.2 `GET asks`: every open helper ask across the person's chats. */
export interface SwarmAsksReply { asks: SwarmAsk[] }
/** Replies of the action routes (stop/steer/answer/messages/resume/patch/watch). */
export interface SwarmOkReply { ok: boolean; [k: string]: unknown }
