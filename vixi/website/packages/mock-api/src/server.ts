// Hermes Cloud mock server: control API (docs/API.md) + edge passthrough (/u/api/sessions*) + /v1/connect WS.
// In-memory, deterministic enough for Playwright. Never use in production.
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { verify } from "@hermes/client";
import {
  APPROVAL_FLOORS, AutoAllow, CONNECTIONS, DEFAULT_SETTINGS, NotifyPrefPatch, applyNotifyPatch, loosensAutoAllow, ROUTE_NAMES, ReviewMode, RouteOrder, chooseCodingEngine, formatMoney, isBrowserOs, isChromiumOs, methodLabel, normalizeReviewMode,
  refreshSigningString, Onboarding, pickStarters, type ApprovalState, type AuthResult, type Connection, type CredentialRequest, type Device, type DeviceInfo, type InstanceState,
  type Payment, type Role, type Settings, type ShopifyStore, type User,
  SHOPIFY_API_VERSION, SHOPIFY_DOMAINS, SHOPIFY_SCOPES, SHOPIFY_UNSUPPORTED, normalizeShopDomain,
} from "@hermes/protocol";
import { BillingError, billingRoute, createBilling } from "./billing";
import { HttpError, MOCK_PASSENGERS, createPayments } from "./payments";
import { WorkError, createWork } from "./work";
import { usageRoute } from "./usage";
import { accessState, approvalSensitivity, isLimited, isModelTier, MODEL_TIERS, PUBLIC_PLANS, REVIEW_MODES, COMPACTION_LIMIT_MAX, COMPACTION_LIMIT_MIN, type ContextMeter, type ModelChoiceState, type ModelTier } from "@hermes/protocol";
import { chartPng, createFileStore, samplePdf } from "./files";
import { createLmsFake, LMS_MOCK_TOKENS } from "./lms";
import { createEduMock, SCHOOLS_ONLY_MESSAGE } from "./edu";
import { createFeedback } from "./feedback";
import { createBrowserMock } from "./browser";
import { scenarioFor } from "./scenarios";
import { createComputers } from "./computers";
import { createScreensMock } from "./screens";
import { createWorkspacesMock } from "./workspaces";
import { createTimeMock } from "./time";
import { createUserAgentsMock } from "./user-agents";
import { createMemoryMock } from "./memory";
import { createProjectsMock } from "./projects";
import { SWARM_TRIGGER, createSwarmMock } from "./swarm";
import { createChangesMock } from "./changes";

export interface MockOptions {
  apiPort?: number;
  edgePort?: number;
  host?: string;
  /** ms from signup until the instance is "running". */
  provisionMs?: number;
  /** ms from wake until "running". */
  wakeMs?: number;
  /** delay between streamed chat chunks. */
  chunkMs?: number;
  adminEmails?: string[];
  features?: { google: boolean; apple: boolean; magicLinkEmail: boolean };
  /**
   * Vixi AI for Education classes (control's EDU_CLASSES_ENABLED; cli: MOCK_EDU_CLASSES=1). Off by default: creating
   * classes, joining by code, invites, join-code rotation and self-serve school orgs answer 404. Seeded data stays.
   */
  eduClasses?: boolean;
  /** Shopify one-tap install (control's SHOPIFY_CLIENT_ID/SECRET; cli: MOCK_SHOPIFY_OAUTH=1). Off by default, like staging. */
  shopifyOAuth?: boolean;
  /** Telegram without a manager bot (control's TELEGRAM_MANAGER_BOT_TOKEN unset; cli: MOCK_TELEGRAM_OWN=1): the guided
   *  @BotFather path. Default: the managed path (one tap in Telegram). */
  telegramOwnBot?: boolean;
  /** polls before a device-code flow completes. */
  deviceCodePolls?: number;
  /** status polls before a WhatsApp QR link "is scanned" and connects. */
  whatsappPolls?: number;
  accessTtlS?: number;
  /** time to live of a proposed payment (default 15 min, like control) */
  paymentTtlMs?: number;
  /** delay before the simulated instance captures an authorized payment */
  paymentCaptureMs?: number;
  /** "recent sign-in" window for adding a passkey / payment key (default 10 min) */
  reauthMs?: number;
  /** duration of a mock education grading job (default 3000 ms) */
  gradingMs?: number;
  log?: boolean;
}

interface UserRec extends User { password: string | null }
/** A valid zip with no entries (end-of-central-directory record only). */
const EMPTY_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
interface DeviceRec extends Device { userId: string; publicKey: string; refreshToken: string; /** last real sign-in (not refresh) */ authAt: number }
/** `content` is a string, or parts (`{type:"text"|"image_url"}`) for a user message with attachments. */
interface Msg { role: "user" | "assistant" | "tool"; content: string | unknown[]; timestamp: number; tool_calls?: unknown; tool_name?: string }
const previewOf = (c: Msg["content"]) => (typeof c === "string" ? c
  : c.map((p) => (p && typeof p === "object" && (p as { type?: unknown }).type === "text" ? String((p as { text?: unknown }).text) : "")).join(" ").replace(/<attachments>[\s\S]*/, "").trim());
interface SessionRec { id: string; title: string | null; started_at: number; last_active: number; messages: Msg[]; archived?: boolean }
interface UserState {
  instance: InstanceState;
  settings: Settings;
  /** `scopes`: an OAuth grant (default: the catalog's read set, as a first connect asks for). */
  connections: Map<string, { state: Connection["state"]; account: string | null; scopes?: string[] }>;
  /** Connect flows; `outcome` mirrors control's flow state ("Connecting…" lives in the client, never on the card). */
  flows: Map<string, { connectionId: string; polls: number; kind: string; outcome?: "complete" | "cancelled"; access?: string; bot?: string }>;
  whatsapp: { status: "idle" | "starting" | "qr" | "connected"; polls: number };
  credentialRequests: CredentialRequest[];
  requestToConnection: Map<string, string>;
  vault: Array<{ id: string; service: string; name: string; createdAt: string; lastUsedAt: string | null }>;
  sessions: SessionRec[];
  /** per-chat approval override (instance agent: /hermes-cloud/sessions/<id>/approval-mode) */
  sessionApprovals: Map<string, "manual" | "smart" | "auto">;
  /** per-chat model pick (instance agent: /hermes-cloud/sessions/<id>/model; model_choice.py). The mock plan has both tiers. */
  sessionModels: Map<string, ModelTier>;
  /** per-chat "summarize at" override in tokens (instance agent: PUT /hermes-cloud/sessions/<id>/context) */
  sessionCompaction: Map<string, number>;
  logs: string[];
  timers: NodeJS.Timeout[];
  /** Shopify Store Ops stores (the first is the default; mirrored onto the `shopify` card like control). */
  shopify: ShopifyStore[];
}

const json = (res: http.ServerResponse, status: number, body?: unknown) => {
  if (status === 204 || body === undefined) { res.writeHead(status === 200 && body === undefined ? 204 : status); res.end(); return; }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const err = (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => json(res, status, { error: { code, message, ...(details ? { details } : {}) } });
const nowIso = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Chat messages that make the mock "run" a flagged command and ask for approval. */
const DANGEROUS = /dangerous/i;
/** Chat messages that make the mock "buy" something through request_payment (docs/PAYMENTS.md). */
const PURCHASE = /\b(buy|pay)\b/i;
/** Chat messages that make the mock book a flight: a Duffel offer (merchant_api) or a card network token. */
const FLIGHT = /\bflights?\b/i;

export function createMockServer(opts: MockOptions = {}) {
  const o = {
    apiPort: opts.apiPort ?? 4010,
    edgePort: opts.edgePort ?? 4011,
    host: opts.host ?? "127.0.0.1",
    provisionMs: opts.provisionMs ?? 2500,
    wakeMs: opts.wakeMs ?? 2000,
    chunkMs: opts.chunkMs ?? 35,
    adminEmails: (opts.adminEmails ?? ["admin@hermes.test"]).map((e) => e.toLowerCase()),
    features: opts.features ?? { google: false, apple: false, magicLinkEmail: true },
    eduClasses: opts.eduClasses ?? process.env.MOCK_EDU_CLASSES === "1",
    shopifyOAuth: opts.shopifyOAuth ?? process.env.MOCK_SHOPIFY_OAUTH === "1",
    telegramOwnBot: opts.telegramOwnBot ?? process.env.MOCK_TELEGRAM_OWN === "1",
    deviceCodePolls: opts.deviceCodePolls ?? 2,
    whatsappPolls: opts.whatsappPolls ?? 3,
    accessTtlS: opts.accessTtlS ?? 900,
    paymentTtlMs: opts.paymentTtlMs ?? 15 * 60_000,
    paymentCaptureMs: opts.paymentCaptureMs ?? 400,
    reauthMs: opts.reauthMs ?? 10 * 60_000,
    gradingMs: opts.gradingMs ?? 3000,
    log: opts.log ?? false,
  };

  const users = new Map<string, UserRec>(); // by id
  const byEmail = new Map<string, string>();
  const devices = new Map<string, DeviceRec>();
  const access = new Map<string, { userId: string; deviceId: string; exp: number }>();
  /** Emailed codes per address, oldest first. Like control (claimEmailCode): a resend keeps the code already in the inbox
   *  valid, and a match uses all of them up. */
  const magic = new Map<string, string[]>();
  const MAGIC_LIVE_MAX = 15;
  const liveEmailCode = (email: string, code: unknown) => !!magic.get(email)?.includes(String(code ?? "").trim());
  /** One-time browser sign-in exchanges (enterprise SSO), traded at POST /v1/auth/oauth/exchange. */
  const exchanges = new Map<string, { userId: string; expiresAt: number; publicKey: string }>();
  const state = new Map<string, UserState>();
  const sockets = new Map<string, Set<{ ws: WebSocket; deviceId: string }>>();
  const pairCodes = new Map<string, { name: string; os: string; publicKey: string; pairingId: string; state: "pending" | "approved" | "expired"; deviceId?: string; userId?: string; expiresAt: number }>();
  // Same shape as control's codes (XXXX-XXXX, no 0/O/1/I); "ABCD2345" and "abcd-2345" both match.
  const normCode = (v: unknown) => { const c = String(v ?? "").trim().toUpperCase(); return /^[A-Z2-9]{8}$/.test(c) ? `${c.slice(0, 4)}-${c.slice(4)}` : c; };
  const pairCode = () => { const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let s = ""; for (const b of randomBytes(8)) s += A[b % A.length]; return `${s.slice(0, 4)}-${s.slice(4)}`; };
  const activeRuns = new Map<string, () => void>();
  // Cross-device sessions (docs/handoffs/cross-device-contract.md): per-session event journal with seq, run state, origin.
  type JournalRow = { seq: number; event: string; data: Record<string, unknown> };
  type Journal = { seq: number; rows: JournalRow[]; subs: Set<(r: JournalRow) => void>; runId: string | null; runState: string; pending: unknown[]; origin: Record<string, unknown> | null };
  const journals = new Map<string, Journal>();
  const jkey = (userId: string, sid: string) => `${userId}:${sid}`;
  const journalOf = (userId: string, sid: string): Journal => {
    let j = journals.get(jkey(userId, sid));
    if (!j) journals.set(jkey(userId, sid), (j = { seq: 0, rows: [], subs: new Set(), runId: null, runState: "idle", pending: [], origin: null }));
    return j;
  };
  const CLOUD = { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null };
  const runActive = (j: Journal) => j.runState === "running" || j.runState === "waiting_for_approval";
  /** Like control's listSessions: a cloud origin is always online, a node origin only while that (unrevoked) computer is. */
  const originOf = (j: Journal) => {
    const og = j.origin ?? CLOUD;
    const id = typeof og.deviceId === "string" ? og.deviceId : null;
    const d = id ? devices.get(id) : undefined;
    return { ...og, online: og.kind !== "node" ? true : !!(d && !d.revokedAt && screens.isOnline(d.id)) };
  };
  /** A computer went online/offline: one flag for the control room and the screens, and (Contract C) `device.presence` to its owner on a change. */
  function setDeviceOnline(deviceId: string, online: boolean) {
    const was = screens.isOnline(deviceId);
    const d = devices.get(deviceId);
    computers.setOnline(deviceId, online, d?.os ?? null);
    screens.setOverride(deviceId, { online });
    if (d && was !== online) push(d.userId, { ch: "events", kind: "device.presence", body: { deviceId, online, at: nowIso() } });
  }
  function sessionActivity(userId: string, sid: string) {
    const j = journalOf(userId, sid);
    const title = state.get(userId)?.sessions.find((x) => x.id === sid)?.title ?? null;
    push(userId, { ch: "events", kind: "session.activity", body: { sessionId: sid, runId: j.runId, runState: j.runState, lastSeq: j.seq, title, origin: originOf(j), devices: screens.rowDevices(userId, sid), workspace: workspaces.sessionWorkspace(userId, sid) } });
  }
  /** Journals one chat event (stamped with seq/session_id like p04) and tracks the run state; returns the stamped payload. */
  function journal(userId: string, sid: string, event: string, data: unknown): Record<string, unknown> {
    const j = journalOf(userId, sid);
    const row: JournalRow = { seq: ++j.seq, event, data: { ...(data && typeof data === "object" ? data as Record<string, unknown> : { value: data }), seq: j.seq, session_id: sid } };
    j.rows.push(row);
    if (j.rows.length > 5000) j.rows.splice(0, j.rows.length - 5000);
    const before = j.runState;
    if (event === "run.started") { j.runId = String(row.data.run_id ?? j.runId); j.runState = "running"; j.pending = []; }
    else if (event === "approval.request") { j.pending.push(row.data); j.runState = "waiting_for_approval"; }
    else if ((event === "tool.completed" || event === "tool.failed") && j.runState === "waiting_for_approval") { j.pending = []; j.runState = "running"; }
    else if ((event === "approval.responded" || event === "approval.expired") && j.pending.length) {
      // A helper's ask settled (SWARM.md §14.1): the chat waits for approval only while another ask is still open.
      j.pending = j.pending.filter((x) => (x as { request_id?: unknown }).request_id !== row.data.request_id);
      if (!j.pending.length && j.runState === "waiting_for_approval") j.runState = "running";
    }
    else if (event === "run.completed" || event === "run.failed" || event === "run.cancelled" || (event === "done" && runActive(j))) {
      j.runState = event === "run.failed" ? "failed" : event === "run.cancelled" ? "cancelled" : "completed"; j.pending = [];
      if (event === "run.completed") {
        // A coding turn leaves a file change record (docs/CODING.md; mock: changes.ts).
        const u = [...(state.get(userId)?.sessions.find((x) => x.id === sid)?.messages ?? [])].reverse().find((x) => x.role === "user");
        if (u) changes.record(userId, sid, previewOf(u.content), Math.round(u.timestamp * 1000));
      }
    }
    for (const f of j.subs) { try { f(row); } catch { /* a closed subscriber */ } }
    if (j.runState !== before) sessionActivity(userId, sid);
    return row.data;
  }
  /** Last chat-request `metadata` per user (e2e: the study-mode chip). */
  const lastChatMetadata = new Map<string, Record<string, unknown> | null>();
  const seenMessageKeys = new Set<string>();
  const feedback = createFeedback();
  /** run_id → the approval.request it is waiting on (POST /u/v1/runs/<id>/approval resolves it). */
  const pendingApprovals = new Map<string, { requestId: string; resolve: (choice: string) => void }>();
  const approvalState = (st: UserState, sessionId?: string | null): ApprovalState => {
    const mode = st.settings.reviewMode;
    const sessionMode = sessionId ? st.sessionApprovals.get(sessionId) ?? null : null;
    return { mode, sessionMode, effective: sessionMode ?? mode, floors: [...APPROVAL_FLOORS] };
  };
  const modelState = (st: UserState, sessionId: string | null): ModelChoiceState => {
    const choice = sessionId ? st.sessionModels.get(sessionId) ?? null : null;
    return { tiers: MODEL_TIERS.map((id) => ({ id, available: true })), default: "smart", choice, effective: choice ?? "smart" };
  };
  const contextMeter = (st: UserState, sessionId: string): ContextMeter => {
    const window = 200_000, override = st.sessionCompaction.get(sessionId) ?? null;
    const byDefault = Math.min(st.settings.compactionLimit, window);
    return {
      v: 2, session_id: sessionId, source: "none", stale: null, updated_at: null, used_tokens: null, window_tokens: window,
      compact_at_tokens: override !== null ? Math.min(override, window) : byDefault, compact_at_default: byDefault, compact_at_override: override,
      percent: null, percent_to_compaction: null, images: 0, image_tokens_each: 258, model: null, model_last: null, last_call: null,
      breakdown: null, breakdown_source: "estimate", totals: null, helpers: null, compactions: { count: 0, last: null }, cache_ttl_s: 300, cache_warm: false,
    };
  };
  let apiUrl = "";
  let edgeUrl = "";

  const log = (...a: unknown[]) => { if (o.log) console.log("[mock]", ...a); };
  const exportsByUser = new Map<string, { id: string; state: "ready"; createdAt: string; expiresAt: string; size: number }>();
  const publicUser = (u: UserRec): User => ({ id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.createdAt, hasPassword: !!u.password, emailVerified: true });
  const publicDevice = (d: DeviceRec, currentId?: string): Device => ({
    id: d.id, name: d.name, platform: d.platform, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, revokedAt: d.revokedAt,
    current: d.id === currentId, os: d.os ?? null,
  });

  function push(userId: string, frame: { ch: string; kind: string; body?: unknown }) {
    for (const s of sockets.get(userId) ?? []) if (s.ws.readyState === 1) s.ws.send(JSON.stringify(frame));
  }
  function setInstance(userId: string, patch: Partial<InstanceState>) {
    const st = state.get(userId);
    if (!st) return; // account deleted while a provisioning/wake timer was pending
    st.instance = { ...st.instance, ...patch };
    st.logs.push(`${nowIso()} instance status=${st.instance.status}`);
    push(userId, { ch: "presence", kind: "instance", body: st.instance });
  }
  function later(userId: string, ms: number, fn: () => void) {
    const t = setTimeout(fn, ms);
    state.get(userId)?.timers.push(t);
  }
  function wake(userId: string) {
    const st = state.get(userId)!;
    if (st.instance.status === "running" || st.instance.status === "waking" || st.instance.status === "provisioning") return st.instance;
    if (st.instance.queue) return st.instance; // in line (set via POST /__mock/instance): stays asleep until the queue is cleared
    setInstance(userId, { status: "waking" });
    later(userId, o.wakeMs, () => setInstance(userId, { status: "running", wokeAt: nowIso(), lastActiveAt: nowIso() }));
    return st.instance;
  }

  function newUser(email: string, name: string, password: string | null): UserRec {
    const id = randomUUID();
    const u: UserRec = {
      id, email: email.toLowerCase(), name: name || email.split("@")[0]!, password,
      role: o.adminEmails.includes(email.toLowerCase()) ? "admin" : "user", createdAt: nowIso(),
    };
    users.set(id, u);
    byEmail.set(u.email, id);
    state.set(id, {
      instance: { status: "provisioning", lastActiveAt: null, wokeAt: null, image: "hermes-user:0.1.0-mock", node: "mock-worker-1" },
      settings: { ...DEFAULT_SETTINGS },
      connections: new Map(CONNECTIONS.map((c) => [c.id, { state: "not_connected" as const, account: null }])),
      flows: new Map(), whatsapp: { status: "idle", polls: 0 }, credentialRequests: [], requestToConnection: new Map(), vault: [],
      sessions: [], sessionApprovals: new Map(), sessionModels: new Map(), sessionCompaction: new Map(), logs: [`${nowIso()} provisioning instance for ${u.email}`], timers: [], shopify: [],
    });
    later(id, o.provisionMs, () => setInstance(id, { status: "running", wokeAt: nowIso(), lastActiveAt: nowIso() }));
    return u;
  }

  function issue(u: UserRec, info: DeviceInfo | null, existing?: DeviceRec): AuthResult {
    let d = existing;
    if (!d) {
      d = {
        id: "dev_" + randomUUID().slice(0, 8), userId: u.id, name: info?.name ?? "Unknown", platform: info?.platform ?? "web",
        publicKey: info?.publicKey ?? "", createdAt: nowIso(), lastSeenAt: nowIso(), revokedAt: null, refreshToken: "", authAt: Date.now(),
      };
      devices.set(d.id, d);
    }
    d.refreshToken = "rt_" + randomBytes(18).toString("base64url");
    d.lastSeenAt = nowIso();
    const at = "at_" + randomBytes(18).toString("base64url");
    access.set(at, { userId: u.id, deviceId: d.id, exp: Date.now() + o.accessTtlS * 1000 });
    return { user: publicUser(u), device: publicDevice(d, d.id), accessToken: at, refreshToken: d.refreshToken, expiresIn: o.accessTtlS };
  }

  function authOf(req: http.IncomingMessage, tokenOverride?: string | null) {
    const h = req.headers.authorization ?? "";
    const tok = tokenOverride ?? (h.startsWith("Bearer ") ? h.slice(7) : null);
    if (!tok) return null;
    const a = access.get(tok);
    if (!a || a.exp < Date.now()) return null;
    const d = devices.get(a.deviceId);
    if (!d || d.revokedAt) return null;
    const u = users.get(a.userId);
    if (!u) return null;
    return { user: u, device: d, st: state.get(u.id)! };
  }

  function validDeviceInfo(d: unknown): d is DeviceInfo {
    const x = d as DeviceInfo;
    return !!x && typeof x.name === "string" && typeof x.platform === "string" && typeof x.publicKey === "string" && /^[A-Za-z0-9_-]{43}$/.test(x.publicKey);
  }

  const readScopes = (def: (typeof CONNECTIONS)[number]) => (def.access ?? []).filter((a) => !a.write).flatMap((a) => a.scopes);
  function connectionView(st: UserState, id: string): Connection {
    const def = CONNECTIONS.find((c) => c.id === id)!;
    const c = { ...st.connections.get(id)! };
    if (def.auth === "extension") {
      // Like control: Chrome/Safari are connected while a browser device of that family is paired and not revoked.
      const uid = [...state.entries()].find(([, v]) => v === st)?.[0];
      const match = [...devices.values()].filter((d) => d.userId === uid && !d.revokedAt && d.platform === "browser"
        && (id === "chrome" ? isChromiumOs(d.os) : d.os === "safari"));
      c.state = match.length ? "connected" : "not_connected";
      c.account = match.length ? match.map((d) => d.name).join(", ") : null;
    }
    if (def.auth === "shop_install") {
      // Like control (services/connections.ts): the card mirrors the default store; account = its shop domain.
      const store = st.shopify.find((x) => x.isDefault) ?? st.shopify[0];
      c.state = store ? (store.state === "connected" ? "connected" : "needs_attention") : "not_connected";
      c.account = store?.shop ?? null;
    }
    // OAuth providers other than GitHub are "not configured" (no provider app yet, G-5/G-9) — mirrors the real 501.
    // qr_link: only WhatsApp links (through the instance), like the real control plane.
    const configured = def.auth === "oauth" ? id === "github" : def.auth === "qr_link" ? id === "whatsapp" : true;
    // Least privilege (UX-CONN-6): a connected OAuth account starts with read access only (writes off until allowed).
    const access = def.access?.length && c.state === "connected" ? accessState(def, c.scopes ?? readScopes(def)) : undefined;
    return { id, name: def.name, kind: def.auth, icon: def.icon, state: c.state, account: c.account, unlocks: def.unlocks, configured, fields: def.fields,
      ...(access ? { access, limited: isLimited(access) } : {}) };
  }

  /** Connect (or reconnect: same shop replaces the credential) a Shopify store, like control's saveStore. */
  function saveShopifyStore(uid: string, st: UserState, shop: string, installKind: ShopifyStore["installKind"]): ShopifyStore {
    const existing = st.shopify.find((x) => x.shop === shop);
    const scopes = [...SHOPIFY_SCOPES.core];
    const store: ShopifyStore = {
      id: existing?.id ?? randomUUID(), shop, name: shop.split(".")[0]!.replace(/^./, (ch) => ch.toUpperCase()), state: "connected",
      isDefault: existing?.isDefault ?? st.shopify.length === 0, installKind, scopes, missingScopes: [], needsReconnect: false, plan: "basic",
      currency: "USD", approvalMode: existing?.approvalMode ?? "storefront", confirmHighRisk: existing?.confirmHighRisk ?? true,
      lastCheckAt: nowIso(), lastCheckOk: true, lastCheckError: null, createdAt: existing?.createdAt ?? nowIso(),
    };
    st.shopify = existing ? st.shopify.map((x) => (x.id === store.id ? store : x)) : [...st.shopify, store];
    push(uid, { ch: "events", kind: "shopify_store", body: store });
    push(uid, { ch: "events", kind: "connection", body: connectionView(st, "shopify") });
    return store;
  }

  function engine(st: UserState) {
    const cc = st.connections.get("claude_code")!.state === "connected";
    const cx = st.connections.get("codex")!.state === "connected";
    const r = chooseCodingEngine({ claudeCode: cc, codex: cx, saved: st.settings.codingDefaultEngine });
    return { engine: r.engine, needsChoice: r.needsChoice, connected: { claude_code: cc, codex: cx } };
  }

  function addCredentialRequest(userId: string, partial?: Partial<CredentialRequest>) {
    const st = state.get(userId)!;
    const r: CredentialRequest = {
      id: "cr_" + randomUUID().slice(0, 8), service: partial?.service ?? "Uber",
      fields: partial?.fields ?? [{ name: "username", label: "Email or phone", secret: false }, { name: "password", label: "Password", secret: true }],
      reason: partial?.reason ?? "To book your ride to the airport, Vixi needs to sign in to Uber.",
      scope: partial?.scope ?? "uber.com", status: "pending", createdAt: nowIso(),
    };
    st.credentialRequests.push(r);
    push(userId, { ch: "events", kind: "credential_request", body: r });
    return r;
  }

  const files = createFileStore({ json, err, webUrl: () => process.env.HERMES_WEB_URL ?? "http://localhost:3000", edgeUrl: () => edgeUrl });
  const computers = createComputers({
    json, err, push, body,
    paymentKeyOf: (uid, deviceId) => payments.paymentKeyOf(uid, deviceId),
    verifySig: (k, m, sig) => verify(k, m, sig),
    nodesOf: (uid) => [...devices.values()].filter((x) => x.userId === uid && x.platform === "node" && !x.revokedAt).map((x) => ({ id: x.id, name: x.name, os: x.os ?? null, lastSeenAt: x.lastSeenAt })),
  });
  /** Calendar, Todos and Automations (docs/TIME.md §6): see time.ts. */
  const time = createTimeMock({ json, err, push, body });
  /** Personal always-on agents (docs/AGENTS.md §3): see user-agents.ts. */
  const userAgents = createUserAgentsMock({ json, err, push, body, timeStore: (uid) => time.store(uid), paid: (uid) => billing.plan(uid) !== "free" });
  /** "What Vixi knows": memory and skills trees (see memory.ts). */
  const memory = createMemoryMock({ json, err, body });
  /** The Code section's projects (control routes/projects.ts): see projects.ts. */
  const projects = createProjectsMock({ json, err, body, session: (uid, sid) => {
    const x = state.get(uid)?.sessions.find((y) => y.id === sid);
    return x ? { title: x.title, lastActive: new Date(x.last_active * 1000).toISOString() } : null;
  } });
  /** Workspaces (docs/handoffs/workspaces-contract.md A): see workspaces.ts. */
  const workspaces = createWorkspacesMock({
    json, err, push, body, todoStore: (uid) => time.store(uid),
    titleOf: (uid, sid) => state.get(uid)?.sessions.find((x) => x.id === sid)?.title ?? null,
  });
  /** Users whose plan cannot AI-grade (control EDU_GRADING_MIN_PLAN): set by /__mock/edu/ai-grading, off by default. */
  const noAiGrading = new Set<string>();
  /** Education routes /v1/edu, /v1/capture, /v1/blobs (docs/education/CONTRACT.md §2). */
  const edu = createEduMock({
    canGrade: (uid) => !noAiGrading.has(uid),
    push, apiUrl: () => apiUrl, webUrl: () => process.env.HERMES_WEB_URL ?? "http://localhost:3000", gradingMs: o.gradingMs, classesEnabled: o.eduClasses,
    user: (id) => { const u = users.get(id); return u ? { id: u.id, email: u.email, name: u.name } : null; },
    lmsCourses: (provider) => lmsCourses(provider),
    connected: (userId, id) => state.get(userId)?.connections.get(id)?.state === "connected",
    // Schools are enterprise orgs (kind 'school'): the edu mock reads them from the Work mock below.
    org: { of: (u) => work.school.of(u), org: (id) => work.school.org(id), members: (id) => work.school.members(id), setSettings: (id, s) => work.school.setSettings(id, s),
      audit: (id, a, action, summary, extra) => work.school.audit(id, a, action, summary, extra), auditOf: (id) => work.school.auditOf(id), create: (...a) => work.school.create(...a) },
  });
  const browser = createBrowserMock({ json, err, body, stepMs: Math.max(60, o.chunkMs * 10) });
  const screens = createScreensMock({ json, err, body, nodesOf: (uid) => [...devices.values()].filter((x) => x.userId === uid && x.platform === "node" && !x.revokedAt).map((x) => ({ id: x.id, name: x.name, os: x.os ?? null })) });
  const changes = createChangesMock({ json, err, body, busy: (userId, sid) => runActive(journalOf(userId, sid)) });
  const swarm = createSwarmMock({
    json, err, body, stepMs: Number(process.env.MOCK_SWARM_STEP_MS) || Math.max(80, o.chunkMs * 25),
    // SWARM.md §14.2 account events, journal rows after the turn, and POST runs/<id>/resume's continuation turn.
    push: (uid, f) => push(uid, f),
    journal: (uid, sid, e, data) => { journal(uid, sid, e, data); },
    resume: (uid, sid, message) => {
      const st = state.get(uid);
      const sess = st?.sessions.find((x) => x.id === sid);
      if (!st || !sess || runActive(journalOf(uid, sid))) return null;
      const sink = { writeHead() { return sink; }, write() { return true; }, end() { return sink; }, on() { return sink; }, setHeader() { return sink; } } as unknown as http.ServerResponse;
      void streamChat(undefined as unknown as http.IncomingMessage, sink, st, sess, message, uid);
      return journalOf(uid, sid).runId;
    },
  });
  const payments = createPayments({
    push, later, apiUrl: () => apiUrl, ttlMs: o.paymentTtlMs, captureMs: o.paymentCaptureMs,
    connected: (userId, id) => state.get(userId)?.connections.get(id)?.state === "connected",
    settings: (userId) => state.get(userId)!.settings,
    saveSettings: (userId, s) => { state.get(userId)!.settings = s; },
    verifySig: (k, m, sig) => verify(k, m, sig),
  });
  const billing = createBilling({
    methods: (uid) => payments.methodRecs(uid).map((x) => ({ id: x.id, brand: x.brand, last4: x.last4, label: x.label, expMonth: x.expMonth, expYear: x.expYear, isDefault: x.isDefault, fakeCard: x.fakeCard })),
    push: (uid, f) => push(uid, f),
    apiUrl: () => apiUrl,
    complimentary: (uid) => users.get(uid)?.role === "admin",
  });
  // Vixi AI for Work (docs/enterprise/CONTRACT.md §2): orgs, knowledge, teammates, workflows, approvals, audit.
  const work = createWork({
    user: (id) => { const u = users.get(id); return u ? { id: u.id, email: u.email, name: u.name } : null; },
    later: (fn, ms) => { const t = setTimeout(fn, ms); workTimers.push(t); },
    passkeyOptions: (uid, rpId) => payments.stepUpOptions(uid, rpId),
    checkPasskey: (uid, proof) => payments.consumeStepUp(uid, proof),
    checkDeviceSig: (uid, deviceId, message, sig) => { const k = payments.paymentKeyOf(uid, deviceId); return k ? (k && sig.length >= 10 && verify(k, message, sig) ? null : "bad_signature") : "no_payment_key"; },
    apiUrl: () => apiUrl,
  });
  const workTimers: NodeJS.Timeout[] = [];
  const planDefPrice = (plan: string, interval: "month" | "year") => PUBLIC_PLANS.find((x) => x.id === plan)?.prices[interval] ?? 0;
  const payUser = (userId: string) => {
    const u = users.get(userId)!;
    return { id: u.id, email: u.email, name: u.name, settings: state.get(userId)!.settings };
  };
  /** A payment as if the instance proposed it (mock-only: POST /v1/test/payments). */
  function addPayment(userId: string, b: Record<string, unknown> = {}) {
    const body = {
      merchant: { name: "Test Coffee Co", domain: "test.example" }, purpose: "Coffee order for pickup", currency: "CAD",
      amountMinor: 1475, items: [{ name: "Oat latte", quantity: 2, unitAmountMinor: 550 }, { name: "Blueberry muffin", quantity: 1, unitAmountMinor: 375 }],
      ...b,
    };
    return payments.propose(payUser(userId), body, {
      ttlMs: typeof b.ttlMs === "number" ? b.ttlMs : undefined, captureMs: typeof b.captureMs === "number" ? b.captureMs : undefined,
    });
  }
  /** WebAuthn RP ID = the web app's host (browsers reject IP addresses as RP IDs, so leave it to the browser then). */
  const rpIdOf = (req: http.IncomingMessage) => {
    try {
      const h = new URL(String(req.headers.origin ?? "")).hostname;
      return h && !/^[\d.]+$/.test(h) && !h.includes(":") && !h.startsWith("[") ? h : null;
    } catch { return null; }
  };

  /** Read once per request: a second reader (user-agents.ts peeks at a body time.ts then handles) gets the same object. */
  const bodies = new WeakMap<http.IncomingMessage, Promise<Record<string, unknown>>>();
  function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    let b = bodies.get(req);
    if (!b) bodies.set(req, (b = readBody(req)));
    return b;
  }
  async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return {}; }
  }

  // ---------------- chat stream ----------------
  function replyFor(message: string): { tools: string[]; text: string; slow: boolean } {
    const m = message.toLowerCase();
    const slow = /long|slow|story/.test(m);
    const echo = message.match(/`echo ([^`]+)`/);
    if (DANGEROUS.test(m)) return { slow: false, tools: ["terminal"], text: "Done: I deleted `./build`." };
    if (PURCHASE.test(m) || FLIGHT.test(m)) return { slow: false, tools: ["request_payment"], text: "" };
    if (m.includes("terminal") && echo) {
      return { slow: false, tools: ["terminal"], text: `I ran \`echo ${echo[1]}\`. The command printed **${echo[1]}** and exited with code 0.` };
    }
    if (m.includes("code") || m.includes("python")) {
      return {
        slow, tools: ["terminal"],
        text: "Here is a small **Python** example:\n\n```python\ndef greet(name: str) -> str:\n    return f\"Hello, {name}!\"\n\nprint(greet(\"Vixi\"))\n```\n\n| Step | Result |\n|---|---|\n| Run | `Hello, Vixi!` |\n",
      };
    }
    const base = slow
      ? Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: Vixi keeps working on your long request, thinking it through step by step.`).join("\n\n")
      : `Hello! I'm **Vixi**, your assistant from Vixi AI.\n\nYou said: _${message.replace(/[_*`]/g, "")}_\n\n- I can search the web\n- run code in your cloud workspace\n- and control your connected devices.\n\nAnything else?`;
    return { slow, tools: ["web_search", "memory"], text: base };
  }

  /**
   * Mock request_payment tool: proposes a payment tied to this chat (a "$N" in the message sets the amount), waits for
   * a terminal state, and returns what the model would see (status + safe summary only, never card data).
   */
  async function runPayment(userId: string, sessionId: string, toolCallId: string, message: string, cancelled: () => boolean) {
    const amt = message.match(/\$\s?(\d{1,7}(?:\.\d{1,2})?)/);
    const custom = amt ? Math.round(Number(amt[1]) * 100) : 0;
    const flight = FLIGHT.test(message);
    const pay = addPayment(userId, {
      sessionId, toolCallId,
      routes: flight
        ? { merchantApi: { provider: "duffel", reference: "off_" + randomBytes(10).toString("hex"), passengers: MOCK_PASSENGERS }, networkToken: { networkBusinessProfile: "profile_test_mockairline0001" } }
        : { networkToken: { networkBusinessProfile: "profile_test_mockseller0000" }, merchantAccount: { account: custom > 0 ? "Test Electronics" : "Test Coffee Co" } },
      ...(flight ? {
        merchant: { name: "Mock Air", domain: "air.test.example" }, purpose: "Flight YVR → SEA, 1 adult, economy",
        amountMinor: custom > 0 ? custom : 8900, items: [{ name: "YVR → SEA · 1 adult", quantity: 1, unitAmountMinor: custom > 0 ? custom : 8900 }],
      } : custom > 0 ? {
        merchant: { name: "Test Electronics", domain: "shop.test.example" }, purpose: message.replace(/\s+/g, " ").slice(0, 120),
        amountMinor: custom, items: [{ name: "Requested item", quantity: 1, unitAmountMinor: custom }],
      } : {}),
    });
    const done: Payment["status"][] = ["succeeded", "partially_refunded", "refunded", "failed", "declined", "expired", "canceled"];
    let p: Payment = pay;
    while (!done.includes(p.status)) {
      if (cancelled()) return null;
      await sleep(100);
      p = payments.get(userId, pay.id);
    }
    const total = formatMoney(p.amountMinor, p.currency);
    const result = {
      status: p.status, payment_id: p.id, amount: total, currency: p.currency, route: p.route, reference: p.reference, verified_by: p.verifiedBy,
      method: p.method ? methodLabel(p.method) : null, receipt_url: p.receiptUrl, reason: p.failureReason,
    };
    const how = p.route === "network_token" ? ` with ${methodLabel(p.method)}`
      : p.route === "merchant_api" ? " from your Duffel balance"
      : p.route === "merchant_account" ? ` in your ${p.routes.find((r) => r.kind === "merchant_account")?.label.replace(/^Your /, "") ?? "merchant account"}` : "";
    const text = p.status === "succeeded"
      ? `Done — I paid **${total}** to ${p.merchant.name}${how}${p.reference ? ` (order ${p.reference})` : ""}.${p.receiptUrl ? ` [Receipt](${p.receiptUrl})` : ""}`
      : p.status === "canceled" ? `The purchase was canceled, so nothing was charged.`
      : p.status === "declined" ? `Okay — I didn't buy anything. You declined the ${total} payment to ${p.merchant.name}.`
      : p.status === "expired" ? "The payment request expired before it was approved, so I didn't buy anything."
      : p.status === "failed" ? `The payment didn't go through (${p.failureReason ?? "unknown reason"}). Nothing was charged.`
      : `The payment ended as ${p.status}.`;
    return { result, text };
  }

  /** Mock agent output files: reads the attachments, then shares a PDF report and an inline chart (docs/FILES.md §4). */
  function fileReply(userId: string, sessionId: string, names: string[]) {
    const report = files.add(userId, { name: "report.pdf", data: samplePdf("Vixi AI report"), direction: "out", sessionId });
    const chart = files.add(userId, { name: "chart.png", data: chartPng(), mime: "image/png", direction: "out", sessionId });
    const read = names.length ? `I read ${names.map((n) => `**${n.replace(/[*_`[\]]/g, "")}**`).join(", ")}.` : "I made the files you asked for.";
    return {
      slow: false, tools: [...(names.length ? ["file_inspect"] : []), "document_create", "share_file"],
      text: `${read}\n\nHere is the report: [report.pdf](hermes-file:${report.id})\n\n![chart](hermes-file:${chart.id})\n\nAnything else?`,
    };
  }

  async function streamChat(req: http.IncomingMessage, res: http.ServerResponse, st: UserState, sess: SessionRec, message: string, userId: string, attached?: { content: unknown[]; names: string[] }) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    let closed = false;
    res.on("close", () => { closed = true; });
    // Every event goes to the session journal (followers on /stream); a dropped socket only stops the writes, never the run.
    const send = (event: string, data: unknown) => {
      const stamped = journal(userId, sess.id, event, data);
      if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(stamped)}\n\n`);
    };
    const runId = "run_" + randomUUID().slice(0, 8);
    let stopped = false;
    activeRuns.set(runId, () => { stopped = true; });
    // With attachments the sidecar stores parts: text, the <attachments> block + digests, image_url per image.
    sess.messages.push({ role: "user", content: attached ? attached.content : message, timestamp: Date.now() / 1000 });
    if (!sess.title) sess.title = (message || attached?.names.join(", ") || "Files").slice(0, 48);
    st.instance.lastActiveAt = nowIso();
    res.write(": stream open\n\n");
    send("run.started", { run_id: runId, session_id: sess.id });
    // "think" in the message: stream thinking the way the instance's reasoning bridge does (tool.progress _reasoning deltas).
    if (/\bthink/i.test(message)) {
      for (let i = 1; i <= 40 && !stopped; i++) {
        send("tool.progress", { run_id: runId, tool_name: "_reasoning", delta: `Step ${i}: weighing the options for the request and checking what it needs.${i % 4 === 0 ? "\n\n" : " "}` });
        await sleep(o.chunkMs * 3);
      }
    }
    // Attachments go to the files scenario, except "grade these…": a personal grading batch from the attached pages.
    const eduReply = attached && !/\bgrade\b/i.test(message) ? null : edu.chatReply(userId, message, attached?.names);
    // "test my app on my mac and windows pc", "use helpers", "swarm": a swarm run (subagent.* + swarm.*, mock §7 routes).
    if (!attached && !eduReply && SWARM_TRIGGER.test(message)) {
      const msgId = "msg_" + runId;
      send("message.started", { message: { id: msgId, role: "assistant" } });
      const intro = swarm.intro(message);
      for (const p of intro.match(/[\s\S]{1,10}/g) ?? []) { await sleep(o.chunkMs); send("assistant.delta", { run_id: runId, message_id: msgId, delta: p }); }
      sess.messages.push({ role: "assistant", content: intro, timestamp: Date.now() / 1000 } as never);
      const out = await swarm.play({ userId, sessionId: sess.id, chatRunId: runId, messageId: msgId, message, send: (e, d) => send(e, d), stopped: () => stopped });
      for (const row of out.rows) sess.messages.push(row as never);
      for (const p of out.text.match(/[\s\S]{1,10}/g) ?? []) { if (stopped) break; await sleep(o.chunkMs); send("assistant.delta", { run_id: runId, message_id: msgId, delta: p }); }
      sess.messages.push({ role: "assistant", content: out.text, timestamp: Date.now() / 1000 } as never);
      sess.last_active = Date.now() / 1000;
      activeRuns.delete(runId);
      const text = intro + out.text;
      if (stopped) { send("assistant.completed", { content: text, completed: false, interrupted: true }); send("run.cancelled", { run_id: runId, interrupted: true }); }
      else { send("assistant.completed", { message_id: msgId, content: text, completed: true }); send("run.completed", { run_id: runId, message_id: msgId, completed: true, final_response: text, messages: out.rows }); }
      send("done", { run_id: runId });
      res.end();
      return;
    }
    const scenario = attached || eduReply ? null : scenarioFor(message);
    if (scenario) {
      // Scripted run: text and tools interleave; results only reach the client in run.completed's transcript.
      const msgId = "msg_" + runId;
      send("message.started", { message: { id: msgId, role: "assistant" } });
      const transcript: Array<Record<string, unknown>> = [];
      let text = "", pending = "", n = 0;
      // Persisted as it happens (like Hermes' incremental session store), so history reads mid-run see tool results.
      const keep = (t: Record<string, unknown>) => { transcript.push(t); sess.messages.push(t as never); };
      const flush = () => { if (pending) { keep({ role: "assistant", content: pending, timestamp: Date.now() / 1000 }); pending = ""; } };
      for (const seg of scenario.segs) {
        if (stopped) break;
        if ("text" in seg) {
          for (const p of seg.text.match(/[\s\S]{1,10}/g) ?? []) {
            if (stopped) break;
            await sleep(o.chunkMs);
            text += p; pending += p;
            send("assistant.delta", { run_id: runId, message_id: msgId, delta: p });
          }
          continue;
        }
        flush();
        const id = `call_${runId}_${n++}`;
        const startedAt = Date.now() / 1000;
        send("tool.started", { run_id: runId, message_id: msgId, tool_name: seg.tool, preview: seg.preview ?? null, args: seg.args });
        screens.toolStarted(userId, sess.id, id, seg.tool, seg.args);
        await sleep(Math.max(o.chunkMs * 4, Math.round((seg.ms ?? 600) * (o.chunkMs / 35))));
        if (stopped) break;
        if (seg.writes) files.write(seg.writes.path, Buffer.from(seg.writes.svg), "image/svg+xml");
        keep({ role: "assistant", content: "", timestamp: startedAt, tool_calls: [{ id, type: "function", function: { name: seg.tool, arguments: JSON.stringify(seg.args) } }] });
        keep({ role: "tool", tool_call_id: id, timestamp: Date.now() / 1000, content: typeof seg.result === "string" || Array.isArray(seg.result) ? seg.result : JSON.stringify(seg.result) });
        // Live cards carry their result on the event (the card id and version clients fold updates by).
        const live = seg.tool === "ui_show" || seg.tool === "ui_update" ? { result: JSON.stringify(seg.result) } : {};
        send(seg.fail ? "tool.failed" : "tool.completed", { run_id: runId, message_id: msgId, tool_name: seg.tool, preview: null, args: null, ...live });
        screens.toolEnded(userId, sess.id, id, !!seg.fail);
      }
      flush();
      sess.last_active = Date.now() / 1000;
      activeRuns.delete(runId);
      if (stopped) {
        send("assistant.completed", { content: text, completed: false, interrupted: true });
        send("run.cancelled", { run_id: runId, interrupted: true });
      } else {
        send("assistant.completed", { message_id: msgId, content: text, completed: true });
        send("run.completed", { run_id: runId, message_id: msgId, completed: true, final_response: text, messages: transcript });
      }
      send("done", { run_id: runId });
      res.end();
      return;
    }
    const { tools, text, slow } = eduReply && attached ? eduReply : attached || /make a file/i.test(message)
      ? fileReply(userId, sess.id, attached?.names ?? [])
      : /browse|browser demo/i.test(message) ? (browser.start(userId), { tools: ["browser_exec", "browser_exec", "browser_exec"], slow: false, text: "I opened the pages. The airline tab is waiting for you to sign in." })
      : /media tag/i.test(message) ? { tools: ["terminal"], slow: false, text: "Here is the plot I made:\n\nMEDIA:/opt/data/workspace/out/plot.png\n\nAnything else?" }
      : eduReply ?? replyFor(message);
    // Persist like Hermes: assistant tool_calls message, tool results, then the final assistant text.
    if (tools.length) {
      sess.messages.push({ role: "assistant", content: "", timestamp: Date.now() / 1000, tool_calls: tools.map((t, i) => ({ id: `call_${i}`, type: "function", function: { name: t, arguments: t === "file_inspect" && attached?.names[0] ? JSON.stringify({ path: `/opt/data/uploads/${attached.names[0]}` }) : "{}" } })) });
      // file_inspect returns the picture itself (like the real tool), so the chat row can show what was looked at.
      const sees = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
      for (const t of tools) sess.messages.push({ role: "tool", content: t === "file_inspect" ? [{ type: "text", text: "{\"kind\":\"image\"}" }, { type: "image_url", image_url: { url: sees } }] : "{\"ok\": true}", tool_name: t, timestamp: Date.now() / 1000 });
    }
    let finalText = text;
    for (const t of tools) {
      await sleep(o.chunkMs * 3);
      send("tool.started", { run_id: runId, tool_name: t, preview: `${t}(…)` });
      await sleep(o.chunkMs * 5);
      if (stopped) break;
      // request_payment (instance tool): propose → block until the user decides and the purchase finishes.
      if (t === "request_payment") {
        const r = await runPayment(userId, sess.id, `call_${tools.indexOf(t)}`, message, () => stopped);
        if (!r) break;
        sess.messages.splice(sess.messages.findIndex((x) => x.role === "tool" && x.tool_name === t), 1,
          { role: "tool", content: JSON.stringify(r.result), tool_name: t, timestamp: Date.now() / 1000 });
        finalText = r.text;
        send("tool.completed", { run_id: runId, tool_name: t, duration_s: 1 });
        continue;
      }
      // "dangerous" messages hit the approval gate (like Hermes' dangerous-command detector) unless this chat is on Auto.
      if (t === "terminal" && DANGEROUS.test(message) && approvalState(st, sess.id).effective !== "auto") {
        const requestId = randomUUID().replace(/-/g, "");
        const choice = await new Promise<string>((resolve) => {
          const timer = setTimeout(() => done("timeout"), 300_000);
          const done = (c: string) => { clearTimeout(timer); pendingApprovals.delete(runId); resolve(c); };
          pendingApprovals.set(runId, { requestId, resolve: done });
          activeRuns.set(runId, () => { stopped = true; done("cancelled"); });
          send("approval.request", {
            event: "approval.request", run_id: runId, timestamp: Date.now() / 1000, request_id: requestId,
            command: "rm -rf ./build", description: "recursive delete", pattern_key: "recursive delete", pattern_keys: ["recursive delete"],
            allow_session: true, allow_permanent: true, choices: ["once", "session", "always", "deny"], message_id: "msg_" + runId,
            ...approvalSensitivity({ command: "rm -rf ./build", description: "recursive delete", patternKey: "recursive delete" }),
          });
        });
        if (stopped) break;
        if (choice === "deny" || choice === "timeout") {
          send("tool.failed", { run_id: runId, tool_name: t, error: "BLOCKED" });
          finalText = choice === "deny"
            ? "Okay — I did **not** delete `./build`. The command was blocked because you denied it."
            : "The approval timed out, so I did not run the command.";
          continue;
        }
        finalText = `Done (${choice === "always" ? "always allowed" : "approved"}): I deleted \`./build\`.`;
      }
      // Education tools that take a while (grading): the result text comes when the job is done.
      if (eduReply?.wait && t === eduReply.tools[eduReply.tools.length - 1]) finalText = await eduReply.wait();
      send("tool.completed", { run_id: runId, tool_name: t, duration_s: 0.4 });
    }
    send("message.started", { message: { id: "msg_" + runId, role: "assistant" } });
    let out = "";
    const pieces = finalText.match(/[\s\S]{1,12}/g) ?? [];
    for (const p of pieces) {
      if (stopped) break;
      await sleep(slow ? o.chunkMs * 2 : o.chunkMs);
      out += p;
      send("assistant.delta", { run_id: runId, delta: p });
    }
    sess.messages.push({ role: "assistant", content: out, timestamp: Date.now() / 1000 });
    sess.last_active = Date.now() / 1000;
    activeRuns.delete(runId);
    if (stopped) {
      send("assistant.completed", { content: out, completed: false, interrupted: true });
      send("run.cancelled", { run_id: runId, interrupted: true });
      send("done", { run_id: runId });
      res.end();
    } else {
      send("tool.progress", { tool_name: "_thinking", delta: "…" });
      send("assistant.completed", { content: out, completed: true });
      send("run.completed", { run_id: runId, final_response: out });
      send("done", { run_id: runId });
      res.end();
    }
    log("chat done", { closed, stopped, len: out.length });
  }

  function sessionView(s: SessionRec) {
    const last = s.messages[s.messages.length - 1];
    return { id: s.id, title: s.title, source: "web", started_at: s.started_at, last_active: s.last_active, message_count: s.messages.length, preview: last ? previewOf(last.content).slice(0, 80) : "" };
  }

  // ---------------- control API ----------------
  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname;
    const m = req.method ?? "GET";
    const route = (method: string, re: RegExp) => (m === method ? p.match(re) : null);
    let mm: RegExpMatchArray | null;

    if (route("GET", /^\/healthz$/)) return json(res, 200, { ok: true, db: true, redis: true, mock: true });
    // Fake Google Classroom/Drive and Canvas APIs (control's LMS_MOCK_URL=<apiUrl>/lms), no Hermes auth.
    if (p.startsWith("/lms/") && (await lms.handle(req, res, url))) return;
    if (route("GET", /^\/v1\/config$/)) {
      return json(res, 200, {
        apiUrl, edgeUrl, webUrl: process.env.HERMES_WEB_URL ?? "http://localhost:3000", version: "0.1.0-mock", features: { ...o.features, eduClasses: o.eduClasses },
        payments: { processor: "fake", publishableKey: null, country: "CA", testMode: true },
        plans: PUBLIC_PLANS,
      });
    }
    // Mock-only: create a payment as if the instance proposed it (bearer user, or `userEmail`).
    if (route("POST", /^\/v1\/test\/payments$/)) {
      const b = await body(req);
      const uid = authOf(req)?.user.id ?? byEmail.get(String(b.userEmail ?? "").toLowerCase());
      if (!uid) return err(res, 400, "invalid", "Unknown user: send a bearer token or userEmail.");
      try { return json(res, 201, addPayment(uid, b)); } catch (e) {
        if (e instanceof HttpError) return err(res, e.status, e.code, e.message, e.details);
        throw e;
      }
    }

    // Control's account-level session index (cross-device contract): origin + run state, newest first.
    if (route("GET", /^\/v1\/sessions$/)) {
      const a = authOf(req);
      if (!a) return err(res, 401, "unauthorized", "Sign in required.");
      const n = Math.trunc(Number(url.searchParams.get("limit") ?? 100));
      const limit = Number.isFinite(n) ? Math.min(500, Math.max(1, n)) : 100; // 0 clamps to 1 (it used to fall back to 100)
      const wsFilter = url.searchParams.get("workspace");
      // devices-live contract B (control listSessions): a device id = chats that used it or started on it; `cloud` = chats with none.
      const dev = url.searchParams.get("device") || null;
      const usedDevice = (sid: string) => {
        if (!dev) return true;
        const og = journalOf(a.user.id, sid).origin, used = screens.usedBy(a.user.id, sid);
        return dev === "cloud" ? used.length === 0 && (og?.kind ?? "cloud") === "cloud" : used.includes(dev) || og?.deviceId === dev;
      };
      const rows = a.st.sessions.filter((x) => !x.archived && usedDevice(x.id) && workspaces.matches(a.user.id, x.id, wsFilter)).sort((x, y) => y.last_active - x.last_active).slice(0, limit).map((x) => {
        const j = journalOf(a.user.id, x.id);
        return { id: x.id, title: x.title, origin: originOf(j), runState: j.runState, runId: j.runId, lastSeq: j.seq, lastActive: Math.round(x.last_active * 1000), devices: screens.rowDevices(a.user.id, x.id), workspace: workspaces.sessionWorkspace(a.user.id, x.id) };
      });
      return json(res, 200, { sessions: rows });
    }

    // ---- mock-only test hooks ----
    if (p.startsWith("/__mock/")) return handleMock(req, res, url);

    if (route("POST", /^\/v1\/auth\/signup$/)) {
      const b = await body(req);
      const email = String(b.email ?? "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err(res, 400, "invalid", "Enter a valid email address.");
      if (String(b.password ?? "").length < 8) return err(res, 400, "invalid", "Password must be at least 8 characters.");
      if (!validDeviceInfo(b.device)) return err(res, 400, "invalid", "Invalid device info.");
      if (byEmail.has(email)) return err(res, 409, "conflict", "An account with this email already exists.");
      const u = newUser(email, String(b.name ?? ""), String(b.password));
      return json(res, 201, issue(u, b.device));
    }
    if (route("POST", /^\/v1\/auth\/login$/)) {
      const b = await body(req);
      const id = byEmail.get(String(b.email ?? "").trim().toLowerCase());
      const u = id ? users.get(id) : null;
      if (!u || u.password !== b.password) return err(res, 401, "unauthorized", "Wrong email or password.");
      if (!validDeviceInfo(b.device)) return err(res, 400, "invalid", "Invalid device info.");
      return json(res, 200, issue(u, b.device));
    }
    if (route("POST", /^\/v1\/auth\/magic\/start$/)) {
      const b = await body(req);
      const email = String(b.email ?? "").trim().toLowerCase();
      if (!email.includes("@")) return err(res, 400, "invalid", "Enter a valid email address.");
      const code = String(Math.floor(100000 + Math.random() * 900000));
      magic.set(email, [...(magic.get(email) ?? []), code].slice(-MAGIC_LIVE_MAX));
      return json(res, 200, { sent: true, devCode: code });
    }
    if (route("POST", /^\/v1\/auth\/magic\/verify$/)) {
      const b = await body(req);
      const email = String(b.email ?? "").trim().toLowerCase();
      // control's own words: the sign-in form maps them to its messages (packages/ui/src/lib/auth-errors.ts).
      if (!liveEmailCode(email, b.code)) return err(res, 401, "unauthorized", magic.has(email) ? "Wrong code" : "Code expired; request a new one");
      if (!validDeviceInfo(b.device)) return err(res, 400, "invalid", "Invalid device info.");
      magic.delete(email);
      const id = byEmail.get(email);
      const u = id ? users.get(id)! : newUser(email, String(b.name ?? ""), null);
      return json(res, 200, issue(u, b.device));
    }
    // Forgot password: the emailed code (magic/start) proves the inbox.
    if (route("POST", /^\/v1\/auth\/password\/reset$/)) {
      const b = await body(req);
      const email = String(b.email ?? "").trim().toLowerCase();
      if (!liveEmailCode(email, b.code)) return err(res, 401, "unauthorized", magic.has(email) ? "Wrong code" : "Code expired; request a new one");
      if (String(b.password ?? "").length < 8) return err(res, 400, "invalid", "Password must be at least 8 characters.");
      if (!validDeviceInfo(b.device)) return err(res, 400, "invalid", "Invalid device info.");
      magic.delete(email);
      const id = byEmail.get(email);
      const u = id ? users.get(id) : null;
      if (!u) return err(res, 404, "not_found", "No Vixi AI account uses this email. Create one instead.");
      u.password = String(b.password);
      for (const d of devices.values()) if (d.userId === u.id && !d.revokedAt) { d.revokedAt = nowIso(); for (const s of sockets.get(u.id) ?? []) if (s.deviceId === d.id) s.ws.close(4003, "revoked"); }
      return json(res, 200, issue(u, b.device));
    }
    // Passkey sign-in isn't simulated: /v1/config has no `passkeys` feature, so clients hide the button.
    if (route("POST", /^\/v1\/auth\/passkey\/(options|verify)$/)) return err(res, 501, "not_configured", "Passkey sign-in isn't available here.");
    if ((mm = route("POST", /^\/v1\/auth\/oauth\/(google|apple)\/start$/))) {
      if (!o.features[mm[1] as "google" | "apple"]) return err(res, 501, "not_configured", `${mm[1]} sign-in is not configured yet.`);
      const sb = await body(req);
      if (sb.device === undefined) return err(res, 426, "client_update_required", "Please update Vixi AI to sign in.");
      if (!validDeviceInfo(sb.device)) return err(res, 400, "invalid", "Invalid device info.");
      return json(res, 200, { url: `${apiUrl}/__mock/oauth/${mm[1]}` });
    }
    if (route("POST", /^\/v1\/auth\/refresh$/)) {
      const b = await body(req);
      const d = devices.get(String(b.deviceId ?? ""));
      if (!d || d.revokedAt || d.refreshToken !== b.refreshToken) return err(res, 401, "unauthorized", "Session expired. Sign in again.");
      const ts = Number(b.ts);
      if (Math.abs(Date.now() / 1000 - ts) > 120) return err(res, 401, "unauthorized", "Clock skew too large.");
      if (!verify(d.publicKey, refreshSigningString(d.id, ts), String(b.sig ?? ""))) return err(res, 401, "unauthorized", "Bad device signature.");
      return json(res, 200, issue(users.get(d.userId)!, null, d));
    }
    if (route("POST", /^\/v1\/nodes\/pair\/start$/)) {
      const b = await body(req);
      const code = pairCode();
      const pairingId = "pair_" + randomUUID().slice(0, 8);
      pairCodes.set(code, { name: String(b.name ?? "node"), os: String(b.os ?? "linux"), publicKey: String(b.publicKey ?? ""), pairingId, state: "pending", expiresAt: Date.now() + 600_000 });
      return json(res, 200, { code, pairingId, expiresIn: 600 });
    }
    if (route("POST", /^\/v1\/nodes\/pair\/poll$/)) {
      const b = await body(req);
      const pc = [...pairCodes.values()].find((x) => x.pairingId === b.pairingId);
      if (!pc) return err(res, 404, "not_found", "Unknown pairing.");
      if (pc.state !== "approved") return json(res, 200, { state: pc.state });
      const r = issue(users.get(pc.userId!)!, null, devices.get(pc.deviceId!));
      return json(res, 200, { state: "approved", accessToken: r.accessToken, refreshToken: r.refreshToken, deviceId: pc.deviceId });
    }

    // Public file links (docs/FILES.md §6): the /s/<token> page's metadata.
    if ((mm = route("GET", /^\/v1\/public\/file-links\/([^/]+)$/))) return files.publicLink(res, mm[1]!);
    // Phone capture (token auth) and signed blob URLs are public.
    if ((p.startsWith("/v1/capture/t/") || p.startsWith("/v1/blobs/")) && (await edu.handle(req, res, url, authOf(req)?.user.id ?? null))) return;
    // ---- enterprise SSO (Vixi AI for Work): discovery, a mock identity provider, and the browser exchange ----
    if (route("GET", /^\/v1\/sso\/discover$/)) return json(res, 200, work.ssoDiscover(url.searchParams.get("email") ?? "", apiUrl));
    if ((mm = route("GET", /^\/v1\/sso\/([^/]+)\/start$/))) {
      // Like control, the flow ends at {web}/auth/callback; the mock takes the web origin from the page that sent the
      // browser here (the sign-in page), else HERMES_WEB_URL.
      let web = process.env.HERMES_WEB_URL ?? "http://localhost:3000";
      try { const r = req.headers.referer; if (r) web = new URL(r).origin; } catch { /* keep the default */ }
      const back = (q: string) => { res.writeHead(303, { location: `${web}/auth/callback?${q}` }); res.end(); };
      // Like control: the device that starts the sign-in (its public key) is the only one that can finish it.
      const startKey = url.searchParams.get("publicKey") ?? "";
      if (!startKey) {
        if (url.searchParams.get("format") === "json") return err(res, 426, "client_update_required", "Please update Vixi AI to sign in.");
        return back(`error=${encodeURIComponent("Please update Vixi AI to sign in.")}`);
      }
      const email = (url.searchParams.get("login_hint") ?? "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return back(`error=${encodeURIComponent("Your identity provider didn't send an email address.")}`);
      const id = byEmail.get(email);
      const u = id ? users.get(id)! : newUser(email, "", null);
      if (!work.ssoJoin(decodeURIComponent(mm[1]!), u.id)) return back(`error=${encodeURIComponent("Single sign-on isn't set up for this organization.")}`);
      const code = randomBytes(18).toString("base64url");
      exchanges.set(code, { userId: u.id, expiresAt: Date.now() + 5 * 60_000, publicKey: startKey });
      return back(`exchange=${encodeURIComponent(code)}`);
    }
    if (route("POST", /^\/v1\/auth\/oauth\/exchange$/)) {
      const b = await body(req);
      const key = String(b.exchange ?? "");
      const x = exchanges.get(key);
      if (!validDeviceInfo(b.device)) return err(res, 400, "invalid", "Invalid device info.");
      // A different device's key gets the same answer as an expired link and does not use the exchange up.
      if (!x || x.expiresAt < Date.now() || x.publicKey !== (b.device as { publicKey: string }).publicKey) return err(res, 401, "unauthorized", "This sign-in link expired. Sign in again.");
      exchanges.delete(key);
      return json(res, 200, issue(users.get(x.userId)!, b.device));
    }

    const a = authOf(req);
    if (!a) return err(res, 401, "unauthorized", "Sign in required.");
    const { user, device, st } = a;
    // /internal/edu/* is the agent API (contract §2.4); the mock takes the user's bearer in place of an instance token.
    if ((p.startsWith("/v1/edu/") || p.startsWith("/v1/capture") || p === "/v1/blobs" || p.startsWith("/internal/edu/")) && (await edu.handle(req, res, url, user.id))) return;
    device.lastSeenAt = nowIso();

    if (route("POST", /^\/v1\/auth\/logout$/)) { device.revokedAt = nowIso(); return json(res, 204); }
    // ---- Settings → Usage (before Work: /v1/orgs/current/usage is answered here) ----
    if (p.startsWith("/v1/usage") || p.startsWith("/v1/orgs/current/usage")) {
      const mo = work.school.of(user.id);
      const r = usageRoute(user.id, m, p, url.searchParams, mo ? { orgId: mo.org.id, permissions: mo.permissions, members: work.school.members(mo.org.id) } : null);
      if (r) return json(res, r.status, r.body);
    }
    // ---- Vixi AI for Work ----
    if (/^\/v1\/(integrations\/(slack|teams|gchat)|meetings\/|orgs|invites|spaces|sources|knowledge|exposure|agents|delegations|workflows|runs|policies|approvals|audit\/|analytics)/.test(p)) {
      try {
        const b = m === "GET" ? {} : await body(req).catch(() => ({}));
        // School orgs are sales-provisioned while classes are off (only admins may still create one): 403 schools_only.
        if (m === "POST" && p === "/v1/orgs" && (b as { kind?: unknown }).kind === "school" && !o.eduClasses && user.role !== "admin") return err(res, 403, "schools_only", SCHOOLS_ONLY_MESSAGE, { contactPath: "/for/schools" });
        const r = work.route(user.id, m, p, b, url.searchParams, rpIdOf(req), device.id);
        if (r) {
          if (r.raw !== undefined) { res.writeHead(r.status, { "content-type": r.contentType ?? "text/plain" }); res.end(r.raw); return; }
          return json(res, r.status, r.body);
        }
      } catch (e) {
        if (e instanceof WorkError) return err(res, e.status, e.code, e.message, e.details);
        throw e;
      }
    }
    if (await userAgents.handle(req, res, url, user.id)) return;
    if (await projects.handle(req, res, url, user.id)) return;
    if (await time.handle(req, res, url, user.id)) return;
    if (await workspaces.handle(req, res, url, user.id)) return;
    if (route("GET", /^\/v1\/me$/)) return json(res, 200, { user: publicUser(user), instance: st.instance, settings: st.settings });
    if (route("POST", /^\/v1\/auth\/email\/verify\/start$/)) return json(res, 200, { sent: false, verified: true });
    if (route("POST", /^\/v1\/auth\/email\/verify$/)) return json(res, 200, { user: publicUser(user) });
    if (route("POST", /^\/v1\/me\/reauth-code$/)) return json(res, 200, { sent: true, devCode: "123456" });
    // Confirm it's you in place (control: POST /v1/me/reauth/confirm): the password or the code 123456; counts like a fresh sign-in on this device.
    if (route("POST", /^\/v1\/me\/reauth\/confirm$/)) {
      const b = await body(req);
      const via = b.password ? "password" : "email_code";
      if (!(b.password ? !!user.password && b.password === user.password : b.code === "123456")) return err(res, 403, "reauth_required", b.password ? "That isn't your password. Try again, or use a code we email you." : "That code is wrong or expired. Request a new one.");
      device.authAt = Date.now();
      return json(res, 200, { recent: true, via });
    }
    if (route("GET", /^\/v1\/me\/reauth$/)) return json(res, 200, { recent: Date.now() - device.authAt <= o.reauthMs });
    if (route("POST", /^\/v1\/me\/password$/)) {
      const b = await body(req);
      if (String(b.password ?? "").length < 8) return err(res, 400, "invalid", "Password must be at least 8 characters.");
      if (user.password && b.current !== user.password && b.code !== "123456") return err(res, 403, "reauth_required", "Enter your current password, or use an email code, to change it.");
      user.password = String(b.password);
      return json(res, 200, { user: publicUser(user) });
    }
    // "Download your data": ready at once, an empty zip.
    if (route("POST", /^\/v1\/account\/export$/) || route("GET", /^\/v1\/account\/export$/)) {
      if (m === "GET" && !exportsByUser.has(user.id)) return json(res, 200, null);
      const r = exportsByUser.get(user.id) ?? { id: randomUUID(), state: "ready" as const, createdAt: nowIso(), expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), size: EMPTY_ZIP.length };
      exportsByUser.set(user.id, r);
      return json(res, m === "POST" ? 202 : 200, r);
    }
    if (route("GET", /^\/v1\/account\/export\/[^/]+\/download$/)) {
      res.writeHead(200, { "content-type": "application/zip", "content-disposition": 'attachment; filename="vixi-ai-data.zip"' });
      res.end(EMPTY_ZIP);
      return;
    }
    if (route("DELETE", /^\/v1\/me$/)) {
      // Account deletion (App Store 5.1.1(v)): the caller must send their own email as confirmation.
      const b = await body(req).catch(() => ({} as Record<string, unknown>));
      if (String(b.email ?? "").trim().toLowerCase() !== user.email) return err(res, 400, "invalid", "Type your account email to confirm.");
      for (const d of devices.values()) if (d.userId === user.id) d.revokedAt ??= nowIso();
      for (const s of sockets.get(user.id) ?? []) s.ws.close(4001, "account deleted");
      users.delete(user.id);
      byEmail.delete(user.email);
      state.delete(user.id);
      return json(res, 204);
    }
    if (route("GET", /^\/v1\/devices$/)) {
      return json(res, 200, [...devices.values()].filter((d) => d.userId === user.id && !d.revokedAt).map((d) => publicDevice(d, device.id)));
    }
    if ((mm = route("PATCH", /^\/v1\/devices\/([^/]+)$/))) {
      // Same rules as control (routes/account.ts): trimmed, 1-80 characters, no control or bidi characters.
      const d = devices.get(mm[1]!);
      if (!d || d.userId !== user.id || d.revokedAt) return err(res, 404, "not_found", "Device not found");
      const b = await body(req).catch(() => ({} as Record<string, unknown>));
      const name = typeof b.name === "string" ? b.name.trim() : "";
      if (!name || name.length > 80 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)) return err(res, 400, "invalid", "name must be 1-80 characters without control characters");
      d.name = name;
      return json(res, 200, publicDevice(d, device.id));
    }
    if ((mm = route("DELETE", /^\/v1\/devices\/([^/]+)$/))) {
      const d = devices.get(mm[1]!);
      if (!d || d.userId !== user.id) return err(res, 404, "not_found", "No such device.");
      d.revokedAt = nowIso();
      for (const s of sockets.get(user.id) ?? []) if (s.deviceId === d.id) s.ws.close(4003, "revoked"); // the edge's code
      return json(res, 204);
    }
    if (route("GET", /^\/v1\/instance$/)) return json(res, 200, st.instance);
    // Like control: being in line at capacity is not an error, the wake answers 202 with the state and its `queue`.
    if (route("POST", /^\/v1\/instance\/wake$/)) { const s = wake(user.id); return json(res, s.queue ? 202 : 200, s); }
    if (route("POST", /^\/v1\/instance\/sleep$/)) { setInstance(user.id, { status: "asleep" }); return json(res, 200, st.instance); }
    if (route("GET", /^\/v1\/settings$/)) return json(res, 200, st.settings);
    // Coding agents (control routes/coding-agents.ts): no computer has reported here, so none are listed ("no computer:
    // the screen says so") and every usage row says there is nothing to show.
    if (route("GET", /^\/v1\/coding\/agents$/)) { res.setHeader("cache-control", "no-store"); return json(res, 200, { agents: [] }); }
    if (route("GET", /^\/v1\/coding\/usage$/)) {
      const none = (agent: string, syncedAt: string | null) => ({ agent, plan: null, source: "none", windows: [], session: null, week: null, month: null, byProject: [], syncedAt });
      res.setHeader("cache-control", "no-store");
      return json(res, 200, { agents: [...["claude-code", "codex", "opencode", "cursor", "antigravity", "gemini"].map((a) => none(a, null)), none("hermes", nowIso())] });
    }
    if (route("GET", /^\/v1\/github\/status$/)) return json(res, 200, { connected: st.connections.get("github")?.state === "connected" });
    // The next-prompt suggestion after a turn (control routes/assist-text.ts asks a model for one line). No model here:
    // an empty line, which the composer shows as no suggestion.
    if (route("POST", /^\/v1\/assist\/text$/)) {
      const b = await body(req);
      if (!["title", "commit", "followup"].includes(String(b.kind)) || typeof b.text !== "string" || b.text.length > 12_000) return err(res, 400, "invalid", "Invalid request.");
      res.setHeader("cache-control", "no-store");
      return json(res, 200, { text: "", model: "mock" });
    }
    // Chat notifications (docs/NOTIFICATIONS.md), like control: one change at a time, then every open screen follows.
    if (route("GET", /^\/v1\/settings\/notify$/)) return json(res, 200, { ...st.settings.notify, projectChats: projects.chatsOf(user.id, Object.keys(st.settings.notify.projects)) });
    if (route("PATCH", /^\/v1\/settings\/notify$/)) {
      const p = NotifyPrefPatch.safeParse(await body(req));
      if (!p.success) return err(res, 400, "invalid", "Invalid notification setting.");
      st.settings = { ...st.settings, notify: applyNotifyPatch(st.settings.notify, p.data) };
      push(user.id, { ch: "events", kind: "settings.notify", body: st.settings.notify });
      return json(res, 200, st.settings.notify);
    }
    if (route("PATCH", /^\/v1\/settings$/)) {
      const b = await body(req);
      // Plan gates (docs/BILLING.md): turning these on needs Pro.
      try {
        if (typeof b.keepAwakeUntil === "string" && Date.parse(b.keepAwakeUntil) > Date.now()) billing.requireFeature(user.id, "keepAwake");
        if (b.bestOfTwo === true) billing.requireFeature(user.id, "bestOfTwo");
      } catch (e) { if (e instanceof BillingError) return err(res, e.status, e.code, e.message); throw e; }
      // Auto mode (docs/AUTO-MODE.md): allowing more needs a recent sign-in, a passkey step-up or the password.
      if ("autoAllow" in b) {
        const next = AutoAllow.safeParse(b.autoAllow);
        if (!next.success) return err(res, 400, "invalid", "autoAllow: {all, actions} with every action.");
        if (loosensAutoAllow(st.settings.autoAllow, next.data) && Date.now() - device.authAt > o.reauthMs
            && !(b.proof && payments.consumeStepUp(user.id, b.proof)) && !(typeof b.password === "string" && b.password && b.password === user.password)) {
          return err(res, 403, "reauth_required", "To let Vixi do more on its own, confirm it's you: use your passkey, enter your password or sign out and sign in again on this device.", { methods: ["passkey", "password", "sign_in_again"] });
        }
      }
      const s = { ...st.settings } as Record<string, unknown>;
      for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in b) s[k] = b[k];
      const sv = s as Settings;
      if (sv.codingDefaultEngine !== null && !["claude_code", "codex"].includes(sv.codingDefaultEngine)) return err(res, 400, "invalid", "Unknown engine.");
      // The default engine must be connected (as on the server); clearing it is always allowed.
      if (b.codingDefaultEngine != null && sv.codingDefaultEngine !== null) {
        const state = st.connections.get(sv.codingDefaultEngine)?.state;
        if (state !== "connected" && state !== "needs_attention") {
          return err(res, 400, "engine_not_connected", `Connect ${sv.codingDefaultEngine === "codex" ? "Codex" : "Claude Code"} first, then choose it as your default.`, { engine: sv.codingDefaultEngine });
        }
      }
      sv.reviewMode = normalizeReviewMode(sv.reviewMode) as Settings["reviewMode"]; // legacy always/actions/never
      if (!ReviewMode.options.includes(sv.reviewMode)) return err(res, 400, "invalid", "Unknown review mode.");
      if (typeof sv.spendCapPerTxn !== "number" || sv.spendCapPerTxn < 0 || typeof sv.spendCapMonthly !== "number" || sv.spendCapMonthly < 0) return err(res, 400, "invalid", "Spending limits must be zero or more.");
      const order = RouteOrder.safeParse(sv.paymentRoutes);
      if (!order.success) return err(res, 400, "invalid", "paymentRoutes must list each payment route exactly once.");
      sv.paymentRoutes = order.data;
      if ("onboarding" in b) {
        const ob = Onboarding.safeParse(b.onboarding);
        if (!ob.success) return err(res, 400, "invalid", "onboarding: {seenAt, interests}.");
        sv.onboarding = { seenAt: ob.data.seenAt ? nowIso() : null, interests: [...new Set(ob.data.interests)] };
      }
      st.settings = sv;
      // Open payment requests carry their limit state: refresh it on every device when limits change (like control).
      if (["spendCapPerTxn", "spendCapMonthly", "currency"].some((k) => k in b)) payments.republishOpen(user.id);
      return json(res, 200, st.settings);
    }
    if (route("GET", /^\/v1\/coding\/engine$/)) return json(res, 200, engine(st));
    // ---- Shopify Store Ops connect (services/control/src/routes/shopify.ts); store management stays control-only.
    if (route("GET", /^\/v1\/shopify\/config$/)) {
      return json(res, 200, {
        oauthConfigured: o.shopifyOAuth, scopesTier: "core", apiVersion: SHOPIFY_API_VERSION, requiredScopes: SHOPIFY_SCOPES.core,
        domains: SHOPIFY_DOMAINS, unsupported: SHOPIFY_UNSUPPORTED,
      });
    }
    if (route("GET", /^\/v1\/shopify\/stores$/)) return json(res, 200, st.shopify);
    if (route("POST", /^\/v1\/shopify\/connect\/start$/)) {
      const b = await body(req);
      if (!o.shopifyOAuth) return err(res, 501, "not_configured", "The Shopify app is not configured on this deployment. Connect with a custom-app Admin API token instead.");
      const shop = normalizeShopDomain(String(b.shop ?? ""));
      if (!shop) return err(res, 400, "invalid", "Enter the store address, like yourstore.myshopify.com");
      return json(res, 200, { url: `${apiUrl}/__mock/shopify-install?shop=${encodeURIComponent(shop)}&uid=${user.id}` });
    }
    if (route("POST", /^\/v1\/shopify\/connect\/token$/)) {
      const b = await body(req);
      const shop = normalizeShopDomain(String(b.shop ?? ""));
      const token = String(b.token ?? "").trim();
      if (!shop) return err(res, 400, "invalid", "Enter the store address, like yourstore.myshopify.com");
      if (token.length < 8) return err(res, 400, "invalid", "Paste the Admin API access token.");
      // Reproducible failures: the staging error for a store that doesn't exist, and a token Shopify refuses.
      if (shop.startsWith("nope")) return err(res, 400, "invalid", "That store address did not answer. Check the .myshopify.com name.");
      if (token.startsWith("shpat_bad")) return err(res, 400, "invalid", "Shopify rejected that token. Check that the app is installed and that you copied the Admin API access token.");
      return json(res, 201, saveShopifyStore(user.id, st, shop, "custom_app_token"));
    }
    if (route("GET", /^\/v1\/connections$/)) return json(res, 200, CONNECTIONS.map((c) => connectionView(st, c.id)));
    // Empty-chat starters (services/control/src/services/starters.ts): the catalog pick only; the mock has no model.
    if (route("GET", /^\/v1\/starters$/)) {
      const role = edu.profileRole(user.id);
      const recent = [...st.sessions].sort((a, b) => b.last_active - a.last_active).map((x) => (x.title ?? "").slice(0, 60)).filter((t) => t && t !== "New chat").slice(0, 8);
      const starters = pickStarters({
        connections: CONNECTIONS.map((c) => connectionView(st, c.id)), interests: st.settings.onboarding.interests, role, recent,
        seed: Math.floor(Date.now() / 86_400_000),
      });
      return json(res, 200, { starters, source: "catalog", refreshing: false });
    }
    if ((mm = route("POST", /^\/v1\/connections\/([^/]+)\/start$/))) {
      const id = mm[1]!;
      const def = CONNECTIONS.find((c) => c.id === id);
      if (!def) return err(res, 404, "not_found", "Unknown connection.");
      const view = connectionView(st, id);
      if (!view.configured) return err(res, 501, "not_configured", `${def.name} needs setup by an admin before it can be connected.`);
      const flowId = "flow_" + randomUUID().slice(0, 8);
      switch (def.auth) {
        case "oauth": {
          // `access` on a connected account is an upgrade (UX-CONN-6): the card stays connected, the grant grows.
          const b = await body(req);
          const want = typeof b.access === "string" ? b.access : undefined;
          if (want && !def.access?.some((a) => a.id === want)) return err(res, 400, "invalid", `${def.name} has no access called "${want}"`);
          const upgrade = !!want && st.connections.get(id)!.state === "connected";
          st.flows.set(flowId, { connectionId: id, polls: 0, kind: "oauth", ...(want ? { access: want } : {}) });
          return json(res, 200, { kind: "oauth", url: `${apiUrl}/__mock/oauth-connect/${id}?flow=${flowId}&uid=${user.id}` , flowId, ...(upgrade ? { upgrade: true } : {}) });
        }
        case "telegram_bot": {
          if (o.telegramOwnBot) {
            st.flows.set(flowId, { connectionId: id, polls: 0, kind: "telegram_bot" });
            return json(res, 200, { kind: "telegram_bot", mode: "own", flowId, botFatherUrl: "https://t.me/BotFather", expiresIn: 900 });
          }
          // Managed bot (UX-CONN-7): the second poll finds the bot created in Telegram.
          st.flows.set(flowId, { connectionId: id, polls: 0, kind: "telegram_bot", bot: "vixi_mock1234_bot" });
          const suggested = "vixi_mock1234_bot";
          return json(res, 200, { kind: "telegram_bot", mode: "managed", flowId, suggested, expiresIn: 900,
            link: `https://t.me/newbot/VixiAIBot/${suggested}?name=Vixi`, claimLink: `https://t.me/VixiAIBot?start=${flowId}` });
        }
        case "device_code":
          st.flows.set(flowId, { connectionId: id, polls: 0, kind: "device_code" });
          return json(res, 200, { kind: "device_code", userCode: "HRMS-" + randomBytes(2).toString("hex").toUpperCase(), verificationUri: `${apiUrl}/__mock/device`, flowId, expiresIn: 900, interval: 1 });
        case "paste_token":
          st.flows.set(flowId, { connectionId: id, polls: 0, kind: "paste_token" });
          return json(res, 200, { kind: "paste_token", flowId, authorizeUrl: `${apiUrl}/__mock/authorize/${id}`, fields: def.fields });
        case "secret": {
          const r = addCredentialRequest(user.id, { service: def.id, fields: def.fields, reason: `Connect ${def.name}`, scope: `connection:${id}` });
          st.requestToConnection.set(r.id, id);
          return json(res, 200, { kind: "secret", requestId: r.id, fields: def.fields });
        }
        case "qr_link":
          return json(res, 200, { kind: "qr_link", via: "edge", path: "/u/hermes-cloud/whatsapp/link", message: "On your phone open WhatsApp → Settings → Linked devices → Link a device, then scan this code." });
        case "node_pair":
          return json(res, 200, { kind: "node_pair", message: "Open the Vixi AI app on your computer and sign in with this account. It connects by itself. If it shows a code, enter it under Settings → Add a computer." });
        case "shop_install":
          return json(res, 200, { kind: "shop_install", oauthConfigured: o.shopifyOAuth, message: "Enter your store address (yourstore.myshopify.com) to install Vixi AI, or paste an Admin API access token from a custom app." });
        case "extension":
          return json(res, 200, id === "safari"
            ? { kind: "extension", browser: "safari", installUrl: `${process.env.HERMES_WEB_URL ?? "http://localhost:3000"}/downloads#safari`, steps: ["Get Vixi AI for Mac from the Downloads page and open it. Sign in with this account. It connects by itself.", "In the Vixi AI app on your Mac, open Connections → Safari and switch on Let Vixi use Safari.", "In Safari: Settings → Advanced → Show features for web developers, then Develop → Allow JavaScript from Apple Events."] }
            : { kind: "extension", browser: "chrome", installUrl: `${process.env.HERMES_WEB_URL ?? "http://localhost:3000"}/downloads#chrome`, steps: ["On your computer, install Vixi AI for Chrome.", "Click the Vixi AI icon → Connect.", "Allow it in the tab that opens, or enter its code here."] });
        default:
          return err(res, 400, "invalid", `${def.name} is managed on your phone.`);
      }
    }
    if ((mm = route("POST", /^\/v1\/connections\/([^/]+)\/poll$/))) {
      const b = await body(req);
      const f = st.flows.get(String(b.flowId ?? ""));
      if (!f || f.connectionId !== mm[1]) return err(res, 404, "not_found", "Unknown flow.");
      const c = st.connections.get(f.connectionId)!;
      if (f.outcome === "cancelled") return json(res, 200, { state: "not_connected", error: "cancelled" });
      if (f.kind === "telegram_bot" && !f.outcome) {
        // Managed: Create in Telegram lands on the 2nd poll. Own: after the token, the 2nd poll sees Start in the bot.
        if (!f.bot) return json(res, 200, { state: "connecting", step: "token" });
        if (++f.polls < 2) return json(res, 200, { state: "connecting", ...(o.telegramOwnBot ? { step: "start", bot: f.bot } : {}) });
        c.state = "connected";
        c.account = `@${f.bot}`;
        f.outcome = "complete";
        push(user.id, { ch: "events", kind: "connection", body: connectionView(st, f.connectionId) });
      }
      if (f.kind === "device_code" && !f.outcome && ++f.polls >= o.deviceCodePolls) {
        c.state = "connected";
        c.account = f.connectionId === "codex" ? `${user.email.split("@")[0]}@chatgpt` : user.email;
        f.outcome = "complete";
        push(user.id, { ch: "events", kind: "connection", body: connectionView(st, f.connectionId) });
      }
      return json(res, 200, f.outcome === "complete" ? { state: "connected", account: c.account ?? undefined } : { state: "connecting" });
    }
    if (route("POST", /^\/v1\/connections\/telegram\/token$/)) {
      // Own-bot flow: the @BotFather token (control checks it live with getMe; here, its shape).
      const b = await body(req);
      const f = st.flows.get(String(b.flowId ?? ""));
      if (!f || f.connectionId !== "telegram") return err(res, 404, "not_found", "Flow not found");
      if (f.outcome || f.bot) return err(res, 409, "conflict", "Flow is complete");
      if (!/^\d{5,16}:[A-Za-z0-9_-]{30,}$/.test(String(b.token ?? "").trim())) return err(res, 400, "invalid", "That isn't a working bot token. Copy the whole line from BotFather.");
      f.bot = "my_vixi_mock_bot";
      return json(res, 200, { bot: f.bot, startLink: `https://t.me/${f.bot}?start=${b.flowId}` });
    }
    if ((mm = route("POST", /^\/v1\/connections\/([^/]+)\/cancel$/))) {
      const b = await body(req);
      const f = st.flows.get(String(b.flowId ?? ""));
      if (!f || f.connectionId !== mm[1]) return err(res, 404, "not_found", "Unknown flow.");
      if (!f.outcome) f.outcome = "cancelled";
      return json(res, 200, { state: st.connections.get(f.connectionId)!.state });
    }
    if ((mm = route("POST", /^\/v1\/connections\/([^/]+)\/complete$/))) {
      const id = mm[1]!;
      const b = await body(req);
      const c = st.connections.get(id);
      if (!c) return err(res, 404, "not_found", "Unknown connection.");
      if (b.token !== undefined) {
        const tok = String(b.token).trim();
        if (id === "claude_code" && !/^sk-ant-(oat|api)\d{2}-[A-Za-z0-9_-]{20,}$/.test(tok)) return err(res, 400, "invalid", "That doesn't look like a `claude setup-token` token or an Anthropic API key");
        st.vault.push({ id: "vlt_" + randomUUID().slice(0, 8), service: id, name: id === "claude_code" ? "CLAUDE_CODE_OAUTH_TOKEN" : "token", createdAt: nowIso(), lastUsedAt: null });
        c.account = id === "claude_code" ? (tok.startsWith("sk-ant-api") ? "API key" : "Claude subscription") : "token";
      }
      c.state = "connected";
      if (b.flowId) st.flows.delete(String(b.flowId));
      return json(res, 200, connectionView(st, id));
    }
    if ((mm = route("DELETE", /^\/v1\/connections\/([^/]+)$/))) {
      const c = st.connections.get(mm[1]!);
      if (!c) return err(res, 404, "not_found", "Unknown connection.");
      c.state = "not_connected"; c.account = null;
      if (mm[1] === "chrome" || mm[1] === "safari") {
        for (const d of devices.values()) {
          if (d.userId === user.id && !d.revokedAt && d.platform === "browser" && (mm[1] === "chrome" ? isChromiumOs(d.os) : d.os === "safari")) {
            d.revokedAt = nowIso();
            for (const s of sockets.get(user.id) ?? []) if (s.deviceId === d.id) s.ws.close(4001, "revoked");
          }
        }
      }
      if (mm[1] === "whatsapp") st.whatsapp = { status: "idle", polls: 0 };
      if (mm[1] === "shopify") st.shopify = [];
      return json(res, 204);
    }
    if (route("GET", /^\/v1\/credential-requests$/)) {
      const status = url.searchParams.get("status");
      return json(res, 200, st.credentialRequests.filter((r) => !status || r.status === status));
    }
    if ((mm = route("POST", /^\/v1\/credential-requests\/([^/]+)\/(fulfil|decline)$/))) {
      const r = st.credentialRequests.find((x) => x.id === mm![1]);
      if (!r) return err(res, 404, "not_found", "No such request.");
      if (r.status !== "pending") return err(res, 409, "conflict", "This request was already handled.");
      const connId = st.requestToConnection.get(r.id);
      if (mm[2] === "decline") {
        r.status = "declined";
        if (connId) st.connections.get(connId)!.state = "not_connected";
        return json(res, 204);
      }
      const b = await body(req);
      const values = (b.values ?? {}) as Record<string, string>;
      for (const f of r.fields) if (!values[f.name]) return err(res, 400, "invalid", `${f.label} is required.`);
      r.status = "fulfilled";
      const ref = "vlt_" + randomUUID().slice(0, 8);
      const visible = r.fields.find((f) => !f.secret);
      st.vault.push({ id: ref, service: r.service, name: visible ? values[visible.name]! : r.fields.map((f) => f.label).join(", "), createdAt: nowIso(), lastUsedAt: null });
      if (connId) {
        const c = st.connections.get(connId)!;
        c.state = "connected";
        c.account = visible ? values[visible.name]! : null;
      }
      return json(res, 200, { secretRef: ref });
    }
    if (route("GET", /^\/v1\/vault$/)) return json(res, 200, st.vault);
    if ((mm = route("DELETE", /^\/v1\/vault\/([^/]+)$/))) { st.vault = st.vault.filter((v) => v.id !== mm![1]); return json(res, 204); }
    // ---- plans + billing, fake processor (docs/BILLING.md) ----
    if (p.startsWith("/v1/billing")) {
      try {
        const r = billingRoute(billing, user.id, m, p, m === "GET" ? {} : await body(req), url.searchParams);
        if (r) return json(res, r.status, r.body);
      } catch (e) {
        if (e instanceof BillingError) return err(res, e.status, e.code, e.message, e.details);
        throw e;
      }
    }
    // The control routes the app reads on load (connector-requests.ts, runner.ts): nothing requested, the cloud runs the agent.
    if (m === "GET" && p === "/v1/connector-requests") return json(res, 200, []);
    if (m === "GET" && p === "/v1/runner/placement") return json(res, 200, { primary: { kind: "cloud", deviceId: null, name: "Cloud" }, handoff: null, reason: "mock: the cloud runs the agent", devices: [] });
    // ---- payments v2, fake processor (docs/PAYMENTS.md) ----
    if (p.startsWith("/v1/payment") || p.startsWith("/v1/passkeys") || p.startsWith("/v1/mandates") || p === "/v1/devices/payment-key" || p === "/v1/devices/payment-keys") {
      const uid = user.id;
      /** Recent sign-in on this device, or a step-up assertion from an existing passkey (docs/PAYMENTS.md D8). */
      const recentAuth = (proof?: unknown) => {
        if (Date.now() - device.authAt <= o.reauthMs) return;
        if (proof && payments.consumeStepUp(uid, proof)) return;
        throw new HttpError(403, "reauth_required", "For your security, confirm it's you first, or sign out and sign in again on this device, then add it within 10 minutes.",
          { methods: [...(payments.passkeys(uid).length ? ["passkey"] : []), ...(user.password ? ["password"] : []), "email_code"] });
      };
      const ok = (status: number, v: unknown) => json(res, status, v);
      try {
        if (route("GET", /^\/v1\/payment-methods$/)) return ok(200, payments.methods(uid));
        if (route("POST", /^\/v1\/payment-methods\/setup$/)) return ok(200, payments.setup(uid));
        if (route("POST", /^\/v1\/payment-methods\/sync$/)) return ok(200, payments.syncMethod(uid, await body(req)));
        if ((mm = route("POST", /^\/v1\/payment-methods\/([^/]+)\/default$/))) return ok(200, payments.setDefault(uid, decodeURIComponent(mm[1]!)));
        if ((mm = route("DELETE", /^\/v1\/payment-methods\/([^/]+)$/))) { payments.removeMethod(uid, decodeURIComponent(mm[1]!)); return json(res, 204); }
        if (route("GET", /^\/v1\/(payments|mandates)$/)) {
          return ok(200, payments.list(uid, url.searchParams.get("status"), Number(url.searchParams.get("limit") ?? 0)));
        }
        if ((mm = route("POST", /^\/v1\/mandates\/([^/]+)\/sign$/))) return err(res, 410, "update_required", "Update Vixi AI to approve payments.");
        if ((mm = route("POST", /^\/v1\/mandates\/([^/]+)\/decline$/))) return ok(200, payments.decline(uid, decodeURIComponent(mm[1]!)));
        if ((mm = route("GET", /^\/v1\/payments\/([^/]+)$/))) return ok(200, payments.get(uid, decodeURIComponent(mm[1]!)));
        if ((mm = route("POST", /^\/v1\/payments\/([^/]+)\/(approve|sync|decline|cancel|refund)$/))) {
          const id = decodeURIComponent(mm[1]!);
          const b = await body(req);
          switch (mm[2]) {
            case "approve": return ok(200, payments.approve(payUser(uid), device.id, id, b));
            case "sync": return ok(200, payments.sync(uid, id, b));
            case "decline": return ok(200, payments.decline(uid, id));
            case "cancel": return ok(200, payments.cancel(uid, id));
            default: return ok(200, payments.refund(uid, id, b));
          }
        }
        if (route("GET", /^\/v1\/passkeys$/)) return ok(200, payments.passkeys(uid));
        if (route("POST", /^\/v1\/passkeys\/step-up\/options$/)) return ok(200, payments.stepUpOptions(uid, rpIdOf(req)));
        if (route("POST", /^\/v1\/passkeys\/register\/options$/)) {
          const b = await body(req);
          recentAuth(b.proof);
          return ok(200, payments.registerOptions(payUser(uid), rpIdOf(req), typeof b.name === "string" ? b.name : undefined));
        }
        if (route("POST", /^\/v1\/passkeys\/register\/verify$/)) {
          // Gated by register/options (recent sign-in or step-up proof) through its single-use challenge.
          const b = await body(req);
          return ok(200, payments.registerVerify(uid, b, typeof b.name === "string" ? b.name : `${device.name} passkey`));
        }
        if (route("POST", /^\/v1\/passkeys\/assert\/options$/)) return ok(200, payments.assertOptions(payUser(uid), rpIdOf(req), await body(req)));
        if ((mm = route("DELETE", /^\/v1\/passkeys\/([^/]+)$/))) { payments.deletePasskey(uid, decodeURIComponent(mm[1]!)); return json(res, 204); }
        if (route("GET", /^\/v1\/devices\/payment-keys$/)) {
          return ok(200, { keys: [...devices.values()].filter((x) => x.userId === uid && !x.revokedAt && x.platform !== "node" && x.platform !== "browser")
            .flatMap((x) => { const k = payments.paymentKeyOf(uid, x.id); return k ? [{ deviceId: x.id, publicKey: k, platform: x.platform, name: x.name, registeredAt: null }] : []; }) });
        }
        if (route("POST", /^\/v1\/devices\/payment-key$/)) {
          const b = await body(req);
          recentAuth(b.proof);
          payments.registerPaymentKey(uid, device.id, b.publicKey);
          return ok(200, { ok: true });
        }
      } catch (e) {
        if (e instanceof HttpError) return err(res, e.status, e.code, e.message, e.details);
        throw e;
      }
    }
    // Problem reports from the apps (shake-to-report; docs/handoffs/trust-server-todo.md). Idempotent by `id`.
    if (route("POST", /^\/v1\/feedback$/)) {
      const b = await body(req);
      const r = feedback.accept(user.id, req.headers["idempotency-key"], b);
      if ("error" in r) return err(res, r.status, r.error, r.message);
      return json(res, r.created ? 201 : 200, { id: r.id, received: true });
    }
    if (route("GET", /^\/v1\/test\/feedback$/)) return json(res, 200, feedback.list(user.id));
    if (route("GET", /^\/v1\/ledger$/)) return json(res, 200, []);
    if (route("GET", /^\/v1\/audit$/)) return json(res, 200, st.logs.slice(-200).map((l) => ({ at: l.slice(0, 24), action: l.slice(25) })));
    if (route("POST", /^\/v1\/nodes\/pair\/approve$/)) {
      const b = await body(req);
      const pc = pairCodes.get(normCode(b.code));
      if (!pc || pc.state !== "pending" || pc.expiresAt < Date.now()) return err(res, 404, "not_found", "That code is wrong or expired.");
      const browser = isBrowserOs(pc.os);
      // One computer on Free and Plus; more need Pro (browsers don't count).
      if (!browser && [...devices.values()].some((x) => x.userId === user.id && x.platform === "node" && !x.revokedAt)) {
        try { billing.requireFeature(user.id, "multipleComputers"); } catch (e) { if (e instanceof BillingError) return err(res, e.status, e.code, e.message); throw e; }
      }
      const d: DeviceRec = { id: "dev_" + randomUUID().slice(0, 8), userId: user.id, name: pc.name, platform: browser ? "browser" : "node", os: pc.os, publicKey: pc.publicKey, createdAt: nowIso(), lastSeenAt: nowIso(), revokedAt: null, refreshToken: "", authAt: Date.now() };
      devices.set(d.id, d);
      Object.assign(pc, { state: "approved", deviceId: d.id, userId: user.id });
      if (!browser) {
        st.connections.get("computers")!.state = "connected";
        st.connections.get("computers")!.account = pc.name;
      }
      const cid = browser ? (pc.os === "safari" ? "safari" : "chrome") : "computers";
      push(user.id, { ch: "events", kind: "connection", body: connectionView(st, cid) });
      return json(res, 200, { deviceId: d.id, name: d.name });
    }
    if (route("GET", /^\/v1\/nodes\/pair\/info$/)) {
      const pc = pairCodes.get(normCode(url.searchParams.get("code")));
      if (!pc || pc.state !== "pending" || pc.expiresAt < Date.now()) return err(res, 404, "not_found", "That code is wrong or expired.");
      return json(res, 200, { name: pc.name, os: pc.os, expiresIn: Math.max(0, Math.round((pc.expiresAt - Date.now()) / 1000)), platform: isBrowserOs(pc.os) ? "browser" : "node" });
    }

    // ---- admin ----
    if (p.startsWith("/v1/admin/")) {
      if (user.role !== "admin") return err(res, 403, "forbidden", "Admin role required.");
      if (route("GET", /^\/v1\/admin\/users$/)) {
        // Same shape as control (W3.8): nested instance, device count.
        return json(res, 200, [...users.values()].map((u) => ({
          ...publicUser(u), devices: [...devices.values()].filter((d) => d.userId === u.id && !d.revokedAt).length,
          instance: state.get(u.id)!.instance,
        })));
      }
      if (route("GET", /^\/v1\/admin\/instances$/)) {
        return json(res, 200, [...users.values()].map((u) => ({ userId: u.id, email: u.email, ...state.get(u.id)!.instance })));
      }
      if ((mm = route("POST", /^\/v1\/admin\/instances\/([^/]+)\/(wake|sleep|restart)$/))) {
        const uid = mm[1]!;
        if (!state.has(uid)) return err(res, 404, "not_found", "No such user.");
        const s = state.get(uid)!;
        s.logs.push(`${nowIso()} admin ${user.email} requested ${mm[2]}`);
        if (mm[2] === "wake") wake(uid);
        else if (mm[2] === "sleep") setInstance(uid, { status: "asleep" });
        else {
          setInstance(uid, { status: "waking" });
          later(uid, o.wakeMs, () => setInstance(uid, { status: "running", wokeAt: nowIso() }));
        }
        return json(res, 200, s.instance);
      }
      if ((mm = route("GET", /^\/v1\/admin\/instances\/([^/]+)\/logs$/))) {
        const s = state.get(mm[1]!);
        if (!s) return err(res, 404, "not_found", "No such user.");
        const tail = Math.min(1000, Number(url.searchParams.get("tail") ?? 200));
        return json(res, 200, { lines: s.logs.slice(-tail) });
      }
      if (route("GET", /^\/v1\/admin\/stats$/)) {
        const all = [...state.values()];
        const byStatus: Record<string, number> = {};
        for (const st of all) byStatus[st.instance.status] = (byStatus[st.instance.status] ?? 0) + 1;
        const awake = byStatus.running ?? 0;
        // Same shape as control (W3.8).
        return json(res, 200, {
          users: users.size, devices: [...devices.values()].filter((d) => !d.revokedAt).length, instances: byStatus, awake,
          openAlerts: 1, costs: { hourlyPerInstance: 0.01, awakeHourly: awake * 0.01, monthlyIfAwake: Math.round(all.length * 7.3 * 100) / 100 },
          paymentsThisMonth: [],
        });
      }
      if (route("GET", /^\/v1\/admin\/usage$/)) {
        const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? 30) || 30));
        const rows = [...users.values()].map((u) => {
          const t = billing.usage(u.id, days).totals;
          const costUsd = Math.round((t.inputTokens * 1e-6 + t.outputTokens * 5e-6 + t.cacheReadTokens * 0.1e-6) * 1e4) / 1e4;
          const b = billing.view(u.id);
          const revenueCad = b.status === "active" && b.interval ? Math.round(planDefPrice(b.plan, b.interval) / (b.interval === "year" ? 365 : 365 / 12) * days) / 100 : 0;
          return { userId: u.id, email: u.email, plan: b.plan, status: b.complimentary ? "complimentary" : b.status, ...t, costUsd, unpricedRequests: 0, revenueCad, costCad: Math.round(costUsd * 137) / 100, marginCad: Math.round((revenueCad - costUsd * 1.37) * 100) / 100 };
        });
        return json(res, 200, { days, fx: { USDCAD: 1.37, source: "mock" }, users: rows, totals: {}, byModel: {}, unknownModels: [], notes: "mock data" });
      }
      if (route("GET", /^\/v1\/admin\/alerts$/)) {
        const alerts = [...users.values()].filter((u) => state.get(u.id)!.instance.status === "error")
          .map((u) => ({ id: "al_" + u.id, kind: "instance_error", severity: "error", message: `Instance for ${u.email} is in error state`, userId: u.id, meta: null, createdAt: nowIso(), resolvedAt: null }));
        alerts.push({ id: "al_disk", kind: "disk", severity: "warning", message: "mock-worker-1 disk usage at 71%", userId: null as unknown as string, meta: null, createdAt: nowIso(), resolvedAt: null });
        return json(res, 200, alerts);
      }
    }
    return err(res, 404, "not_found", `No route ${m} ${p}`);
  }

  async function handleMock(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname;
    const html = (s: string) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font:16px system-ui;padding:24px;background:#0b0d12;color:#e7e9ee">${s}</body>`); };
    const userFrom = async () => {
      const b = req.method === "POST" ? await body(req) : {};
      const email = String(b.email ?? url.searchParams.get("email") ?? "").toLowerCase();
      const id = email ? byEmail.get(email) : [...users.keys()].pop();
      return { id, b };
    };
    let mm: RegExpMatchArray | null;
    if (p === "/__mock/reset" && req.method === "POST") { reset(); return json(res, 200, { ok: true }); }
    // Education: give any account (e.g. a fresh e2e sign-up) the student study set and/or the teacher class.
    if (p === "/__mock/edu/last-chat-metadata") {
      const { id } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, { metadata: lastChatMetadata.get(id) ?? null });
    }
    if (p === "/__mock/edu/passbacks") {
      // Grades the personal-batch passback sent to the fake LMS (POST /v1/edu/assignments/:id/passback).
      if (req.method === "DELETE") { edu.passbacks.length = 0; return json(res, 204); }
      return json(res, 200, edu.passbacks);
    }
    if (p === "/__mock/edu/seed" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      const role = String(b.role ?? "student");
      edu.seed(role === "teacher" ? { teacherId: id } : { studentId: id });
      return json(res, 200, { ok: true });
    }
    // Vixi AI for Work: give a user their own copy of the Acme Robotics demo org (`role`, default owner).
    if (p === "/__mock/work/seed" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      try { return json(res, 200, work.seed(id, (b.role as Role | undefined) ?? "owner")); } catch (e) {
        if (e instanceof WorkError) return err(res, e.status, e.code, e.message, e.details);
        throw e;
      }
    }
    // The token a guardian invite email would carry.
    if (p === "/__mock/edu/guardian-token" && req.method === "GET") {
      const token = edu.guardianToken(url.searchParams.get("email") ?? "");
      return token ? json(res, 200, { token }) : err(res, 404, "not_found", "No pending guardian invite for that email.");
    }
    // The token an invite email would carry.
    if (p === "/__mock/work/contract-setup" && req.method === "POST") {
      const b = await body(req);
      const id = byEmail.get(String(b.email ?? "").toLowerCase());
      if (!id) return err(res, 404, "not_found", "No such user");
      try { return json(res, 200, work.contractSetup(id)); } catch (e) { if (e instanceof WorkError) return err(res, e.status, e.code, e.message, e.details); throw e; }
    }
    if (p === "/__mock/work/invite-token" && req.method === "GET") {
      const token = work.inviteToken(url.searchParams.get("email") ?? "");
      return token ? json(res, 200, { token }) : err(res, 404, "not_found", "No pending invite for that email.");
    }
    // Plans: jump a user's subscription forward in time, end a past-due plan, toggle a complimentary plan.
    if (p === "/__mock/billing/advance" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, billing.advance(id, Number(b.days ?? 0) * 86_400_000 + Number(b.ms ?? 0)));
    }
    // Education: turn AI grading off (or on) for a user, like a Free plan under control's EDU_GRADING_MIN_PLAN.
    if (p === "/__mock/edu/ai-grading" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      if (b.enabled === false) noAiGrading.add(id); else noAiGrading.delete(id);
      return json(res, 200, { aiGrading: !noAiGrading.has(id) });
    }
    if (p === "/__mock/billing/lapse" && req.method === "POST") {
      const { id } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, billing.lapse(id));
    }
    // In-app purchases: set the newest store subscription's status (canceled | grace | expired | refunded | active).
    if (p === "/__mock/billing/store" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, billing.setStoreStatus(id, String(b.status ?? "expired") as never));
    }
    if (p === "/__mock/billing/complimentary" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, billing.setComplimentary(id, b.on !== false));
    }
    if ((mm = p.match(/^\/__mock\/invoice\/([^/]+)$/))) {
      const inv = billing.findInvoice(mm[1]!);
      if (!inv) return err(res, 404, "not_found", "No such invoice.");
      return html(`<h2>Invoice ${inv.number} (test mode)</h2><p>${inv.status === "paid" ? "Paid" : "Open"} · ${formatMoney(inv.amountMinor, inv.currency)}</p>`);
    }
    if (p === "/__mock/credential-request" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, addCredentialRequest(id, b as Partial<CredentialRequest>));
    }
    if (p === "/__mock/stale-auth" && req.method === "POST") {
      // Pretend every device of this user signed in long ago (tests the passkey "recent sign-in" rule).
      const { id } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      for (const d of devices.values()) if (d.userId === id) d.authAt = 0;
      return json(res, 200, { ok: true });
    }
    if ((mm = p.match(/^\/__mock\/receipt\/([^/]+)$/))) {
      const uid = payments.ownerOf(mm[1]!);
      const pay = uid ? payments.get(uid, mm[1]!) : null;
      if (!pay) return err(res, 404, "not_found", "No such receipt.");
      const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const via = pay.route === "network_token" ? methodLabel(pay.method) : pay.route ? ROUTE_NAMES[pay.route].title : methodLabel(pay.method);
      return html(`<h2>Receipt (test mode)</h2><p>${esc(pay.merchant.name)}</p><p>${esc(formatMoney(pay.amountCapturedMinor, pay.currency))} · ${esc(via)}</p>${pay.reference ? `<p>Order ${esc(pay.reference)}</p>` : ""}<p>${esc(pay.purpose)}</p>`);
    }
    // Workspaces: what the instance would do (suggest / auto-assign / write a log entry + brief). Body {email?, ...}.
    if (p.startsWith("/__mock/workspaces/") && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      if (p === "/__mock/workspaces/suggest") return json(res, 200, { suggestion: workspaces.suggest(id, b) });
      if (p === "/__mock/workspaces/assign") return json(res, 200, { workspace: workspaces.agentAssign(id, String(b.sessionId ?? ""), (b.workspaceId as string | null) ?? null, b.addedBy === "agent" ? "agent" : "auto") });
      if (p === "/__mock/workspaces/log") return json(res, 200, { ok: workspaces.agentLog(id, String(b.workspaceId ?? ""), String(b.sessionId ?? ""), b as { summary: string }) });
    }
    if (p.startsWith("/__mock/memory/") && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      if (p === "/__mock/memory/empty") { memory.hooks.empty(id); return json(res, 204); }
      if (p === "/__mock/memory/fail") { memory.hooks.fail(id, b.on !== false); return json(res, 204); }
      if (p === "/__mock/memory/reset") { memory.hooks.reset(id); return json(res, 204); }
    }
    if (p.startsWith("/__mock/agents/") && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      const agent = typeof b.id === "string" ? b.id : undefined;
      if (p === "/__mock/agents/reset") { userAgents.hooks.reset(id, b.empty === true); return json(res, 204); }
      if (p === "/__mock/agents/cap") return json(res, 200, userAgents.hooks.cap(id, agent, b.on !== false));
      if (p === "/__mock/agents/wake") return json(res, 200, userAgents.hooks.wake(id, agent, b as Parameters<typeof userAgents.hooks.wake>[2]));
    }
    if (p.startsWith("/__mock/time/") && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      if (p === "/__mock/time/reset") { time.hooks.reset(id); return json(res, 204); }
      if (p === "/__mock/time/needs-write") { time.hooks.needsWrite(id, b.on !== false); return json(res, 204); }
      if (p === "/__mock/time/run") return json(res, 200, time.hooks.run(id, String(b.id ?? ""), (b.status as "ok") ?? "ok"));
    }
    if (p === "/__mock/instance" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      // `queue: {position, etaSec}` puts the account in line (capacity); `queue: null` lets it in (then wake as usual).
      const queue = b.queue === undefined ? undefined : b.queue === null ? null
        : { position: Number((b.queue as { position?: number }).position ?? 1), etaSec: ((b.queue as { etaSec?: number | null }).etaSec ?? null), since: nowIso() };
      setInstance(id, { status: (b.status as InstanceState["status"]) ?? "asleep", ...(queue !== undefined ? { queue } : {}) });
      return json(res, 200, state.get(id)!.instance);
    }
    // Control room: seed a paired Mac, set its state, raise a computer approval, answer it as the Mac. See computers.ts.
    if (p === "/__mock/computer/seed" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      const d: DeviceRec = { id: "dev_" + randomUUID().slice(0, 8), userId: id, name: typeof b.name === "string" ? b.name : "Test MacBook", platform: "node", os: typeof b.os === "string" ? b.os : "macos",
        publicKey: "", createdAt: nowIso(), lastSeenAt: nowIso(), revokedAt: null, refreshToken: "", authAt: Date.now() };
      devices.set(d.id, d);
      if (b.status) computers.setStatus(d.id, { computer_status: b.status as Record<string, unknown> });
      if (b.online === false) setDeviceOnline(d.id, false);
      return json(res, 200, { deviceId: d.id, name: d.name });
    }
    if (p === "/__mock/computer/status" && req.method === "POST") {
      const b = await body(req);
      computers.setStatus(String(b.deviceId ?? ""), { computer_status: b.status === null ? null : (b.status as Record<string, unknown> | undefined) });
      if (typeof b.online === "boolean") setDeviceOnline(String(b.deviceId ?? ""), b.online);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/computer/approval" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      return json(res, 200, computers.create(id, String(b.deviceId ?? ""), typeof b.summary === "string" ? b.summary : "click element_index=4", typeof b.ttlMs === "number" ? b.ttlMs : 60_000));
    }
    if (p === "/__mock/computer/mac-answer" && req.method === "POST") {
      const b = await body(req);
      return json(res, 200, { result: computers.answer(String(b.id ?? ""), "mac", b.allow === true) });
    }
    if (p === "/__mock/computer/state") return json(res, 200, computers.state());
    // Chat devices + live screens (screens.ts): connect devices to a chat, force a device state, set its activity.
    if (p === "/__mock/screens/seed" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      screens.seed(id, String(b.sessionId ?? ""), Array.isArray(b.deviceIds) ? b.deviceIds.map(String) : [], typeof b.defaultId === "string" ? b.defaultId : undefined);
      sessionActivity(id, String(b.sessionId ?? ""));
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/screens/override" && req.method === "POST") {
      const b = await body(req);
      if (typeof b.online === "boolean") setDeviceOnline(String(b.deviceId ?? ""), b.online);
      screens.setOverride(String(b.deviceId ?? ""), { ...(typeof b.canView === "boolean" ? { canView: b.canView } : {}), ...(b.error !== undefined ? { error: (b.error as string | null) } : {}) });
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/screens/activity" && req.method === "POST") {
      const { id, b } = await userFrom();
      if (!id) return err(res, 404, "not_found", "No user.");
      screens.setActivity(id, String(b.deviceId ?? ""), b.title ? { sessionId: String(b.sessionId ?? ""), title: String(b.title), ...(b.kind ? { kind: b.kind as "computer" } : {}), ...(b.state ? { state: b.state as "running" } : {}), ...(b.app ? { app: String(b.app) } : {}), ...(b.tool ? { tool: String(b.tool) } : {}) } : null);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/pair" && req.method === "POST") {
      // Optional body {name, os, expired}: e.g. {os:"chrome", name:"Chrome on MacBook"} for a browser pairing; expired:true for an expired code.
      const b = await body(req).catch(() => ({} as Record<string, unknown>));
      const code = pairCode();
      pairCodes.set(code, {
        name: typeof b.name === "string" ? b.name : "Test MacBook", os: typeof b.os === "string" ? b.os : "macos", publicKey: "",
        pairingId: "pair_" + randomUUID().slice(0, 8), state: "pending", expiresAt: b.expired ? Date.now() - 1000 : Date.now() + 600_000,
      });
      return json(res, 200, { code });
    }
    if (p === "/__mock/shopify-install") {
      // The mock Shopify authorize + callback in one page: installs the store and tells the opener, like control's closePage.
      const uid = url.searchParams.get("uid") ?? "";
      const st = state.get(uid);
      const shop = normalizeShopDomain(url.searchParams.get("shop") ?? "");
      if (st && shop) saveShopifyStore(uid, st, shop, "oauth");
      const ok = !!(st && shop);
      return html(`<h2>${ok ? "Shopify connected" : "Couldn't connect the store"} (mock)</h2><p>You can close this window.</p><script>try{window.opener&&window.opener.postMessage({type:"hermes-oauth",ok:${ok}},"*")}catch(e){};setTimeout(()=>window.close(),600)</script>`);
    }
    if ((mm = p.match(/^\/__mock\/oauth-connect\/([^/]+)$/))) {
      const uid = url.searchParams.get("uid") ?? "";
      const st = state.get(uid);
      const c = st?.connections.get(mm[1]!);
      const f = st?.flows.get(url.searchParams.get("flow") ?? "");
      if (f?.outcome === "cancelled") return html(`<h2>This link expired. Try connecting again.</h2>`);
      if (f) f.outcome = "complete";
      if (st && c) {
        // An upgrade adds the capability's scopes to the grant; a (re)connect keeps the writes it had plus any asked for.
        const def = CONNECTIONS.find((x) => x.id === mm![1]);
        const cap = f?.access ? def?.access?.find((a) => a.id === f.access) : undefined;
        if (def?.access?.length) c.scopes = [...new Set([...(c.state === "connected" ? c.scopes ?? readScopes(def) : readScopes(def)), ...(cap?.scopes ?? [])])];
        if (c.state !== "connected") c.account = users.get(uid)!.email.split("@")[0] + "-gh";
        c.state = "connected";
        push(uid, { ch: "events", kind: "connection", body: connectionView(st, mm[1]!) });
      }
      return html(`<h2>Connected ${mm[1]} (mock)</h2><p>You can close this window.</p><script>setTimeout(()=>window.close(),600)</script>`);
    }
    if (p === "/__mock/device") return html(`<h2>Mock device verification</h2><p>Enter the code shown in Vixi AI. (Mock: auto-approves after polling.)</p>`);
    if ((mm = p.match(/^\/__mock\/authorize\/([^/]+)$/))) return html(`<h2>Mock ${mm[1]} authorize</h2><p>Copy this token back into Vixi AI:</p><code>sk-ant-oat01-mock${randomBytes(12).toString("hex")}</code>`);
    if ((mm = p.match(/^\/__mock\/oauth\/(google|apple)$/))) return html(`<h2>Mock ${mm[1]} sign-in</h2>`);
    return err(res, 404, "not_found", "Unknown mock hook.");
  }

  // ---------------- edge ----------------
  async function handleEdge(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname;
    const m = req.method ?? "GET";
    if (p === "/healthz") return json(res, 200, { ok: true, mock: true, sockets: [...sockets.values()].reduce((n, s) => n + s.size, 0) });
    if (p.startsWith("/s/") && (m === "GET" || m === "HEAD") && files.publicBytes(req, res, url)) return;
    if (!p.startsWith("/u/")) return err(res, 404, "not_found", "Not found.");
    const a = authOf(req);
    if (!a) return err(res, 401, "unauthorized", "Sign in required.");
    const { st, user } = a;
    const inner = p.slice(2);
    if (!inner.startsWith("/api/sessions") && !inner.startsWith("/v1/runs/") && !inner.startsWith("/hermes-cloud/")) return err(res, 403, "forbidden", "Path not allowed.");
    // wake-on-request
    if (st.instance.status !== "running") {
      const t0 = Date.now();
      wake(user.id);
      const running = () => state.get(user.id)!.instance.status === "running";
      while (!running() && Date.now() - t0 < 45_000) await sleep(100);
      if (!running()) return err(res, 503, "instance_unavailable", "Vixi is not reachable right now.");
      res.setHeader("x-hermes-woke", String(Date.now() - t0));
    }
    let mm: RegExpMatchArray | null;
    if ((mm = inner.match(/^\/v1\/runs\/([^/]+)\/stop$/)) && m === "POST") {
      const stop = activeRuns.get(decodeURIComponent(mm[1]!));
      if (!stop) return err(res, 409, "run_not_active", "Run is not active.");
      stop();
      return json(res, 200, { run_id: mm[1], status: "stopping" });
    }
    if ((mm = inner.match(/^\/v1\/runs\/([^/]+)\/steer$/)) && m === "POST") {
      // The running turn takes the text; every device of the account hears it now (agent.py after_steered -> session.steered).
      const runId = decodeURIComponent(mm[1]!);
      const text = String((await body(req)).text ?? "").trim();
      if (!text) return err(res, 400, "invalid", "Empty text.");
      const sid = st.sessions.find((x) => { const j = journalOf(user.id, x.id); return j.runId === runId && j.runState === "running"; })?.id;
      if (!sid || !activeRuns.has(runId)) return err(res, 409, "run_not_active", "Run is not active.");
      push(user.id, { ch: "events", kind: "session.steered", body: { sessionId: sid, runId, text: text.slice(0, 4000) } });
      return json(res, 200, { run_id: runId, status: "queued" });
    }
    if ((mm = inner.match(/^\/v1\/runs\/([^/]+)\/approval$/)) && m === "POST") {
      const runId = decodeURIComponent(mm[1]!);
      const b = await body(req);
      const choice = String(b.choice ?? "").toLowerCase();
      if (!["once", "session", "always", "deny"].includes(choice)) return err(res, 400, "invalid_approval_choice", "Invalid approval choice.");
      const pend = pendingApprovals.get(runId);
      if (!pend || (b.request_id && b.request_id !== pend.requestId)) {
        // A helper's ask raised in this turn (SWARM.md §14.1): the same settle as POST swarm/runs/<id>/approvals.
        if (b.request_id && swarm.resolveChatApproval(user.id, runId, String(b.request_id), choice))
          return json(res, 200, { object: "hermes.run.approval_response", run_id: runId, choice, request_id: b.request_id, resolved: 1 });
        return err(res, 409, "approval_not_pending", `Run has no pending approval: ${runId}`);
      }
      pend.resolve(choice);
      return json(res, 200, { object: "hermes.run.approval_response", run_id: runId, choice, request_id: pend.requestId, resolved: 1 });
    }
    if (await memory.handle(req, res, url, user.id)) return;
    if (inner === "/hermes-cloud/approvals" && m === "GET") return json(res, 200, approvalState(st, url.searchParams.get("session")));
    // Background processes (client.backgroundProcesses, the chat's BackgroundChip): none run in the mock.
    if (inner === "/hermes-cloud/background" && m === "GET") return json(res, 200, { processes: [], finished: [] });
    // Answer timers (client.answerTimer / holdAnswerTimer / setAnswerTimer): off in the mock, so no card answers itself.
    if ((mm = inner.match(/^\/hermes-cloud\/(?:sessions\/([^/]+)\/)?answer-timer$/)) && (m === "GET" || m === "POST" || m === "PUT")) {
      return json(res, 200, { enabled: false, seconds: 20, defaultEnabled: false, defaultSeconds: 20, sessionEnabled: null, sessionSeconds: null, holdMs: 15_000, cards: [] });
    }
    if (inner === "/hermes-cloud/model" && m === "GET") return json(res, 200, modelState(st, null));
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/model$/)) && (m === "GET" || m === "PUT")) {
      const sid = decodeURIComponent(mm[1]!);
      if (m === "PUT") {
        const b = await body(req);
        if (b.tier === null) st.sessionModels.delete(sid);
        else if (isModelTier(b.tier)) st.sessionModels.set(sid, b.tier);
        else return err(res, 400, "invalid", "tier must be one of the listed options or null");
      }
      return json(res, 200, modelState(st, sid));
    }
    // The coding model picker (python context_meter.py catalog): the plan's own tiers, no coding agent installed.
    if (inner === "/hermes-cloud/coding-models" && m === "GET") {
      return json(res, 200, { options: MODEL_TIERS.map((t) => ({ id: `vixi:${t}`, agent: "vixi", label: t[0]!.toUpperCase() + t.slice(1), model: null, payer: "Vixi plan", cost: "counts against your Vixi plan", default: t === "fast" })), reported: ["vixi"] });
    }
    // Ops on the Vixi cloud computer (python cloud_projects.py): its empty workspace can be looked at; anything else is
    // refused the way the instance refuses an op it does not have.
    if (inner === "/hermes-cloud/factory/op" && m === "POST") {
      const raw = await body(req);
      const op = String(raw.op ?? ""), root = "/opt/data/workspaces";
      if (op === "projects.browse.status") return json(res, 200, { result: { granted: [root], home: root } });
      if (op === "projects.browse.grant") return json(res, 200, { result: { granted: [root] } });
      // The rest of the Add a project flow on the cloud computer (python/hermes_cloud/hermes_cloud/cloud_projects.py): every
      // path is confined to the workspace root ("not_allowed" outside it, as there). The mock has no disk: a folder exists
      // once named, is a git repo on main, and holds no sub-folders. A clone of a url with "private" in it fails like git.
      const b = (raw.args && typeof raw.args === "object" ? raw.args : raw) as Record<string, any>;
      const inside = (v: unknown) => {
        const s = typeof v === "string" ? v : "";
        const abs = s.startsWith("/") ? s : `${root}/${s.replace(/^~?\/?/, "")}`;
        const parts: string[] = [];
        for (const seg of abs.split("/")) { if (!seg || seg === ".") continue; if (seg === "..") parts.pop(); else parts.push(seg); }
        const real = "/" + parts.join("/");
        return real === root || real.startsWith(root + "/") ? real : null;
      };
      const notAllowed = () => err(res, 400, "not_allowed", "The cloud computer only opens folders inside its workspace");
      if (op === "projects.inspect") {
        const real = inside(b.path); if (!real) return notAllowed();
        return json(res, 200, { result: { path: real, name: real.split("/").pop(), vcs: "git", branch: "main", stacks: [], remote: null, empty: false, memory: "" } });
      }
      if (op === "projects.adopt") { const real = inside(b.path); return real ? json(res, 200, { result: { path: real } }) : notAllowed(); }
      if (op === "projects.browse") {
        const real = inside(b.path ?? root); if (!real) return notAllowed();
        const crumbs: Array<{ name: string; path: string }> = [];
        for (let cur = real; ; cur = cur.slice(0, cur.lastIndexOf("/"))) { crumbs.unshift({ name: cur === root ? "Vixi cloud" : cur.split("/").pop()!, path: cur }); if (cur === root) break; }
        return json(res, 200, { result: { root, home: root, path: real, parent: real === root ? null : real.slice(0, real.lastIndexOf("/")), crumbs, dirs: [], truncated: false } });
      }
      if (op === "projects.mkdir") {
        const parent = inside(b.parent); if (!parent) return notAllowed();
        const name = String(b.name ?? "");
        if (!/^[^/\\\x00]{1,120}$/.test(name) || name === "." || name === ".." || name !== name.trim()) return err(res, 400, "invalid_args", "Use a plain folder name, without slashes");
        return json(res, 200, { result: { path: `${parent}/${name}`, git: b.git === true } });
      }
      if (op === "projects.clone") {
        const url = String(b.url ?? ""), dest = inside(b.dest);
        if (!/^(https:\/\/|ssh:\/\/|git@)/.test(url)) return err(res, 400, "invalid_args", "only https, ssh or git@ clone urls are allowed");
        if (!dest) return notAllowed();
        if (dest === root) return err(res, 400, "invalid_args", "Choose a folder name for the clone");
        await sleep(300);
        if (/private/.test(url)) return err(res, 400, "clone_failed", "fatal: could not read Username for 'https://github.com': terminal prompts disabled");   // git's own last line, as cloud_projects.clone reports it
        return json(res, 200, { result: { path: dest, branch: b.branch || "main", defaultBranch: "main" } });
      }
      if (op === "projects.clone.cancel") return json(res, 200, { result: { cancelled: false } });
      if (op === "projects.detect") return json(res, 200, { result: { vcs: "git", branch: "main", remotes: [], memory: "" } });
      return err(res, 400, "unknown_op", `unknown op ${op} on the cloud computer`);
    }
    // The ring under the input (client.sessionContext / setSessionCompactionLimit; python context_meter.py): the mock
    // model reports no usage, so nothing is measured ("none"); the per-chat "summarize at" override is kept.
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/context$/)) && (m === "GET" || m === "PUT")) {
      const sid = decodeURIComponent(mm[1]!);
      if (m === "PUT") {
        const v = (await body(req)).compact_at_tokens;
        if (v === null) st.sessionCompaction.delete(sid);
        else if (typeof v === "number" && Number.isInteger(v) && v >= COMPACTION_LIMIT_MIN && v <= COMPACTION_LIMIT_MAX) st.sessionCompaction.set(sid, v);
        else return err(res, 400, "invalid", `compact_at_tokens must be between ${COMPACTION_LIMIT_MIN} and ${COMPACTION_LIMIT_MAX} or null`);
      }
      return json(res, 200, contextMeter(st, sid));
    }
    // Recorded outcomes of stopped/failed turns: none in the mock (the client would otherwise log a 404 per history load).
    if (inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/runs$/) && m === "GET") return json(res, 200, { runs: [] });
    if (inner === "/hermes-cloud/sessions/archived" && m === "GET") return json(res, 200, { sessions: st.sessions.filter((x) => x.archived).sort((x, y) => y.last_active - x.last_active).map(sessionView) });
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/approval-mode$/)) && m === "PUT") {
      const sid = decodeURIComponent(mm[1]!);
      const b = await body(req);
      if (b.mode === null) st.sessionApprovals.delete(sid);
      else if (REVIEW_MODES.some((r) => r.value === b.mode)) st.sessionApprovals.set(sid, b.mode as ReviewMode);
      else return err(res, 400, "invalid", "mode must be manual, smart, auto or null");
      push(user.id, { ch: "events", kind: "session.approval_mode", body: { sessionId: sid } }); // other devices refetch the mode
      return json(res, 200, approvalState(st, sid));
    }
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/(stream|state|meta|messages|resume)$/))) {
      const sid = decodeURIComponent(mm[1]!);
      const sess = st.sessions.find((x) => x.id === sid);
      if (!sess) return err(res, 404, "not_found", "No such session.");
      const j = journalOf(user.id, sid);
      const op = mm[2];
      if (op === "state" && m === "GET") {
        return json(res, 200, { sessionId: sid, activeRunId: runActive(j) ? j.runId : null, runState: runActive(j) ? j.runState : "idle", pendingApprovals: j.pending, lastSeq: j.seq, origin: j.origin });
      }
      if (op === "meta" && m === "PUT") {
        const b = await body(req);
        const og = b.origin as Record<string, unknown> | undefined;
        if (!og || (og.kind !== "cloud" && og.kind !== "node") || typeof og.name !== "string") return err(res, 400, "invalid", "origin {kind, deviceId, name, os} required.");
        if (!j.origin) { j.origin = { kind: og.kind, deviceId: og.deviceId ?? null, name: og.name, os: og.os ?? null }; if (og.kind === "node") screens.onOrigin(user.id, sid, typeof og.deviceId === "string" ? og.deviceId : null); sessionActivity(user.id, sid); }
        return json(res, 200, { origin: j.origin });
      }
      if (op === "stream" && m === "GET") {
        const lei = Number(req.headers["last-event-id"] ?? NaN);
        let cursor = Number.isFinite(lei) ? lei : Number(url.searchParams.get("after") ?? 0) || 0;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
        res.write(": stream open\n\n");
        const write = (r: JournalRow) => { if (r.seq <= cursor) return; cursor = r.seq; res.write(`id: ${r.seq}\nevent: ${r.event}\ndata: ${JSON.stringify(r.data)}\n\n`); };
        for (const r of j.rows) write(r);
        j.subs.add(write);
        const ka = setInterval(() => res.write(": keepalive\n\n"), 15_000);
        req.on("close", () => { clearInterval(ka); j.subs.delete(write); });
        return;
      }
      if (op === "messages" && m === "POST") {
        if (runActive(j)) return json(res, 409, { error: { code: "run_active", message: "A run is already going in this chat.", run_id: j.runId } });
        const b = await body(req);
        const message = String(b.message ?? "").trim();
        if (!message) return err(res, 400, "invalid", "Empty message.");
        // The sidecar drives the chat stream itself and drops the bytes; followers use /stream.
        const sink = { writeHead() { return sink; }, write() { return true; }, end() { return sink; }, on() { return sink; }, setHeader() { return sink; } } as unknown as http.ServerResponse;
        void streamChat(req, sink, st, sess, message, user.id);
        return json(res, 202, { runId: j.runId });
      }
      if (op === "resume" && m === "POST") {
        // Continue on a turn a restart cut off (sidecar resume.py): only when the chat ends on that boundary row.
        if (runActive(j)) return json(res, 409, { error: { code: "run_active", message: "A run is already going in this chat.", run_id: j.runId } });
        const last = sess.messages[sess.messages.length - 1] as unknown as { role?: string; display_kind?: string } | undefined;
        if (!last || last.role !== "assistant" || last.display_kind !== "failed_turn") return err(res, 409, "nothing_to_resume", "Nothing to continue.");
        const sink = { writeHead() { return sink; }, write() { return true; }, end() { return sink; }, on() { return sink; }, setHeader() { return sink; } } as unknown as http.ServerResponse;
        void streamChat(req, sink, st, sess, "[VIXI RESUME] Continue the last request from the first step with no recorded result.", user.id);
        return json(res, 202, { runId: j.runId });
      }
    }
    if (inner === "/hermes-cloud/settings/refresh" && m === "POST") return json(res, 200, { ok: true, mode: st.settings.reviewMode });
    if (inner === "/hermes-cloud/whatsapp/link") return whatsappLink(res, m, st, user.id);
    if (await screens.handle(req, res, inner, url, user.id)) return;
    if (await browser.handle(req, res, inner, url, user.id)) return;
    if (await files.handle(req, res, inner, url, user.id)) return;
    if (await swarm.handle(req, res, inner, url, user.id)) return;
    if (await changes.handle(req, res, inner, url, user.id)) return;
    if (await computers.handle(req, res, inner, user.id)) return;
    if (inner === "/api/sessions" && m === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const list = st.sessions.filter((x) => !x.archived).sort((x, y) => y.last_active - x.last_active).slice(0, limit).map(sessionView);
      return json(res, 200, { sessions: list });
    }
    if (inner === "/api/sessions" && m === "POST") {
      const b = await body(req);
      const t = Date.now() / 1000;
      const s: SessionRec = { id: "ses_" + randomUUID().slice(0, 8), title: b.title ? String(b.title) : null, started_at: t, last_active: t, messages: [] };
      st.sessions.push(s);
      return json(res, 201, sessionView(s));
    }
    if ((mm = inner.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat\/stream)?$/))) {
      const s = st.sessions.find((x) => x.id === decodeURIComponent(mm![1]!));
      if (!s) return err(res, 404, "not_found", "No such session.");
      const sub = mm[2];
      if (!sub && m === "GET") return json(res, 200, sessionView(s));
      if (!sub && m === "PATCH") {
        const b = await body(req);
        if (b.title !== undefined) s.title = String(b.title ?? "");
        // Archived = gone from the lists on every device (session.deleted, as control sends for a removed row); unarchived = back.
        if (typeof b.archived === "boolean" && b.archived !== !!s.archived) {
          s.archived = b.archived;
          if (b.archived) push(user.id, { ch: "events", kind: "session.deleted", body: { sessionId: s.id } }); else sessionActivity(user.id, s.id);
        }
        return json(res, 200, sessionView(s));
      }
      if (!sub && m === "DELETE") {
        st.sessions = st.sessions.filter((x) => x !== s);
        push(user.id, { ch: "events", kind: "session.deleted", body: { sessionId: s.id } });
        return json(res, 204);
      }
      if (sub === "/messages" && m === "GET") return json(res, 200, { messages: s.messages.map((x, i) => ({ id: i + 1, ...x })) });
      if (sub === "/chat/stream" && m === "POST") {
        const b = await body(req);
        // `message` may be a string or OpenAI-style parts; `attachments` are file ids (docs/FILES.md §3).
        const message = (Array.isArray(b.message)
          ? (b.message as unknown[]).map((p) => (typeof p === "string" ? p : p && typeof p === "object" && (p as { type?: unknown }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join("")
          : String(b.message ?? "")).trim();
        const ids = Array.isArray(b.attachments) ? (b.attachments as unknown[]).map(String) : [];
        if (b.attachments !== undefined && !Array.isArray(b.attachments)) return err(res, 400, "invalid", "attachments must be an array of file ids.");
        // Per-turn context (education contract §4: metadata.edu = {mode, setId?, classId?, assignmentId?}).
        if (b.metadata !== undefined && (b.metadata === null || typeof b.metadata !== "object" || Array.isArray(b.metadata))) return err(res, 400, "invalid", "metadata must be an object.");
        // Idempotency-Key (offline queue): a key already used in this chat means the message was taken; do not run it twice.
        const idem = req.headers["idempotency-key"];
        if (typeof idem === "string" && idem) {
          const k = `${user.id}:${s.id}:${idem}`;
          if (seenMessageKeys.has(k)) return err(res, 409, "duplicate_message", "That message was already received.");
          seenMessageKeys.add(k);
        }
        lastChatMetadata.set(user.id, (b.metadata as Record<string, unknown> | undefined) ?? null);
        let attached: { content: unknown[]; names: string[] } | undefined;
        if (ids.length) {
          const r = files.rewrite(user.id, message, ids);
          if ("error" in r) return err(res, 400, "unknown_attachment", `Unknown attachment: ${r.error}`);
          attached = r;
        }
        if (!message && !attached) return err(res, 400, "invalid", "Empty message.");
        const jr = journalOf(user.id, s.id);
        if (runActive(jr)) return json(res, 409, { error: { code: "run_active", message: "A run is already going in this chat.", run_id: jr.runId } });
        return streamChat(req, res, st, s, message, user.id, attached);
      }
    }
    return err(res, 404, "not_found", `No route ${m} ${inner}`);
  }

  /** The instance's WhatsApp pairing (hermes_cloud/whatsapp.py): starting → qr (rotates) → connected after `whatsappPolls` GETs. */
  function whatsappLink(res: http.ServerResponse, m: string, st: UserState, userId: string) {
    const w = st.whatsapp;
    const conn = st.connections.get("whatsapp")!;
    const view = () => w.status === "connected" ? { status: "connected", account: conn.account ?? "+15550100" }
      : w.status === "qr" ? { status: "qr", qr: `2@mock-whatsapp-qr-${Math.floor(w.polls / 2)},${userId}`, expiresIn: 280 }
      : { status: w.status };
    if (m === "POST") {
      if (w.status === "idle") { w.status = "starting"; w.polls = 0; }
      return json(res, 200, view());
    }
    if (m === "GET") {
      if (w.status === "starting" || w.status === "qr") {
        w.polls++;
        w.status = "qr";
        if (w.polls >= o.whatsappPolls) {
          w.status = "connected";
          conn.state = "connected"; conn.account = "+15550100";
          push(userId, { ch: "events", kind: "connection", body: connectionView(st, "whatsapp") });
        }
      }
      return json(res, 200, view());
    }
    if (m === "DELETE") {
      st.whatsapp = { status: "idle", polls: 0 };
      if (conn.state !== "not_connected") { conn.state = "not_connected"; conn.account = null; push(userId, { ch: "events", kind: "connection", body: connectionView(st, "whatsapp") }); }
      return json(res, 200, { status: "idle" });
    }
    return err(res, 405, "invalid", `${m} not allowed`);
  }

  // ---------------- servers ----------------
  const cors = (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    // client.startConnection sends credentials (the API's OAuth binding cookie), like control's @fastify/cors credentials: true.
    if (req.headers.origin) res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "origin");
    // Like the edge's preflight (services/edge/src/cors.ts): echo the requested headers (idempotency-key on chat sends,
    // x-hermes-no-wake on the swarm live reads), else the default list.
    const asked = req.headers["access-control-request-headers"];
    res.setHeader("access-control-allow-headers", typeof asked === "string" && /^[\w\-, ]+$/.test(asked) ? asked : "authorization, content-type, accept, range");
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader("access-control-expose-headers", "x-hermes-woke, content-disposition, content-range, content-length");
    res.setHeader("access-control-max-age", "600");
  };
  const wrap = (fn: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void>) =>
    (req: http.IncomingMessage, res: http.ServerResponse) => {
      cors(req, res);
      if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
      const url = new URL(req.url ?? "/", "http://mock");
      log(req.method, url.pathname);
      fn(req, res, url).catch((e) => { console.error(e); if (!res.headersSent) err(res, 500, "internal", String(e)); else res.end(); });
    };

  const lms = createLmsFake({ prefix: "/lms" });
  const lmsCourses = (provider: "classroom" | "canvas") => provider === "classroom"
    ? lms.state.g.courses.filter((c) => c.courseState === "ACTIVE").map((c) => ({ id: c.id, name: c.name, section: c.section, url: c.alternateLink }))
    : lms.state.c.courses.map((c) => ({ id: String(c.id), name: c.name, section: c.course_code, url: null }));
  const apiServer = http.createServer(wrap(handleApi));
  const edgeServer = http.createServer(wrap(handleEdge));
  // Same contract as the real edge: token in Sec-WebSocket-Protocol as `bearer, <token>`, server echoes `bearer`.
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has("bearer") ? "bearer" : false) });
  const protocolToken = (h: string | string[] | undefined) => {
    const parts = String(h ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const i = parts.findIndex((x) => x.toLowerCase() === "bearer");
    return i >= 0 && parts[i + 1] ? parts[i + 1]! : null;
  };
  edgeServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://mock");
    if (url.pathname !== "/v1/connect") { socket.destroy(); return; }
    const a = authOf(req, protocolToken(req.headers["sec-websocket-protocol"]) ?? url.searchParams.get("token"));
    if (!a) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const entry = { ws, deviceId: a.device.id };
      if (!sockets.has(a.user.id)) sockets.set(a.user.id, new Set());
      sockets.get(a.user.id)!.add(entry);
      ws.send(JSON.stringify({ ch: "presence", kind: "instance", body: a.st.instance }));
      ws.on("message", (raw) => {
        try {
          // Contract D: `viewing` (the chat on screen) rides on the foreground frame; the mock has no push to hold back, so it is only accepted.
          const f = JSON.parse(String(raw)) as { ch: string; kind: string; body?: { foreground?: boolean; viewing?: string | null; token?: unknown } };
          if (f.ch === "ping") ws.send(JSON.stringify({ ch: "pong", kind: "pong" }));
          if (f.ch === "auth" && f.kind === "token") {
            // Contract A: a fresh token of the same user and device answers ok with its expiry; anything else is an error frame, never a close.
            const t = typeof f.body?.token === "string" ? access.get(f.body.token) : undefined;
            const ok = !!t && t.exp >= Date.now() && t.userId === a.user.id && t.deviceId === a.device.id && !devices.get(t.deviceId)?.revokedAt;
            ws.send(JSON.stringify(ok ? { ch: "auth", kind: "ok", body: { exp: Math.floor(t!.exp / 1000) } } : { ch: "auth", kind: "error", body: { code: "invalid" } }));
          }
          if (f.ch === "presence" && f.kind === "foreground" && f.body?.foreground) a.st.instance.lastActiveAt = nowIso();
        } catch { /* ignore */ }
      });
      ws.on("close", () => sockets.get(a.user.id)?.delete(entry));
    });
  });

  function reset() {
    for (const s of state.values()) s.timers.forEach(clearTimeout);
    for (const set of sockets.values()) for (const s of set) s.ws.close();
    noAiGrading.clear(); memory.reset(); userAgents.reset(); projects.reset();
    users.clear(); byEmail.clear(); devices.clear(); access.clear(); magic.clear(); state.clear(); sockets.clear(); pairCodes.clear(); computers.reset(); workspaces.reset(); payments.reset(); billing.reset(); work.reset(); files.reset(); lms.reset(); edu.reset(); workTimers.splice(0).forEach(clearTimeout);
    users.clear(); byEmail.clear(); devices.clear(); access.clear(); magic.clear(); state.clear(); sockets.clear(); pairCodes.clear(); payments.reset(); billing.reset(); work.reset(); files.reset(); lms.reset(); browser.reset(); screens.reset(); workTimers.splice(0).forEach(clearTimeout);; edu.reset(); workTimers.splice(0).forEach(clearTimeout);
    journals.clear();
    seed();
  }
  function seed() {
    // Seed admin + a demo user (running instance) so admin tables are not empty.
    const admin = newUser(o.adminEmails[0] ?? "admin@hermes.test", "Admin", process.env.MOCK_ADMIN_PASSWORD ?? "admin-password");
    const demo = newUser("demo@hermes.test", "Demo User", "demo-password");
    // Education: a student with a study set and a teacher with Period 3 Algebra (the student is in that class).
    const student = newUser("student@hermes.test", "Maya Patel", "student-password");
    const teacher = newUser("teacher@hermes.test", "Daniel Ortiz", "teacher-password");
    edu.seed({ studentId: student.id, teacherId: teacher.id });
    // Lakeview High (school org): admin@ is its school_admin; two teachers and a student who can sign in.
    const rivera = newUser("rivera@hermes.test", "Elena Rivera", "teacher-password");
    const okafor = newUser("okafor@hermes.test", "James Okafor", "teacher-password");
    const noah = newUser("noah@hermes.test", "Noah Kim", "student-password");
    edu.seedSchool({ adminId: admin.id, teacherIds: [rivera.id, okafor.id], studentIds: [noah.id] });
    for (const u of [admin, demo, student, teacher, rivera, okafor, noah]) {
      const st = state.get(u.id)!;
      st.timers.forEach(clearTimeout);
      st.instance = { ...st.instance, status: u === demo ? "asleep" : "running", wokeAt: nowIso(), lastActiveAt: nowIso() };
      // Seeded people are not new: they passed the first-run welcome long ago (it hides the composer until it is passed).
      st.settings.onboarding = { ...st.settings.onboarding, seenAt: nowIso() };
    }
  }
  seed();

  return {
    async start() {
      await new Promise<void>((r) => apiServer.listen(o.apiPort, o.host, r));
      await new Promise<void>((r) => edgeServer.listen(o.edgePort, o.host, r));
      const host = o.host === "0.0.0.0" ? "127.0.0.1" : o.host;
      apiUrl = process.env.MOCK_PUBLIC_API_URL ?? `http://${host}:${(apiServer.address() as AddressInfo).port}`;
      edgeUrl = process.env.MOCK_PUBLIC_EDGE_URL ?? `http://${host}:${(edgeServer.address() as AddressInfo).port}`;
      return { apiUrl, edgeUrl };
    },
    async stop() {
      for (const s of state.values()) s.timers.forEach(clearTimeout);
      edu.stop();
      workTimers.splice(0).forEach(clearTimeout);
      for (const set of sockets.values()) for (const s of set) s.ws.terminate();
      wss.close();
      apiServer.closeAllConnections(); edgeServer.closeAllConnections();
      await Promise.all([new Promise((r) => apiServer.close(r)), new Promise((r) => edgeServer.close(r))]);
    },
    reset,
    /** Test hook: flip a paired computer online/offline (same as POST /__mock/computer/status {deviceId, online}); emits `device.presence`. */
    setDeviceOnline,
    addCredentialRequest, addPayment,
    /** Direct access to the fake processor (tests). */
    payments,
    billing,
    /** Fake Classroom/Canvas (packages/mock-api/src/lms.ts); tokens: LMS_MOCK_TOKENS. */
    lms, lmsTokens: LMS_MOCK_TOKENS,
    /** The education mock (test helpers: putBlob, setLms, captureToken). */
    edu,
    userIdByEmail: (email: string) => byEmail.get(email.toLowerCase()),
  };
}
