// Sessions, memory/skills knowledge, workspaces, and chat streaming client methods (BE-22).
import type {
  ApprovalState, AuthResult, ClientConfig, CodingEngine, ComputerNode, Connection, CredentialRequest, DataExport, Device, DeviceInfo, InstanceState,
  NodeApproval, NodeApprovalProof, PairInfo, ReviewMode, SessionApprovalMode, Settings, SsoDiscovery, StartersReply, User,
  ApprovePaymentBody, Billing, LimitRaise, BillingInterval, BillingInvoice, PaidPlanId, Payment, PaymentMethod, PlanId, PurchaseIntentResult, RouteKind,
  SubscribeBody, SubscribeResult, SubscriptionProvider, UsageReport,
  OrgUsageMember, OrgUsageSummary, PlanUsage, UsageItems, UsageQuery, UsageSummary,
  NotifyPrefPatch, NotifyPrefs, BrowserInput, BrowserView,
  FileInfo, FileLink, FileLinkExpiryDays, ListFilesOptions,
  ContextMeter, ModelChoiceState, SessionModelTier, SiteLoginRow, SocialProvider,
} from "@hermes/protocol";
import { FILES_EDGE_PATH, parseBrowserFrame, parseBrowserView, refreshSigningString, usageQueryString } from "@hermes/protocol";
import { readSse } from "../sse";
import { resilientSse, type KickSource, type StreamConn } from "../resilient-stream";
import { WorkApi } from "../work";
import { FactoryApi } from "../factory";
import { TimeApi } from "../time";
import { ShopifyApi } from "../shopify";
import { uploadFile, type UploadOptions, type UploadSource } from "../files";
import { mediaJobPath, type MediaJob, type TitleCard } from "../media";
import { parseToolResult, stripProtocolMarkers, type BrowserFrame, type RunOutcome, type ToolResult } from "../activity";
import type { AnswerTimerState } from "../answer-timer";
import { changeActionResult, cleanChanges, type ChangeActionResult, type ChangeDiff, type ChangeRecord } from "../changes";
import { mergePairedComputers } from "../computers";
import { SwarmLiveApi } from "../helper-live";
import { AccountEvents } from "../account-events";
import { ScreensApi, type StreamScreensOptions } from "../screens";
import {
  abortableSleep, approvalOf, approvalRefusal, ATTACH_GRACE_MS, ATTACH_IDLE_MS, ATTACH_RECONNECT_MAX_MS, ATTACH_RECONNECT_MIN_MS, epochS, fromControlRow, isTerminalFor, lostRunEvent, storedApprovals, BROWSER_PATH, CHAT_IDLE_MS, cleanSession, filePath, followCursor,
  HermesApiError, HISTORY_REDIRECTED, HOLD_DEFAULT_MS, HOLD_MAX_MS, INSTANCE_UNAVAILABLE, KNOW,
  qs, renewRetryMs, SOCKET_PING_MS, StreamStalledError, TELEGRAM_LINK_PATH, toChatEvent, toError,
  TOKEN_RENEW_AHEAD_MS, TOKENS_KEY, unwrapSession, VIEWING_REPEAT_MS, WHATSAPP_LINK_PATH, withRunActive,
  type ApprovalChoice, type ApprovalAnswerResult, type ApprovalRequest, type ArchivedFact,
  type BackgroundProcess, type BackgroundTurnStamp, type ChatEvent, type ClientOptions, type ConnectionStart,
  type ConnectorRequest, type CreateWorkspaceBody, type FactMetaPatch, type FinishedBackgroundProcess,
  type MemNode, type MemoryExport, type MemoryImportResult, type MemoryOverview, type MemoryReviewStatus,
  type MemorySearchResult, type Origin, type ResetScope, type RunnerPlacement, type SeqChatEvent,
  type Session, type SessionActivity, type SessionBranch, type SessionDevices, type SessionMessage,
  type SessionRewind, type SessionSearchHit, type SessionState, type SessionWorkspace, type SkillLeaf,
  type SkillNode, type StoredApproval, type TelegramLink, type Tokens, type Undo, type UnknownConnectionStart,
  type UpdateWorkspaceBody, type WhatsAppLink, type WorkspaceBrief, type WorkspaceBriefVersion,
  type WorkspaceDetail, type WorkspaceSuggestion, type WorkspaceSummary, type AttachOpts,
} from "../types";

import { AccountDomain } from "./account";

export class SessionsDomain extends AccountDomain {
  /** Chats that are an agent's (or a background task's) own runs, as control's last `/v1/sessions` answer listed them. */
  private backgroundIds = new Set<string>();
  // ---------- Hermes (through the edge) ----------
  /**
   * The account's chats: the union of the instance's list and control's index by id, newest first. Where both have a row the
   * instance's title wins (renames, auto-titles). Control's index (`GET /v1/sessions`) overlays what the instance can't know
   * (origin, online state, devices, live run state, freshest activity) by id, and stands in when the instance can't answer
   * (asleep, outage). Both failing throws the instance's error.
   */
  async sessions(limit = 50): Promise<Session[]> {
    const [inst, ctl] = await Promise.allSettled([this.instanceSessions(limit), this.controlSessions(limit)]);
    if (inst.status === "rejected" && ctl.status === "rejected") throw inst.reason;
    if (inst.status === "rejected") return ctl.status === "fulfilled" ? ctl.value.map(cleanSession) : [];
    if (ctl.status === "rejected") return inst.value.map(cleanSession);
    const byId = new Map(ctl.value.map((s) => [s.id, s]));
    const seen = new Set<string>();
    const merged = inst.value.map((s) => {
      seen.add(s.id);
      const c = byId.get(s.id);
      // Activity: the newer of the two (control is ahead while a run is going; the instance's own time otherwise).
      return cleanSession(c ? { ...s, ...c, title: s.title || c.title || null, last_active: epochS(c.last_active) > epochS(s.last_active) ? c.last_active : s.last_active ?? c.last_active } : s);
    });
    // Control-only rows stay: a just-woken or partial instance list must not hide chats the index knows (control drops
    // deleted ids itself when the instance reports them). Newest first; ties keep the instance's order.
    for (const c of ctl.value) if (!seen.has(c.id)) merged.push(cleanSession(c));
    // An agent's own runs (control knows them before the chat index does): marked, so lists can leave them out.
    for (let i = 0; i < merged.length; i++) if (!merged[i]!.background && this.backgroundIds.has(merged[i]!.id)) merged[i] = { ...merged[i]!, background: true };
    return merged.map((s, i) => [s, i] as const).sort((a, b) => (epochS(b[0].last_active) - epochS(a[0].last_active)) || a[1] - b[1]).map(([s]) => s);
  }
  /** The instance's own list (`/u/api/sessions`): titles, previews, message counts. */
  instanceSessions(limit = 50) {
    return this.request<{ sessions?: Session[]; items?: Session[]; data?: Session[] } | Session[]>("edge", `/u/api/sessions?limit=${limit}`)
      .then((r) => (Array.isArray(r) ? r : r.sessions ?? r.items ?? r.data ?? []));
  }
  /** Control's account-level index (`GET /v1/sessions`), mapped onto Session fields. `device`: only chats that used that
   *  device id, or `"cloud"` for chats with no device. `workspace`: only chats in that workspace id, or `"none"` for chats in
   *  no workspace (combinable with `device`). */
  async controlSessions(limit = 50, device?: string, workspace?: string): Promise<Session[]> {
    const q = `limit=${Math.min(500, Math.max(1, limit))}` + (device ? `&device=${encodeURIComponent(device)}` : "")
      + (workspace ? `&workspace=${encodeURIComponent(workspace)}` : "");
    const r = await this.request<{ sessions?: Array<Record<string, unknown>>; background?: string[] }>("api", `/v1/sessions?${q}`);
    this.backgroundIds = new Set(Array.isArray(r?.background) ? r.background.filter((x) => typeof x === "string") : []);
    return Array.isArray(r?.sessions) ? r.sessions.filter((x) => x && typeof x.id === "string").map(fromControlRow) : [];
  }
  /** Full-text search over every message of past chats (the instance's index). Best match first, one hit per chat. */
  async searchSessions(q: string, limit = 20): Promise<SessionSearchHit[]> {
    const r = await this.request<{ results?: Array<Record<string, unknown>> }>("edge", `/u/api/sessions/search?q=${encodeURIComponent(q)}&limit=${limit}`);
    return (Array.isArray(r?.results) ? r.results : []).flatMap((x): SessionSearchHit[] => {
      if (!x || typeof x.session_id !== "string" || !x.session_id) return [];
      const at = typeof x.last_active === "number" ? x.last_active : typeof x.last_active === "string" ? Date.parse(x.last_active) / 1000 : NaN;
      return [{ sessionId: x.session_id, title: typeof x.title === "string" && x.title ? stripProtocolMarkers(x.title) || null : null, snippet: typeof x.snippet === "string" ? stripProtocolMarkers(x.snippet) : "",
        role: x.role === "user" || x.role === "assistant" ? x.role : null, lastActive: Number.isFinite(at) ? at : null }];
    });
  }
  /** Processes running in the background on the instance, each with the chat that started it. */
  async backgroundProcesses(): Promise<BackgroundProcess[]> {
    const r = await this.request<{ processes?: BackgroundProcess[] }>("edge", "/u/hermes-cloud/background");
    return Array.isArray(r?.processes) ? r.processes.filter((p) => p && typeof p.id === "string" && typeof p.command === "string") : [];
  }
  /** Running background processes plus the ones that ended in the last few minutes (older instances: no `finished`). */
  async backgroundTasks(): Promise<{ running: BackgroundProcess[]; finished: FinishedBackgroundProcess[] }> {
    const r = await this.request<{ processes?: BackgroundProcess[]; finished?: FinishedBackgroundProcess[] }>("edge", "/u/hermes-cloud/background");
    const ok = (p: unknown): boolean => !!p && typeof (p as BackgroundProcess).id === "string" && typeof (p as BackgroundProcess).command === "string";
    return {
      running: Array.isArray(r?.processes) ? r.processes.filter(ok) : [],
      finished: Array.isArray(r?.finished) ? r.finished.filter(ok) : [],
    };
  }
  /** The app's Stop on a running background process (202; 404 once it is no longer running). The agent hears about it on its next turn. */
  stopBackgroundProcess(id: string) {
    return this.request<{ id: string; stopping: boolean }>("edge", `/u/hermes-cloud/background/${encodeURIComponent(id)}/stop`, { method: "POST", json: {} });
  }
  /** Active run, pending approvals and the journal cursor of one session (sidecar). */
  sessionState(id: string) { return this.request<SessionState>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/state`); }
  // ---------- "What Vixi knows": memory tree + skills tree (sidecar knowledge.py) ----------
  memory() { return this.request<MemoryOverview>("edge", KNOW + "/memory"); }
  memoryNode(path: string) { return this.request<{ node: MemNode }>("edge", `${KNOW}/memory/node${qs({ path })}`); }
  memorySearch(q: string) { return this.request<{ results: MemorySearchResult[] }>("edge", `${KNOW}/memory/search${qs({ q })}`); }
  addMemoryFact(path: string, text: string) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/fact", { method: "POST", json: { path, text } }); }
  /** `text` = the exact current fact. */
  editMemoryFact(path: string, text: string, newText: string) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/fact", { method: "PATCH", json: { path, text, new_text: newText } }); }
  /** `init.keepalive`: the request outlives the page (a delete sent as the tab is hidden or closed). */
  deleteMemoryFact(path: string, text: string, init?: Pick<RequestInit, "keepalive">) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/fact", { method: "DELETE", json: { path, text }, ...init }); }
  /** Privacy, the day a fact is for, and keep for good / temporary. Only the fields given are changed. */
  setMemoryFactMeta(path: string, text: string, meta: FactMetaPatch) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/fact/meta", { method: "PATCH", json: { path, text, ...meta } }); }
  memoryArchive() { return this.request<{ archived: ArchivedFact[] }>("edge", KNOW + "/memory/archive"); }
  /** `id` = the archived row's id (or its exact text when the id is empty). */
  restoreArchivedFact(id: string) { return this.request<{ node: MemNode; archived: ArchivedFact[] }>("edge", KNOW + "/memory/archive/restore", { method: "POST", json: { id } }); }
  deleteArchivedFact(id: string) { return this.request<{ ok: boolean; archived: ArchivedFact[] }>("edge", KNOW + "/memory/archive", { method: "DELETE", json: { id } }); }
  moveMemoryFact(path: string, text: string, toPath: string) { return this.request<{ ok: boolean; to: string }>("edge", KNOW + "/memory/fact/move", { method: "POST", json: { path, text, to_path: toPath } }); }
  setMemorySummary(path: string, summary: string) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/node", { method: "PATCH", json: { path, summary } }); }
  /** Deletes the node and everything under it. */
  deleteMemoryNode(path: string) { return this.request<{ ok: boolean; deleted: string[] }>("edge", `${KNOW}/memory/node${qs({ path })}`, { method: "DELETE" }); }
  /** Rename or re-parent a node with its children. */
  moveMemoryNode(path: string, toPath: string) { return this.request<{ ok: boolean; to: string }>("edge", KNOW + "/memory/move", { method: "POST", json: { path, to_path: toPath } }); }
  /** `into` keeps the facts; `path` goes. */
  mergeMemoryNode(path: string, into: string) { return this.request<{ node: MemNode }>("edge", KNOW + "/memory/merge", { method: "POST", json: { path, into } }); }
  /** The export file as a Response (read `.blob()` / `.text()`; the name is in content-disposition). */
  exportMemory(format: "md" | "json") { return this.raw("edge", `${KNOW}/memory/export${qs({ format })}`); }
  importMemory(data: MemoryExport | unknown) { return this.request<MemoryImportResult>("edge", KNOW + "/memory/import", { method: "POST", json: data }); }
  /** Memory review (F3): status, start one (proposals only), apply the approved ids, snooze the offer, keep the other fact. */
  memoryReview() { return this.request<MemoryReviewStatus>("edge", KNOW + "/memory/review"); }
  startMemoryReview() { return this.request<MemoryReviewStatus>("edge", KNOW + "/memory/review", { method: "POST", json: {} }); }
  applyMemoryReview(approve: string[], dismiss: string[] = []) { return this.request<MemoryReviewStatus>("edge", KNOW + "/memory/review/apply", { method: "POST", json: { approve, dismiss } }); }
  snoozeMemoryReview(days = 30) { return this.request<MemoryReviewStatus>("edge", KNOW + "/memory/review/snooze", { method: "POST", json: { days } }); }
  swapMemoryReview(id: string) { return this.request<MemoryReviewStatus>("edge", KNOW + "/memory/review/swap", { method: "POST", json: { id } }); }
  resetMemory(scope: ResetScope) { return this.request<{ ok: boolean; undo: Undo }>("edge", KNOW + "/memory/reset", { method: "POST", json: { scope, confirm: "RESET" } }); }
  undoMemoryReset(id: string) { return this.request<{ ok: boolean }>("edge", KNOW + "/memory/reset/undo", { method: "POST", json: { id } }); }
  skillsTree() { return this.request<{ tree: SkillNode[]; learned: number }>("edge", KNOW + "/skills/tree"); }
  skillLeaf(path: string) { return this.request<{ leaf: SkillLeaf }>("edge", `${KNOW}/skills/leaf${qs({ path })}`); }
  /** Learned leaves only (else 400 read_only). */
  updateSkillLeaf(path: string, patch: { body?: string; description?: string; name?: string }) { return this.request<{ leaf: SkillLeaf }>("edge", KNOW + "/skills/leaf", { method: "PATCH", json: { path, ...patch } }); }
  moveSkillLeaf(path: string, toPath: string) { return this.request<{ ok: boolean; to: string }>("edge", KNOW + "/skills/move", { method: "POST", json: { path, to_path: toPath } }); }
  deleteSkillLeaf(path: string) { return this.request<{ ok: boolean }>("edge", `${KNOW}/skills/leaf${qs({ path })}`, { method: "DELETE" }); }
  /** An agent-edited shipped leaf back to its original. */
  revertSkillLeaf(path: string) { return this.request<{ leaf: SkillLeaf }>("edge", KNOW + "/skills/revert", { method: "POST", json: { path } }); }
  /** Lock (learned leaves only) or unlock (any leaf): a locked leaf cannot be changed by the agent. 503 `unavailable` when it could not be saved. */
  lockSkillLeaf(path: string, locked: boolean) { return this.request<{ leaf: SkillLeaf }>("edge", KNOW + "/skills/lock", { method: "POST", json: { path, locked } }); }

  /** The chat's devices and its default (the device node tools use when the agent names none). */
  sessionDevices(id: string) {
    return this.request<SessionDevices>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/devices`);
  }
  /** Connects a paired computer to the chat (`default: true` also makes it the default). 404 `not_found` for an unknown device. */
  connectSessionDevice(id: string, deviceId: string, opts: { default?: boolean } = {}) {
    return this.request<SessionDevices>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/devices/${encodeURIComponent(deviceId)}`,
      { method: "PUT", json: opts.default === undefined ? {} : { default: opts.default } });
  }
  /** Disconnects a computer from the chat (kept in the list as used; the agent may not use it again until reconnected). */
  disconnectSessionDevice(id: string, deviceId: string) {
    return this.request<SessionDevices>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
  }
  // ---------- Workspaces (control, docs/handoffs/workspaces-contract.md A) ----------
  /** The account's workspaces, pinned first then most recently active. `archived: true` includes archived ones. */
  workspaces(opts: { archived?: boolean } = {}) {
    return this.request<{ workspaces: WorkspaceSummary[] }>("api", `/v1/workspaces${opts.archived ? "?archived=1" : ""}`).then((r) => r.workspaces ?? []);
  }
  workspace(id: string) { return this.request<{ workspace: WorkspaceDetail }>("api", `/v1/workspaces/${encodeURIComponent(id)}`).then((r) => r.workspace); }
  /** Creates a workspace (and its todo list) and assigns `sessionIds`. 409 `limit` at 200 workspaces. */
  createWorkspace(body: CreateWorkspaceBody) {
    return this.request<{ workspace: WorkspaceDetail }>("api", "/v1/workspaces", { method: "POST", json: body }).then((r) => r.workspace);
  }
  updateWorkspace(id: string, patch: UpdateWorkspaceBody) {
    return this.request<{ workspace: WorkspaceDetail }>("api", `/v1/workspaces/${encodeURIComponent(id)}`, { method: "PATCH", json: patch }).then((r) => r.workspace);
  }
  /** Deletes a workspace: its chats stay (unassigned), its todo list is kept (unlinked). */
  deleteWorkspace(id: string) { return this.request<{ ok: true }>("api", `/v1/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  /** Replaces the brief. 409 `version_conflict` when `expectedVersion` is not the current version. */
  setWorkspaceBrief(id: string, brief: WorkspaceBrief, expectedVersion?: number) {
    return this.request<{ workspace: WorkspaceDetail }>("api", `/v1/workspaces/${encodeURIComponent(id)}/brief`,
      { method: "PUT", json: expectedVersion === undefined ? { brief } : { brief, expectedVersion } }).then((r) => r.workspace);
  }
  /** Restores an old brief version (as a new version). */
  revertWorkspaceBrief(id: string, version: number) {
    return this.request<{ workspace: WorkspaceDetail }>("api", `/v1/workspaces/${encodeURIComponent(id)}/brief/revert`, { method: "POST", json: { version } }).then((r) => r.workspace);
  }
  workspaceBriefVersions(id: string) {
    return this.request<{ versions: WorkspaceBriefVersion[] }>("api", `/v1/workspaces/${encodeURIComponent(id)}/brief/versions`).then((r) => r.versions ?? []);
  }
  /** Moves a chat into a workspace (`null` removes it from its workspace). Works before the instance has reported the chat. */
  setSessionWorkspace(sessionId: string, workspaceId: string | null) {
    return this.request<{ sessionId: string; workspace: SessionWorkspace | null }>("api", `/v1/sessions/${encodeURIComponent(sessionId)}/workspace`, { method: "PUT", json: { workspaceId } });
  }
  workspaceSuggestions(sessionId?: string) {
    return this.request<{ suggestions: WorkspaceSuggestion[] }>("api", `/v1/workspace-suggestions${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ""}`).then((r) => r.suggestions ?? []);
  }
  /** Accepts a suggestion: an existing workspace gets the chat; a new one is created (override name/emoji) with the chat and its related chats. */
  acceptWorkspaceSuggestion(sessionId: string, override: { name?: string; emoji?: string } = {}) {
    return this.request<{ workspace: WorkspaceDetail }>("api", `/v1/workspace-suggestions/${encodeURIComponent(sessionId)}/accept`, { method: "POST", json: override }).then((r) => r.workspace);
  }
  dismissWorkspaceSuggestion(sessionId: string) {
    return this.request<{ ok: true }>("api", `/v1/workspace-suggestions/${encodeURIComponent(sessionId)}/dismiss`, { method: "POST", json: {} });
  }

  /** Records where a new session executes. First write wins: the stored origin comes back. */
  setSessionOrigin(id: string, origin: Origin) {
    return this.request<{ origin: Origin }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/meta`, { method: "PUT", json: { origin } });
  }
  /** Starts a run without holding its stream (follow it with `attach`). 409 `run_active` (see `runActiveId`) while one is going. */
  async sendMessage(id: string, message: string, opts: { attachments?: string[]; metadata?: Record<string, unknown> } = {}): Promise<{ runId: string }> {
    const json: Record<string, unknown> = { message };
    if (opts.attachments?.length) json.attachments = opts.attachments;
    if (opts.metadata && Object.keys(opts.metadata).length) json.metadata = opts.metadata;
    try {
      return await this.request<{ runId: string }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/messages`, { method: "POST", json });
    } catch (e) { throw withRunActive(e); }
  }
  /**
   * Continues a turn that a restart of Vixi cut off (the Continue on its notice). The prompt lives on the instance, not
   * here; follow the run with `attach` like after `sendMessage`. 409 `run_active` while something runs, 409
   * `nothing_to_resume` when the chat has moved on.
   */
  async resumeSession(id: string): Promise<{ runId: string }> {
    try {
      return await this.request<{ runId: string }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/resume`, { method: "POST", json: {} });
    } catch (e) { throw withRunActive(e); }
  }
  /**
   * Follows a session live from any device: replays the journal after `opts.after` (seq), then tails it. After a drop,
   * or ~35 s without a byte (the stream sends a keepalive every 15 s), it reconnects from the last seen seq
   * (Last-Event-ID) with a small jittered backoff, and at once when the network or the page comes back, until
   * `opts.signal` aborts; it resolves then.
   * Each event carries its `seq`. The stream does not end at a run's end: the caller aborts when it has what it needs.
   * Throws (without retrying) on 401/403/404/405: not this account's session, or an instance without /stream.
   */
  async attach(sessionId: string, onEvent: (e: SeqChatEvent) => void, opts: AttachOpts = {}): Promise<void> {
    const { watchRun } = opts;
    const idleMs = opts.idleMs ?? ATTACH_IDLE_MS;
    const graceMs = opts.graceMs ?? ATTACH_GRACE_MS;
    let last = typeof opts.after === "number" && opts.after > 0 ? opts.after : 0;
    let terminal = false;
    /** 0 following; 1 the instance says the run is gone, replay once; 2 that replay is running. */
    let phase = 0;
    const path = `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/stream`;
    const signal = opts.signal ?? new AbortController().signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The run check: quiet for `idleMs` and the instance is asked whether the run still exists. It only decides "the run
    // is gone"; a dead connection is the stream watchdog's business (no bytes, keepalives included, for ~35 s).
    const arm = (c: StreamConn) => {
      if (!watchRun || terminal || phase === 1) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (terminal || c.signal.aborted) return;
        if (phase === 2) { c.reconnect(); return; } // the replay had its moment
        if (await this.runGone(sessionId, watchRun)) { if (!terminal && !c.signal.aborted) { phase = 1; c.reconnect(); } } else arm(c);
      }, phase === 2 ? graceMs : idleMs);
    };
    let lost = false;
    try {
      await resilientSse({
        signal, minMs: ATTACH_RECONNECT_MIN_MS, maxMs: ATTACH_RECONNECT_MAX_MS, trackIds: false,
        ...(opts.kicks !== undefined ? { kicks: opts.kicks } : {}), ...(opts.silenceMs ? { silenceMs: opts.silenceMs } : {}),
        fatal: (e) => e instanceof HermesApiError && [401, 403, 404, 405].includes(e.status),
        open: (c) => {
          arm(c);
          const headers: Record<string, string> = { accept: "text/event-stream" };
          if (last) headers["last-event-id"] = String(last);
          return this.raw("edge", `${path}${qs({ after: last || undefined })}`, { signal: c.signal, headers }, false, this.opts.streamFetch ?? this.f);
        },
        onEvent: (sse, c) => {
          if (sse.event === "stream.interrupted") { c.reconnect(); return; } // the edge lost the instance: reconnect now
          const e = toChatEvent(sse) as SeqChatEvent;
          const fromId = sse.id !== undefined && sse.id !== "" ? Number(sse.id) : NaN;
          const fromRaw = Number((e.raw as { seq?: unknown } | null)?.seq);
          const seq = Number.isFinite(fromId) ? fromId : Number.isFinite(fromRaw) ? fromRaw : undefined;
          if (seq !== undefined) {
            if (seq <= last) return; // a replayed row we already applied
            last = seq;
            e.seq = seq;
          }
          if (watchRun && isTerminalFor(e, watchRun)) { terminal = true; clearTimeout(timer); }
          else if (phase !== 2) arm(c);
          onEvent(e);
        },
        after: () => {
          clearTimeout(timer);
          if (phase === 1) { phase = 2; return "now"; } // replay once from `last`: the terminal event may only have raced the poll
          if (phase === 2) {
            phase = 0;
            if (!terminal) { lost = true; return "stop"; }
          }
          return undefined;
        },
      });
    } finally { clearTimeout(timer); }
    if (lost && !signal.aborted) onEvent(lostRunEvent(watchRun!));
  }
  /** True when the instance says `runId` is no longer the session's active run (false when it cannot tell). */
  private async runGone(sessionId: string, runId: string): Promise<boolean> {
    try { return (await this.sessionState(sessionId)).activeRunId !== runId; } catch { return false; }
  }
  session(id: string) { return this.request<Session | { session: Session }>("edge", `/u/api/sessions/${encodeURIComponent(id)}`).then(unwrapSession); }
  /**
   * A chat's stored messages. The instance resolves the id to where the messages live (a compression continuation has its
   * own id). It must never answer with a helper's transcript (a swarm member's session): that is not this chat, so it is
   * refused with 409 `history_redirected` instead of rendered (QA-016: a refresh showed a helper's work in place of the
   * answer and its files, and a phone then re-sent the helper's last message as a new turn).
   */
  async messages(id: string): Promise<SessionMessage[]> { return (await this.messagesPage(id)).rows; }
  /**
   * One page of a chat's stored messages. `offset` counts back from the newest row (the instance's `order=latest`), so
   * `offset: 500` is the page just before the latest 500. `more`: the instance says older rows exist (QA-030).
   * Messages a compaction archived stay in the chat (`include_compacted`, context DESIGN UX-1): the instance's deduped
   * display read, the archived rows marked `vixi_compacted` and the live summary carrier `vixi_summary` (patch p35).
   */
  async messagesPage(id: string, opts: { offset?: number; limit?: number } = {}): Promise<{ rows: SessionMessage[]; more: boolean }> {
    // An explicit limit switches the instance's default order to oldest-first: `order=latest` keeps it the newest rows
    // (the browsing poll's 200 rows were the chat's first 200 in any chat longer than that).
    const q = ["inline_images=false", "include_compacted=true", ...(opts.limit ? [`limit=${opts.limit}`, "order=latest"] : []), ...(opts.offset ? [`offset=${opts.offset}`] : [])].join("&");
    const r = await this.request<{ data?: SessionMessage[]; messages?: SessionMessage[]; items?: SessionMessage[]; session_id?: unknown; pagination?: { limit?: unknown; returned?: unknown; total?: unknown; offset?: unknown } } | SessionMessage[]>("edge", `/u/api/sessions/${encodeURIComponent(id)}/messages?${q}`);
    const rows = Array.isArray(r) ? r : r.data ?? r.messages ?? r.items ?? [];
    const resolved = !Array.isArray(r) && typeof r.session_id === "string" ? r.session_id : null;
    if (resolved && resolved !== id && await this.isHelperSession(resolved, rows)) {
      throw new HermesApiError(409, HISTORY_REDIRECTED, "This chat's history could not be loaded right now. Try again in a moment.");
    }
    const pg = Array.isArray(r) ? undefined : r.pagination;
    const offset = Number(pg?.offset ?? opts.offset ?? 0);
    const more = typeof pg?.total === "number" ? offset + rows.length < pg.total
      : typeof pg?.limit === "number" && pg.limit > 0 && rows.length >= pg.limit;
    return { rows, more };
  }
  /** A swarm helper's session: upstream source `subagent`, or a transcript that opens with the swarm's run context.
   *  A session's source never changes, so each resolved id is looked up once (a compressed chat's tip is read on every
   *  history load and on the 2.5 s browser poll). */
  private async isHelperSession(sid: string, rows: SessionMessage[]): Promise<boolean> {
    const first = rows.find((m) => m.role === "user");
    if (first && typeof first.content === "string" && /^\s*RUN CONTEXT \(run /.test(first.content)) return true;
    const known = this.helperSources.get(sid);
    if (known !== undefined) return known;
    try {
      const helper = (await this.session(sid)).source === "subagent";
      if (this.helperSources.size > 200) this.helperSources.clear();
      this.helperSources.set(sid, helper);
      return helper;
    } catch {
      return false;   // not cached: the next load asks again
    }
  }
  private readonly helperSources = new Map<string, boolean>();
  /** Recorded outcomes of the session's turns that did not complete normally (stopped, interrupted, failed), oldest
   *  first. [] on instances without the route (404/405) or on any error: history then renders as before. */
  async sessionRuns(id: string): Promise<RunOutcome[]> {
    try {
      const r = await this.request<{ runs?: RunOutcome[] }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/runs`);
      return Array.isArray(r?.runs) ? r.runs : [];
    } catch {
      return [];
    }
  }
  /**
   * The whole output of a tool step whose history row came as a preview (`ToolResult.partial`), parsed like any result.
   * Cached per row (a row never changes); a failed read is not cached, so opening the step again retries.
   */
  toolOutput(ref: { sessionId: string; messageId: string }): Promise<ToolResult> {
    const key = `${ref.sessionId}\u0000${ref.messageId}`;
    let p = this.toolOutputs.get(key);
    if (!p) {
      p = this.request<{ content?: unknown }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(ref.sessionId)}/tool-output/${encodeURIComponent(ref.messageId)}`)
        .then((r) => parseToolResult(r?.content));
      if (this.toolOutputs.size > 64) this.toolOutputs.delete(this.toolOutputs.keys().next().value!);
      this.toolOutputs.set(key, p);
      p.catch(() => this.toolOutputs.delete(key));
    }
    return p;
  }
  private readonly toolOutputs = new Map<string, Promise<ToolResult>>();
  /** A chat's stored messages and its run outcomes, fetched together (render with them so a stopped turn stays "Stopped").
   *  `changes: true` also fetches the chat's file change records (docs/CODING.md); `changes` is [] otherwise.
   *  `limit`: only the newest that many rows (a chat opens on its latest page; older pages come by `messagesPage` offset). */
  async history(id: string, opts: { changes?: boolean; limit?: number } = {}): Promise<{ messages: SessionMessage[]; runs: RunOutcome[]; changes: ChangeRecord[]; more: boolean }> {
    const [page, runs, changes] = await Promise.all([this.messagesPage(id, opts.limit ? { limit: opts.limit } : {}), this.sessionRuns(id), opts.changes ? this.sessionChanges(id) : Promise.resolve([])]);
    return { messages: page.rows, runs, changes, more: page.more };
  }
  /**
   * The chat's approval cards as the instance journaled them, each with how it ended (`GET /hermes-cloud/sessions/:id/approvals`):
   * a reload puts the answered ones back in the turns that raised them (the stored transcript does not carry cards).
   * [] on instances without the route or on any error.
   */
  async sessionApprovals(id: string): Promise<StoredApproval[]> {
    try {
      const r = await this.request<{ cards?: unknown }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/approvals`);
      return storedApprovals(r?.cards);
    } catch {
      return [];
    }
  }
  /** The chat's file change records (last 5, oldest first). [] on instances without the route (404/405) or on any error. */
  async sessionChanges(id: string): Promise<ChangeRecord[]> {
    try {
      const r = await this.request<{ changes?: unknown }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/changes`);
      return cleanChanges(r?.changes);
    } catch {
      return [];
    }
  }
  /** One file's unified diff in a change record (text capped at 200 KB; binary files give "" and `binary: true`). */
  changeDiff(id: string, cid: string, path: string) {
    return this.request<ChangeDiff>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/changes/${encodeURIComponent(cid)}/diff${qs({ path })}`);
  }
  /** Undoes a change record. 409s come back typed (`conflict` → retry with cascade, `changed_since` → force, `busy`). */
  async undoChange(id: string, cid: string, opts: { cascade?: boolean; force?: boolean } = {}): Promise<ChangeActionResult> {
    try {
      return changeActionResult(await this.request<unknown>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/changes/${encodeURIComponent(cid)}/undo`, { method: "POST", json: opts }), "undone");
    } catch (e) {
      return changeActionResult(e, "undone");
    }
  }
  /** Redoes an undone change record (same result shapes as undoChange). */
  async redoChange(id: string, cid: string, opts: { force?: boolean } = {}): Promise<ChangeActionResult> {
    try {
      return changeActionResult(await this.request<unknown>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/changes/${encodeURIComponent(cid)}/redo`, { method: "POST", json: opts }), "redone");
    } catch (e) {
      return changeActionResult(e, "redone");
    }
  }
  createSession(title?: string) { return this.request<Session | { session: Session }>("edge", "/u/api/sessions", { method: "POST", json: title ? { title } : {} }).then(unwrapSession); }
  /** `keepalive` lets the DELETE outlive a closing tab (a deferred delete flushed on pagehide). */
  deleteSession(id: string, opts: { keepalive?: boolean } = {}) {
    return this.request<void>("edge", `/u/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE", ...(opts.keepalive ? { keepalive: true } : {}) });
  }
  /** Pin a chat to the top of the list (or unpin). The instance keeps the flag (`pinned` on its session rows). */
  pinSession(id: string, pinned: boolean) { return this.request<Session | { session: Session }>("edge", `/u/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", json: { pinned } }).then(unwrapSession); }
  /** Archive a chat (it leaves the list and control's index, nothing is deleted) or bring it back. */
  archiveSession(id: string, archived: boolean) { return this.request<Session | { session: Session }>("edge", `/u/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", json: { archived } }).then(unwrapSession); }
  /** The archived chats, newest first (sidecar reads the instance store: the list endpoints leave them out). */
  async archivedSessions(): Promise<Session[]> {
    const r = await this.request<{ sessions?: Session[] }>("edge", "/u/hermes-cloud/sessions/archived");
    return Array.isArray(r?.sessions) ? r.sessions.filter((x) => x && typeof x.id === "string").map(cleanSession) : [];
  }
  renameSession(id: string, title: string) { return this.request<Session | { session: Session }>("edge", `/u/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", json: { title } }).then(unwrapSession); }

  /**
   * Stops a running turn (`run_id` arrives on every chat event) and closes every background process the chat started on
   * the cloud computer (they are listed "stopped by you"; commands on the person's own computer keep running). Closing the SSE stream alone is not enough
   * behind the edge: the instance only notices the disconnect on its next write, so the run keeps the slot busy.
   * Returns false while the run is not active yet (409 run_not_active) so callers can retry.
   */
  async stopRun(runId: string): Promise<boolean> {
    try {
      await this.request<unknown>("edge", `/u/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", json: {} });
      return true;
    } catch (e) {
      if (e instanceof HermesApiError && e.status === 409) return false;
      throw e;
    }
  }

  /**
   * Sends text to a running turn (upstream steer: Vixi reads it after its current step, in the same turn; no restart).
   * True once the run took it. False when the run cannot take it now (not running yet, waiting on an approval, or over:
   * 404/409): queue the text as the next message instead. If the turn ends before reading it, its terminal event
   * carries the text back (`pendingSteerOf`).
   */
  async steerRun(runId: string, text: string): Promise<boolean> {
    try {
      await this.request<unknown>("edge", `/u/v1/runs/${encodeURIComponent(runId)}/steer`, { method: "POST", json: { text } });
      return true;
    } catch (e) {
      if (e instanceof HermesApiError && (e.status === 409 || e.status === 404)) return false;
      throw e;
    }
  }

  /**
   * "Send now" (patch p16): ends the running turn at once. The step in flight finishes, every call the model had planned after
   * it is skipped (never started), a running command is handed to the background list, and nothing goes on as a background
   * turn (the QA-019 background turn is retired: owner incident 2026-11-22). The run ends `run.cancelled` with its partial
   * answer (a steer it never read comes back as `pending_steer`), so the message goes as the next turn. Unlike stopRun, which
   * also closes the chat's background processes.
   * True once the run took it. False when it is not running here (not started, or already over: 409): send when it ends.
   * Null when the instance predates the route (404/405): fall back to stopRun.
   */
  async interruptRun(runId: string): Promise<boolean | null> {
    try {
      await this.request<unknown>("edge", `/u/v1/runs/${encodeURIComponent(runId)}/interrupt`, { method: "POST", json: {} });
      return true;
    } catch (e) {
      if (e instanceof HermesApiError && e.status === 409) return false;
      if (e instanceof HermesApiError && (e.status === 404 || e.status === 405) && e.code !== "run_not_active") return null;
      throw e;
    }
  }

  /** This chat's answer timers (answer-timer.ts): the countdown of every open card and the chat's setting. */
  answerTimer(sessionId: string) {
    return this.request<AnswerTimerState>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/answer-timer`);
  }
  /** The person is reading: the chat's open cards (or just `ids`) keep still for `holdMs`. Returns the fresh state. */
  /**
   * Holds cards' clocks for this chat. `mode: "seen"` (helper approvals, SWARM §14.1): the card is on a screen, so its
   * clock COUNTS (with no screen showing it nothing counts); without it, a hold pauses the clock while you read.
   */
  holdAnswerTimer(sessionId: string, ids?: string[], opts: { mode?: "seen" } = {}) {
    return this.request<AnswerTimerState>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/answer-timer`, {
      method: "POST", json: { hold: true, ...(ids?.length ? { ids } : {}), ...(opts.mode ? { mode: opts.mode } : {}) },
    });
  }
  /** Turn the answer timer on/off or change its seconds: for one chat (null clears its own choice) or, without a chat, the default. */
  setAnswerTimer(sessionId: string | null, body: { enabled?: boolean | null; seconds?: number | null }) {
    return this.request<AnswerTimerState>("edge", sessionId
      ? `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/answer-timer` : "/u/hermes-cloud/answer-timer", { method: "PUT", json: body });
  }

  /**
   * Edit an earlier message: cuts the chat back to just before your message `messageId` (a stored id from `messages`).
   * That message and every later turn leave the chat (upstream rewind; the instance keeps them recoverable); then send
   * the edited text with `chat` / `sendMessage`. 409 `run_active` / `helpers_running` while Vixi works in the chat,
   * 409 `not_rewindable` when the message can no longer be changed (summarized away, or already cut).
   */
  rewindSession(id: string, messageId: number) {
    return this.request<SessionRewind>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/rewind`, { method: "POST", json: { message_id: messageId } });
  }
  /** Branch from a message: a NEW chat; the chat it came from is left as it was.
   *  Default (older clients): everything BEFORE your message `messageId`, `text` = that message (put it in the new chat's composer).
   *  `through: true` ("Fork chat from here" under an answer): `messageId` is the user message that started the answer, and the new
   *  chat holds that whole turn, the answer included (the last answer: the whole chat); `text` is "" (the composer stays empty). */
  async branchSession(id: string, messageId: number, opts: { title?: string; through?: boolean } | string = {}): Promise<SessionBranch> {
    const o = typeof opts === "string" ? { title: opts } : opts;
    const r = await this.request<{ session: Session; text?: string; source_session_id?: string }>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(id)}/branch`, {
      method: "POST", json: { message_id: messageId, ...(o.title ? { title: o.title } : {}), ...(o.through ? { through: true } : {}) },
    });
    return { session: unwrapSession(r), text: typeof r.text === "string" ? r.text : "" };
  }
  /** A fork joins its parent's workspace and project (control does it with the fork's first report; this is the same call, idempotent,
   *  so the app has the answer at once). `project.parentMode` "worktree": give the fork its own worktree (factory.tsx bindChatToProject). */
  inheritSession(childId: string, fromId: string) {
    return this.request<{ sessionId: string; workspace: SessionWorkspace | null; project: { projectId: string; repoId: string | null; parentMode: string } | null }>(
      "api", `/v1/sessions/${encodeURIComponent(childId)}/inherit`, { method: "PUT", json: { from: fromId } });
  }

  /**
   * Answers an `approval.request` from the chat stream (a helper's card too: the instance routes it by request id). A card
   * that is no longer waiting says why: `answered` (the answer timer, Auto or another device got there first, with that
   * answer) or `expired` (nothing will run: the wait ended or the turn is over).
   */
  async answerApproval(runId: string, choice: ApprovalChoice, requestId?: string | null, generation?: number, reason?: string): Promise<ApprovalAnswerResult> {
    try {
      await this.request<unknown>("edge", `/u/v1/runs/${encodeURIComponent(runId)}/approval`, {
        method: "POST", json: requestId ? { choice, request_id: requestId, ...(generation !== undefined ? { execution_generation: generation } : {}), ...(reason ? { reason: reason.slice(0, 2000) } : {}) } : { choice },
      });
      return { ok: true };
    } catch (e) {
      if (!(e instanceof HermesApiError) || e.status !== 409) throw e;
      return approvalRefusal(e);
    }
  }

  /** {@link answerApproval} as a yes/no: false when the card was no longer waiting. */
  async respondApproval(runId: string, choice: ApprovalChoice, requestId?: string | null, generation?: number): Promise<boolean> {
    return (await this.answerApproval(runId, choice, requestId, generation)).ok;
  }

  /** The instance's approval mode (from Settings), and this chat's override when `sessionId` is given. */
  approvalState(sessionId?: string | null) {
    const q = sessionId ? `?session=${encodeURIComponent(sessionId)}` : "";
    return this.request<ApprovalState>("edge", `/u/hermes-cloud/approvals${q}`);
  }
  /** Per-chat override ("manual" = ask every time, "auto" = don't ask); null follows Settings. */
  setSessionApprovalMode(sessionId: string, mode: SessionApprovalMode) {
    return this.request<ApprovalState>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/approval-mode`, { method: "PUT", json: { mode } });
  }
  /** This chat's model choice (named options only, never model ids); null = a chat not created yet (options + default). */
  sessionModel(sessionId: string | null) {
    return this.request<ModelChoiceState>("edge", sessionId ? `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/model` : "/u/hermes-cloud/model");
  }
  /** This chat's context window and usage (the ring under the input). A passive read: it never wakes a sleeping instance. */
  sessionContext(sessionId: string) {
    return this.request<ContextMeter>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/context`, { headers: { "x-hermes-no-wake": "1" } });
  }
  /** Set (or clear with null) this chat's compaction threshold override in tokens; returns the updated ContextMeter. */
  setSessionCompactionLimit(sessionId: string, compactAtTokens: number | null) {
    return this.request<ContextMeter>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/context`, {
      method: "PUT", json: { compact_at_tokens: compactAtTokens },
    });
  }
  /** Pick a named model option for this chat; null = back to the plan's default (keeps the chat's history). */
  setSessionModel(sessionId: string, tier: SessionModelTier) {
    return this.request<ModelChoiceState>("edge", `/u/hermes-cloud/sessions/${encodeURIComponent(sessionId)}/model`, { method: "PUT", json: { tier } });
  }
  /** Asks a running instance to re-read Settings now (fire-and-forget after changing reviewMode). */


  /**
   * Streams one agent turn. Resolves when the run ends. `attachments`: uploaded file ids (docs/FILES.md §3).
   * `metadata`: per-turn context for the sidecar, e.g. `{ edu: { mode: "socratic", setId } }` (education contract §4).
   * `opts.idempotencyKey`: a stable id per user message; the instance answers a repeat with 409 `duplicate_message`
   * (`isDuplicateMessage`) instead of running it twice. `opts.onAccepted`: the instance took the message (the response
   * started): from here on a failure of this stream is not a failure of the run, so follow it with `attach`.
   * `opts.idleMs`: no bytes for this long after that and it throws `StreamStalledError` (default 90 s; 0 = never).
   * A run already going in the session (started on another device) throws 409 `run_active`: `runActiveId(e)` names it; attach instead.
   */
  async chat(
    sessionId: string, message: string, onEvent: (e: ChatEvent) => void, signal?: AbortSignal, attachments?: string[], metadata?: Record<string, unknown>,
    opts: { idempotencyKey?: string; onAccepted?: () => void; idleMs?: number } = {},
  ): Promise<void> {
    const json: Record<string, unknown> = { message };
    if (attachments?.length) json.attachments = attachments;
    if (metadata && Object.keys(metadata).length) json.metadata = metadata;
    // Liveness: a stream that goes quiet for `idleMs` (a dead connection that never errors: sleep, a NAT timeout) is
    // dropped with StreamStalledError. The run itself goes on; the caller follows it with `attach` from its last seq.
    const idleMs = opts.idleMs ?? CHAT_IDLE_MS;
    const conn = new AbortController();
    const onAbort = () => conn.abort();
    if (signal?.aborted) conn.abort(); else signal?.addEventListener("abort", onAbort, { once: true });
    let lastBeat = Date.now();
    let stalled = false;
    let accepted = false;
    const dog = idleMs > 0 ? setInterval(() => {
      if (accepted && Date.now() - lastBeat >= idleMs) { stalled = true; conn.abort(); }
    }, Math.max(5, idleMs / 5)) : undefined;
    try {
      const res = await this.raw("edge", `/u/api/sessions/${encodeURIComponent(sessionId)}/chat/stream`, {
        method: "POST", json, signal: conn.signal, headers: { accept: "text/event-stream", ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}) },
      }, false, this.opts.streamFetch ?? this.f).catch((e) => { throw withRunActive(e); });
      accepted = true;
      lastBeat = Date.now();
      opts.onAccepted?.();
      await readSse(res, (e) => onEvent(toChatEvent(e)), conn.signal, () => { lastBeat = Date.now(); });
      if (stalled && !signal?.aborted) throw new StreamStalledError();
    } catch (e) {
      if (stalled && !signal?.aborted) throw new StreamStalledError();
      throw e;
    } finally {
      if (dog) clearInterval(dog);
      signal?.removeEventListener("abort", onAbort);
    }
  }


}
