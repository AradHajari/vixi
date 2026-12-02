// Core transport, token lifecycle, refresh locking, and sub-API composition (BE-22).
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
import { UserAgentsApi } from "../user-agents";
import { ShopifyApi } from "../shopify";
import { uploadFile, type UploadOptions, type UploadSource } from "../files";
import { mediaJobPath, type MediaJob, type TitleCard } from "../media";
import { type BrowserFrame } from "../activity";
import { changeActionResult, cleanChanges, type ChangeActionResult, type ChangeDiff, type ChangeRecord } from "../changes";
import { mergePairedComputers } from "../computers";
import { SwarmLiveApi } from "../helper-live";
import { AccountEvents } from "../account-events";
import { ScreensApi, type StreamScreensOptions } from "../screens";
import {
  abortableSleep, approvalOf, BROWSER_PATH, CHAT_IDLE_MS, cleanSession, filePath, followCursor,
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


export class ClientBase {
  protected tokens: Tokens | null = null;
  protected refreshing: Promise<void> | null = null;
  protected f: typeof fetch;
  user: User | null = null;
  /** `notice` of the last sign-in (e.g. "password_cleared"); the UI reads it once after signing in. */
  lastNotice: AuthResult["notice"] | null = null;
  /** Vixi AI for Work endpoints (docs/enterprise/CONTRACT.md §2). */
  work = new WorkApi((path, init) => this.request("api", path, init ?? {}), (path) => this.raw("api", path));
  /** Software factory: projects, GitHub, coding routes, the computer bridge (factory.ts). */
  factory = new FactoryApi((path, init) => this.request("api", path, init ?? {}), (path, init) => this.request("edge", path, init ?? {}), () => this.f);
  /** Shopify Store Ops (docs/SHOPIFY.md "User API"). */
  shopify = new ShopifyApi((path, init) => this.request("api", path, init ?? {}));
  /** Calendar, Todos and Automations (docs/TIME.md §6). */
  time = new TimeApi((path, init) => this.request("api", path, init ?? {}));
  /** Personal always-on agents (docs/AGENTS.md). */
  agents = new UserAgentsApi((path, init) => this.request("api", path, init ?? {}));
  /** Swarm runs, boards and mail (docs/SWARM.md §7), plus the §14 live routes (asks, watch, full transcript, no-wake reads). */
  // Lazy events getter: `events` is initialised after this field. watchLoop pauses on an asleep instance and resumes on
  // the account socket's `open` / `instance: running` signals.
  swarm = new SwarmLiveApi((path, init) => this.request("edge", path, init ?? {}), () => this.events);
  /**
   * Typed account events of the realtime socket (docs/SWARM.md §14.2): `events.on("swarm.ask", cb)` gets every parsed
   * body; `events.onSocket("open", cb)` every (re)open. Fed by `connect()` (in addition to its `onFrame`).
   */
  events = new AccountEvents();
  /** Live screens of paired computers (docs/SCREEN-VIEW.md). */
  screens = new ScreensApi({
    get: (path) => this.request<unknown>("edge", path),
    post: (path, body) => this.request<unknown>("edge", path, { method: "POST", json: body }),
    stream: (path, signal) => this.raw("edge", path, { signal, headers: { accept: "text/event-stream" } }, false, this.opts.streamFetch ?? this.f),
    edgeUrl: () => this.opts.edgeUrl,
  });

  constructor(public opts: ClientOptions) {
    // Cast: React Native's global fetch typings declare different overloads than lib.dom.
    this.f = opts.fetch ?? (((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch);
    this.openPeers();
  }

  // ---------- other windows / tabs of the same app ----------
  /** Windows and tabs of one origin tell each other when they stored new tokens or signed out, so none keeps a rotated-away refresh token. */
  private peers: { postMessage(m: unknown): void } | null = null;
  private openPeers() {
    const BC = (globalThis as { BroadcastChannel?: new (n: string) => { onmessage: ((e: { data: unknown }) => void) | null; postMessage(m: unknown): void; unref?: () => void } }).BroadcastChannel;
    if (!BC) return;
    try {
      const ch = new BC("hermes.tokens");
      ch.onmessage = (e) => { void this.onPeer(e.data as { t?: string } | null).catch(() => undefined); };
      ch.unref?.();
      this.peers = ch;
    } catch { /* no channel: the shared lock and the stored tokens still cover refreshes */ }
  }
  private async onPeer(m: { t?: string } | null) {
    if (!this.tokens) return;
    if (m?.t === "saved") { await this.adoptStored(); return; }
    if (m?.t === "cleared" && (await this.opts.store.get(TOKENS_KEY).catch(() => "keep")) === null) {
      this.tokens = null;
      this.user = null;
      this.opts.onAuthChange?.(false);
    }
  }

  // ---------- token storage ----------
  async restore(): Promise<boolean> {
    const raw = await this.opts.store.get(TOKENS_KEY);
    this.tokens = raw ? (JSON.parse(raw) as Tokens) : null;
    return !!this.tokens;
  }
  get signedIn() { return !!this.tokens; }
  get deviceId() { return this.tokens?.deviceId ?? null; }
  protected async save(r: AuthResult) {
    this.tokens = { accessToken: r.accessToken, refreshToken: r.refreshToken, deviceId: r.device.id, expiresAt: Date.now() + r.expiresIn * 1000 };
    this.user = r.user;
    this.lastNotice = r.notice ?? null;
    await this.opts.store.set(TOKENS_KEY, JSON.stringify(this.tokens));
    this.peers?.postMessage({ t: "saved" });
    this.opts.onAuthChange?.(true);
    this.tokenChanged();
  }
  /** Open sockets re-authenticate in band with every new access token (contract A). */
  protected tokenListeners = new Set<(accessToken: string) => void>();
  private tokenChanged() {
    const tok = this.tokens?.accessToken;
    if (!tok) return;
    for (const fn of [...this.tokenListeners]) { try { fn(tok); } catch { /* a socket's trouble is its own */ } }
  }
  async clear() {
    this.tokens = null;
    this.user = null;
    await this.opts.store.delete(TOKENS_KEY);
    this.peers?.postMessage({ t: "cleared" });
    this.opts.onAuthChange?.(false);
  }

  protected async deviceInfo(): Promise<DeviceInfo> {
    const k = await this.opts.deviceKey();
    return { ...this.opts.device, publicKey: k.publicKey };
  }

  // ---------- core request ----------
  protected async accessToken(): Promise<string | null> {
    if (!this.tokens) return null;
    if (Date.now() > this.tokens.expiresAt - 30_000) await this.refresh();
    return this.tokens?.accessToken ?? null;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const asked = this.tokens?.refreshToken;
    this.refreshing = this.withRefreshLock(async () => {
      // Other tabs (or processes) sharing the store rotate the refresh token too. Presenting a token another tab
      // already rotated looks like theft to the server, so always start from what is stored.
      if (await this.adoptStored()) return;
      const t = this.tokens;
      if (!t) return;
      // Another window renewed while this one waited for the lock (its broadcast was adopted): nothing left to rotate.
      if (t.refreshToken !== asked && Date.now() < t.expiresAt - 30_000) return;
      const k = await this.opts.deviceKey();
      const ts = Math.floor(Date.now() / 1000);
      const res = await this.f(`${this.opts.apiUrl}/v1/auth/refresh`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceId: t.deviceId, refreshToken: t.refreshToken, ts, sig: k.sign(refreshSigningString(t.deviceId, ts)) }),
      });
      if (!res.ok) {
        if ((res.status === 401 || res.status === 403) && !(await this.adoptStored())) await this.clear();
        throw await toError(res);
      }
      await this.save((await res.json()) as AuthResult);
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  /** Switches to stored tokens if another tab rotated them; true when they are usable without a refresh. */
  private async adoptStored(): Promise<boolean> {
    const raw = await this.opts.store.get(TOKENS_KEY).catch(() => null);
    const stored = raw ? (JSON.parse(raw) as Tokens) : null;
    if (!stored || !this.tokens || stored.refreshToken === this.tokens.refreshToken || stored.deviceId !== this.tokens.deviceId) return false;
    this.tokens = stored;
    this.tokenChanged(); // another tab refreshed: this tab's socket moves to that token too
    return Date.now() < stored.expiresAt - 30_000;
  }

  /** Serializes refreshes across tabs where the Web Locks API exists (browsers); elsewhere runs directly. */
  private withRefreshLock(fn: () => Promise<void>): Promise<void> {
    const locks = (globalThis as { navigator?: { locks?: { request: (name: string, cb: () => Promise<void>) => Promise<void> } } }).navigator?.locks;
    return locks?.request ? locks.request("hermes.tokens.refresh", fn) : fn();
  }

  async request<T>(base: "api" | "edge", path: string, init: RequestInit & { json?: unknown; auth?: boolean } = {}, retried = false): Promise<T> {
    const res = await this.raw(base, path, init, retried);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async raw(base: "api" | "edge", path: string, init: RequestInit & { json?: unknown; auth?: boolean } = {}, retried = false, f = this.f): Promise<Response> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
    if (init.json !== undefined) headers["content-type"] = "application/json";
    if (init.auth !== false) {
      const tok = await this.accessToken();
      if (tok) headers.authorization = `Bearer ${tok}`;
    }
    const url = (base === "edge" ? this.opts.edgeUrl : init.credentials === "include" ? (this.opts.directApiUrl ?? this.opts.apiUrl) : this.opts.apiUrl) + path;
    // QA-084: while the instance said "in line" (429 + Retry-After), reads of it are answered here without a request,
    // so pollers (model, nodes, screens, browser view) stop hammering it until the hold ends or the instance runs.
    const method = (init.method ?? "GET").toUpperCase();
    if (base === "edge" && path.startsWith("/u/") && (method === "GET" || method === "HEAD") && Date.now() < this.instanceHoldUntil) {
      const e = new HermesApiError(429, INSTANCE_UNAVAILABLE, this.instanceHoldMessage);
      e.retryAfterMs = this.instanceHoldUntil - Date.now();
      throw e;
    }
    const res = await f(url, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
    if (res.status === 401 && init.auth !== false && this.tokens && !retried) {
      await this.refresh();
      return this.raw(base, path, init, true, f);
    }
    if (!res.ok) {
      const err = await toError(res);
      if (base === "edge" && path.startsWith("/u/") && err.status === 429 && err.code === INSTANCE_UNAVAILABLE) {
        this.instanceHoldUntil = Date.now() + Math.min(HOLD_MAX_MS, Math.max(1000, err.retryAfterMs ?? HOLD_DEFAULT_MS));
        this.instanceHoldMessage = err.message;
      }
      throw err;
    }
    return res;
  }

  private instanceHoldUntil = 0;
  private instanceHoldMessage = "Vixi AI is busy right now.";
  /** The instance is running (or the hold is otherwise over): reads of it go out again at once. */
  clearInstanceHold() { this.instanceHoldUntil = 0; }

  refreshInstanceSettings() {
    return this.request<{ ok: boolean; mode?: ReviewMode }>("edge", "/u/hermes-cloud/settings/refresh", { method: "POST", json: {} });
  }
}
