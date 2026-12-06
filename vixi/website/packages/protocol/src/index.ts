import type { GatedFeature, PlanInfo } from "./billing.ts";
import { DEFAULT_ROUTE_ORDER, RouteOrder, type Payment, type PaymentsConfig } from "./payments.ts";
import { isValidTimezone } from "./cron.ts";
import type { Edition, RegistrationMode } from "./self-hosted.ts";
import type { SocialProvider } from "./social-login.ts";
export * from "./internal-session.ts";
export * from "./partial.ts";
export * from "./social-login.ts";
export * from "./payments.ts";
export * from "./billing.ts";
export * from "./plan-usage.ts";
export * from "./files.ts";
export * from "./edu.ts";
export * from "./chart.ts";
export * from "./org.ts";
export * from "./knowledge.ts";
export * from "./memory-wording.ts";
export * from "./sso.ts";
export * from "./self-hosted.ts";
export * from "./risk.ts";
export * from "./approvals.ts";
export * from "./approval-view.ts";
export * from "./kits.ts";
export * from "./cron.ts";
export * from "./time.ts";
export * from "./user-agents.ts";
export * from "./work.ts";
export * from "./workflows.ts";
export * from "./dlp.ts";
export * from "./shopify.ts";
export * from "./browser.ts";
export * from "./screens.ts";
export * from "./genui.ts";
export * from "./starters.ts";
import { INTERESTS, InterestSchema } from "./starters.ts";
export * from "./access.ts";
export * from "./connect.ts";
export * from "./replaced-devices.ts";
export * from "./swarm.ts";
export * from "./team-choice.ts";
export * from "./models.ts";
export * from "./usage.ts";
export * from "./realtime.ts";
export * from "./notify.ts";
import { DEFAULT_NOTIFY_PREFS, NotifyPrefs } from "./notify.ts";
// Hermes Cloud shared protocol types and validators. Source of truth: docs/API.md.
import { z } from "zod";
import type { AccessItem, ConnectionAccessDef } from "./access.ts";
import connectionsJson from "../connections.json" with { type: "json" };

export const Platform = z.enum(["ios", "android", "web", "desktop", "node", "browser"]);
export type Platform = z.infer<typeof Platform>;

/** Pairing `os` values that make a node a browser (platform `browser`, docs/BROWSER.md); anything else pairs as a computer (`node`). */
export const BROWSER_OSES = ["chrome", "edge", "brave", "arc", "chromium", "safari", "firefox"] as const;
/** Chromium-based browsers: they run Hermes for Chrome and count toward the `chrome` connection. */
export const CHROMIUM_OSES = ["chrome", "edge", "brave", "arc", "chromium"] as const;
export const isBrowserOs = (os: string | null | undefined): boolean => !!os && (BROWSER_OSES as readonly string[]).includes(os.toLowerCase());
export const isChromiumOs = (os: string | null | undefined): boolean => !!os && (CHROMIUM_OSES as readonly string[]).includes(os.toLowerCase());

export const DeviceInfo = z.object({
  name: z.string().min(1).max(80),
  platform: Platform,
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "base64url Ed25519 public key"),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

export interface User {
  id: string; email: string; name: string; role: "user" | "admin"; createdAt: string;
  /** The account has a password (absent from older servers). */
  hasPassword?: boolean;
  /** The address was proven (emailed code, Google, SSO or the signed-in confirm step). Absent from older servers. */
  emailVerified?: boolean;
}
export interface Device {
  id: string; name: string; platform: Platform; createdAt: string; lastSeenAt: string | null;
  current?: boolean; revokedAt: string | null;
  /** Pairing os for computers and browsers (`macos`, `linux`, `chrome`, `safari`…); null for apps. */
  os?: string | null;
  /** Rough place of the last sign-in ("Toronto, CA"), when the server knows it. */
  location?: string | null;
  /** True for control's own runtime device (a teammate's or a workflow's "Vixi AI workflow runtime"): listed in Devices, but not a computer the person paired and never counted toward the computer limit. */
  platformHeld?: boolean;
  /** Browser connections only: id of the newer browser device (same os, same base name) that took this offline one's place after a re-install. Computed per request, never stored; absent from older servers. Clients fold these away, nothing is removed. */
  replacedBy?: string | null;
}
/** GET /v1/nodes/pair/info?code=: what a pending pairing code would connect (no tokens). */
export interface PairInfo {
  name: string; os: string; expiresIn: number; platform: "node" | "browser";
  /** Set when the plan blocks pairing this code (second computer on Free/Plus), computed by the rule approve enforces. Absent on older servers. */
  limit?: { feature: GatedFeature; message: string } | null;
  /** Where the code was requested from (the device that showed it). Absent on older servers. */
  requester?: { ip?: string | null; agent?: string | null } | null;
}
/**
 * Control room (docs/handoffs/control-room-server-todo.md). The instance lists the user's computers at
 * GET /u/hermes-cloud/nodes; a Mac running the Vixi AI app adds `computer_status` (node.register `computer`).
 */
export interface ComputerStatus {
  installed: boolean;
  permissions: { accessibility: boolean; screen_recording: boolean };
  /** How many apps the user allowed (never the list). */
  apps: number;
  /** The Mac asks before every state-changing action. */
  approval: boolean;
  /** Emergency stop is on; only the Mac can turn control back on. */
  stopped: boolean;
  ready: boolean;
  /** False when this OS has no screen-control driver at all (Linux, Windows today). Absent on an older node. */
  supported?: boolean;
}
export interface ComputerNode {
  id: string; node_id?: string; name: string; os: string; online: boolean; last_seen: string | null; caps: string[];
  /** The computer's own hostname when `name` is the one given in Devices (Rename); still matches when Vixi is asked. */
  host_name?: string | null;
  /** True for any machine with terminal/files; the computer-use state is `computer_status`. */
  computer?: boolean;
  /** The node's own version (vixi-node / hermes-node). */
  version?: string | null;
  /** The Vixi AI desktop app around the node (it updates itself); absent for apps from before in-app updates, the CLI, or an older instance. */
  app_version?: string | null;
  /** Absent on an older instance. */
  platform?: "macos" | "windows" | "linux" | "other";
  /** Can this computer ever do screen control? Absent on an older instance (the client falls back to the OS). */
  computer_control_supported?: boolean;
  /** Absent on an older instance or a node that predates computer control. */
  computer_status?: ComputerStatus | null;
  /** Screen lease (docs/SWARM.md §5): which session holds this computer's screen now. Absent on an older instance. */
  screen?: { holder: string | null; holder_goal: string | null; since?: number | string | null } | null;
}
/** A computer action waiting for a yes/no on the user's phone (and on the Mac); the first answer wins. */
export interface NodeApproval {
  id: string;
  nodeId: string; nodeName: string;
  kind: string;
  /** One line, never typed secrets or images (e.g. `click element_index=4`). */
  summary: string;
  /** Epoch milliseconds; after this the request is denied. */
  expiresAt: number;
  /**
   * Per-request value the computer generated and the phone must sign with Allow (see `nodeApprovalProofString`).
   * Absent from older instances or computers: the phone then cannot Allow (Decline still works).
   */
  nonce?: string;
  /** Raised by a swarm helper (docs/SWARM.md §4): the root chat it belongs to, and the helper's label ("Helper “…” on Mac"). */
  sessionId?: string;
  label?: string;
}
/** The phone's answer to an Allow: made by its biometric payment key, verified by the computer itself (the instance only relays it). */
export interface NodeApprovalProof {
  /** Seconds since the epoch. */
  ts: number;
  nonce: string;
  /** base64url Ed25519 signature over `nodeApprovalProofString(...)`. */
  sig: string;
  /** The signing phone's device id (the computer looks its payment key up at the control plane). */
  signer: string;
}
/** What the phone's payment key signs to answer a computer-use approval; `nodeId` is the computer's device id (`NodeApproval.nodeId`). */
export const nodeApprovalProofString = (requestId: string, nodeId: string, allow: boolean, ts: number, nonce: string) =>
  `node-approval:v1:${requestId}:${nodeId}:${allow ? "allow" : "deny"}:${ts}:${nonce}`;
export interface AuthResult {
  user: User; device: Device; accessToken: string; refreshToken: string; expiresIn: number;
  /**
   * Something the person must be told after this sign-in. `password_cleared`: proving the address removed a password that was
   * set before the address was confirmed (pre-hijack defence), and signed out every other session; offer to set a new one.
   */
  notice?: "password_cleared";
}
/** Self-serve "Download your data" (POST/GET /v1/account/export). The zip stays downloadable for 7 days. */
export interface DataExport {
  id: string; state: "preparing" | "ready" | "failed"; createdAt: string;
  expiresAt?: string; size?: number; message?: string;
}

export const InstanceStatus = z.enum(["provisioning", "running", "waking", "draining", "asleep", "error"]);
export type InstanceStatus = z.infer<typeof InstanceStatus>;
/** In line for a start because Vixi AI is at capacity: 1 = next; `etaSec` null when no honest estimate exists. */
export interface InstanceQueue { position: number; etaSec: number | null; since: string }
export interface InstanceState {
  status: InstanceStatus; lastActiveAt: string | null; wokeAt: string | null; image: string | null; node: string | null;
  /** Set while waiting for capacity (POST /v1/instance/wake answers 202); absent/null otherwise and from older servers. */
  queue?: InstanceQueue | null;
  /** "device" while a computer is this account's runner (its reconnect after a restart takes ~20 s, longer than a cloud wake hold). Absent for the cloud and from older servers. */
  runner?: "device";
}

/**
 * Approval mode (Settings.reviewMode). The instance applies it as Hermes `approvals.mode` (manual / smart / off).
 * Legacy values (before 2026-10-16) migrate: always→manual, actions→manual, never→auto.
 */
export const ReviewMode = z.enum(["manual", "smart", "auto"]);
export type ReviewMode = z.infer<typeof ReviewMode>;
const LEGACY_REVIEW_MODES: Record<string, ReviewMode> = { always: "manual", actions: "manual", never: "auto" };
/** Maps legacy review-mode values to current ones; anything else passes through (the schema validates it). */
export function normalizeReviewMode(v: unknown): unknown {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(LEGACY_REVIEW_MODES, v) ? LEGACY_REVIEW_MODES[v] : v;
}
/** What always needs the user's approval (or is blocked), whatever the mode. */
/** What stays blocked whatever the mode and whatever is allowed in Settings → Auto mode (docs/AUTO-MODE.md). */
export const APPROVAL_FLOORS: readonly string[] = [
  "Reading Vixi's own protected secrets (its sign-in tokens and sessions)",
  "Operating the Vixi AI app itself or changing its permissions",
  "Changing the firewall or security settings of your Vixi computer",
];
export const FLOORS_NOTE =
  "In Auto, Vixi goes ahead without asking, including deleting, sending as you, uploading, passwords and protected apps. " +
  "Turn off what it should still ask about in Settings → Auto mode. Whatever you allow, Vixi never pays or buys without your " +
  "approval on your own device (Face ID, fingerprint or passkey), and never reads its own protected secrets or " +
  "operates the Vixi AI app itself.";

/**
 * Risky actions Vixi may do WITHOUT asking while a chat is on Auto (Settings.autoAllow; docs/AUTO-MODE.md). Owner policy
 * (2026-11-09): every one is allowed by default; the switches are opt-outs. One the user turned off still asks in Auto (never
 * silently blocked). Manual and Smart chats are unaffected: they ask as before.
 * The same keys are used by control, the instance (hermes_cloud) and the device node (hermes_node).
 */
export const AUTO_ACTIONS = [
  "quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords",
  "protected_apps",
] as const;
export const AutoAction = z.enum(AUTO_ACTIONS);
export type AutoAction = z.infer<typeof AutoAction>;
export interface AutoActionInfo { key: AutoAction; label: string; description: string; dangerous: boolean }
/** Actions Auto never allows (owner rule 2026-11-22, overrides the 2026-11-09 policy): paying and buying. Every payment, in every
 *  mode including Auto, is approved by the user on their own device (Face ID, fingerprint or passkey); the agent's own
 *  click never counts. A stored `true` for one of these is ignored (:func:`autoAllowed`) and rewritten to false when settings are read or saved. */
export const ALWAYS_ASK_ACTIONS: readonly AutoAction[] = ["payments"];
export const alwaysAsks = (k: string): boolean => (ALWAYS_ASK_ACTIONS as readonly string[]).includes(k);
export const AUTO_ACTION_INFO: readonly AutoActionInfo[] = [
  { key: "quit_close", dangerous: false, label: "Quit apps and close windows",
    description: "Quit or force-quit apps on your computer, close windows and documents, log out, restart it or put it to sleep." },
  { key: "submit_forms", dangerous: false, label: "Submit forms and sign in on websites",
    description: "Click Submit, Sign in, Sign up, Book, Apply, Confirm or Save on websites in your own browser." },
  { key: "install", dangerous: true, label: "Install and uninstall software",
    description: "Install or uninstall apps and packages: Install buttons, and commands like pip, npm, brew or apt." },
  { key: "destructive", dangerous: true, label: "Delete and erase",
    description: "Delete files, emails and items, empty the trash, discard changes, overwrite, reset or erase, also from commands (rm -r, git reset --hard, dropping a database)." },
  { key: "send_as_you", dangerous: true, label: "Send messages as you",
    description: "Send emails and messages as you (Mail, WhatsApp, Telegram, Slack, websites), and post or publish." },
  { key: "uploads", dangerous: true, label: "Upload files and data to the internet",
    description: "Send files or data from your Vixi computer to other servers (curl, scp, rsync and similar)." },
  { key: "payments", dangerous: true, label: "Pay and buy",
    description: "Vixi always asks first: every payment is approved by you on your own device with Face ID, fingerprint or passkey, in every mode including Auto. This can't be turned on." },
  { key: "passwords", dangerous: true, label: "Type passwords and codes",
    description: "Type into password, card number, security code and one-time code fields." },
  { key: "protected_apps", dangerous: true, label: "Use protected apps",
    description: "Use Finder, Terminal, System Settings, Keychain, password managers, App Store, Xcode, Shortcuts and similar apps you allowed." },
];
/** Version of the allow-list's meaning. 2 (2026-11-09): everything is allowed by default and the switches are opt-outs. A
 *  saved list without it was chosen when the switches were opt-ins; control reads it as the default instead. */
export const AUTO_ALLOW_VERSION = 2;
export const AutoAllow = z.object({
  /** Everything below, including actions added later. */
  all: z.boolean(),
  actions: z.object(Object.fromEntries(AUTO_ACTIONS.map((k) => [k, z.boolean()])) as Record<AutoAction, z.ZodBoolean>),
  /** AUTO_ALLOW_VERSION when saved; control stamps it on every save. */
  v: z.number().int().optional(),
});
export type AutoAllow = z.infer<typeof AutoAllow>;
/** Auto accepts every approval by default (owner policy 2026-11-09), except paying and buying, which always wait for the user's
 *  own approval on their device (owner rule 2026-11-22, ALWAYS_ASK_ACTIONS). */
export const DEFAULT_AUTO_ALLOW: AutoAllow = {
  all: true,
  actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, !alwaysAsks(k)])) as Record<AutoAction, boolean>,
  v: AUTO_ALLOW_VERSION,
};
export function autoAllowed(a: AutoAllow, k: AutoAction): boolean {
  if (alwaysAsks(k)) return false;
  return a.all || a.actions[k] === true;
}
/** `a` with every always-ask action forced off (a stored or submitted `payments: true` is ignored). */
export function normalizeAutoAllow(a: AutoAllow): AutoAllow {
  if (!ALWAYS_ASK_ACTIONS.some((k) => a.actions[k])) return a;
  return { ...a, actions: { ...a.actions, ...Object.fromEntries(ALWAYS_ASK_ACTIONS.map((k) => [k, false])) } };
}
/** The allowed keys, `all` expanded (what control sends to the instance as `autoAllow`). */
export function autoAllowList(a: AutoAllow): AutoAction[] {
  return AUTO_ACTIONS.filter((k) => autoAllowed(a, k));
}
/** True when `next` allows something `prev` did not: control then requires a recent sign-in or a passkey. */
export function loosensAutoAllow(prev: AutoAllow, next: AutoAllow): boolean {
  return AUTO_ACTIONS.some((k) => autoAllowed(next, k) && !autoAllowed(prev, k)) || (next.all && !prev.all);
}
export interface ReviewModeInfo { value: ReviewMode; label: string; short: string; description: string }
export const REVIEW_MODES: readonly ReviewModeInfo[] = [
  {
    value: "manual", label: "Ask every time", short: "Ask every time",
    description: "Vixi asks you before it runs any command or file action that looks risky (deleting, overwriting, installing, changing system settings). Reading and searching just happen.",
  },
  {
    value: "smart", label: "Smart — ask only for risky actions", short: "Smart",
    description: "An AI safety reviewer checks each flagged command first: clearly safe ones go ahead on their own, and Vixi asks you only for the genuinely risky ones.",
  },
  {
    value: "auto", label: "Auto — don't ask", short: "Auto",
    description: "Vixi works without asking you, risky actions included (deleting, sending as you, paying within your limits, passwords…). Turn off what should still ask in Settings → Auto mode.",
  },
];
export function reviewModeInfo(mode: unknown): ReviewModeInfo {
  const m = normalizeReviewMode(mode);
  return REVIEW_MODES.find((r) => r.value === m) ?? REVIEW_MODES[0]!;
}
/** Per-chat override (manual / smart / auto, same meaning as the default); null = follow Settings. */
export type SessionApprovalMode = ReviewMode | null;
/** Instance approval state (`GET /u/hermes-cloud/approvals?session=`). */
export interface ApprovalState {
  mode: ReviewMode; sessionMode: SessionApprovalMode; effective: ReviewMode; floors: string[];
  /** Set on the answer to a mode switch: how many waiting approval cards the switch settled. */
  settled?: number;
}

/** Allowed default / per-chat compaction trigger limits (tokens, clamped to each model's context window). */
export const COMPACTION_LIMIT_MIN = 100_000;
export const COMPACTION_LIMIT_MAX = 800_000;
export const DEFAULT_COMPACTION_LIMIT = 250_000;
export const COMPACTION_LIMIT_PRESETS = [150_000, 250_000, 400_000, 500_000, 750_000] as const;

export const Onboarding = z.object({ seenAt: z.string().datetime().nullable(), interests: z.array(InterestSchema).max(INTERESTS.length) });
export type Onboarding = z.infer<typeof Onboarding>;

export const Settings = z.object({
  codingDefaultEngine: z.enum(["claude_code", "codex"]).nullable(),
  bestOfTwo: z.boolean(),
  keepAwakeUntil: z.string().datetime().nullable(),
  reviewMode: z.preprocess(normalizeReviewMode, ReviewMode),
  spendCapPerTxn: z.number().nonnegative(),
  spendCapMonthly: z.number().nonnegative(),
  currency: z.string().length(3),
  /** Payment route preference (docs/PAYMENTS.md "Payment routes"): the best available route is preselected. */
  paymentRoutes: RouteOrder,
  /** Risky actions allowed without asking in Auto (docs/AUTO-MODE.md). */
  autoAllow: AutoAllow,
  /** The user's IANA time zone, saved automatically from the device they last opened (reminders, schedules, the
   *  agent's clock). null until a device reports one. */
  timeZone: z.string().max(64).refine(isValidTimezone, "unknown time zone").nullable(),
  /** First-run welcome (docs/qa/2026-10-29/fixes/onboarding-starters.md): when it was seen (server clock) and the picked interests. */
  onboarding: Onboarding.default({ seenAt: null, interests: [] }),
  /** Chat notifications (notify.ts): the global switch, the event types and the workspace / project / chat overrides. */
  notify: NotifyPrefs.default(DEFAULT_NOTIFY_PREFS),
  /** Default token threshold where Vixi summarizes earlier messages (clamped to each model's window; default 250k). */
  compactionLimit: z.number().int().min(COMPACTION_LIMIT_MIN).max(COMPACTION_LIMIT_MAX).default(DEFAULT_COMPACTION_LIMIT),
});
export type Settings = z.infer<typeof Settings>;
export const DEFAULT_SETTINGS: Settings = {
  codingDefaultEngine: null, bestOfTwo: false, keepAwakeUntil: null, reviewMode: "auto",
  spendCapPerTxn: 100, spendCapMonthly: 500, currency: "CAD", paymentRoutes: [...DEFAULT_ROUTE_ORDER],
  autoAllow: DEFAULT_AUTO_ALLOW, timeZone: null, onboarding: { seenAt: null, interests: [] }, notify: DEFAULT_NOTIFY_PREFS, compactionLimit: DEFAULT_COMPACTION_LIMIT,
};

export type CodingEngine = "claude_code" | "codex" | "hermes";
/** HANDOFF B9 default-engine rule. `broken` lists connected-but-failing engines. */
export function chooseCodingEngine(opts: {
  claudeCode: boolean; codex: boolean; saved: "claude_code" | "codex" | null; override?: CodingEngine;
  broken?: Array<"claude_code" | "codex">;
}): { engine: CodingEngine; needsChoice: boolean; fallbackFrom?: "claude_code" | "codex" } {
  const broken = new Set(opts.broken ?? []);
  const ok = { claude_code: opts.claudeCode && !broken.has("claude_code"), codex: opts.codex && !broken.has("codex") };
  if (opts.override) {
    if (opts.override === "hermes" || ok[opts.override]) return { engine: opts.override, needsChoice: false };
  }
  if (opts.claudeCode && opts.codex) {
    if (!opts.saved) return { engine: ok.claude_code ? "claude_code" : ok.codex ? "codex" : "hermes", needsChoice: true };
    if (ok[opts.saved]) return { engine: opts.saved, needsChoice: false };
    const other = opts.saved === "claude_code" ? "codex" : "claude_code";
    return { engine: ok[other] ? other : "hermes", needsChoice: false, fallbackFrom: opts.saved };
  }
  if (opts.claudeCode) return ok.claude_code ? { engine: "claude_code", needsChoice: false } : { engine: "hermes", needsChoice: false, fallbackFrom: "claude_code" };
  if (opts.codex) return ok.codex ? { engine: "codex", needsChoice: false } : { engine: "hermes", needsChoice: false, fallbackFrom: "codex" };
  return { engine: "hermes", needsChoice: false };
}

export type AuthKind = "oauth" | "device_code" | "qr_link" | "secret" | "paste_token" | "device_only" | "node_pair" | "extension" | "shop_install" | "telegram_bot" | "site_account";
export interface ConnectionDef {
  id: string; name: string; icon: string; auth: AuthKind; scopes?: string[]; unlocks: string[];
  /** OAuth capabilities (access.ts): non-write ones are requested at first connect, write ones on demand. */
  access?: ConnectionAccessDef[];
  /** Normalized scope → scopes it covers, so grants made under older, broader lists still count. */
  implies?: Record<string, string[]>;
  fields?: Array<{ name: string; label: string; secret: boolean }>; requires?: string;
  /** How to get the credential (secret connections), shown with the fields. */
  help?: string;
  /**
   * `site_account` (shopping, food, rides, marketplaces: docs/SHOPPING.md): the store's sign-in origins. Connecting saves a
   * Saved site login for the first one; the login is filled on every one of them (regional sites, the sign-in host).
   */
  sites?: string[];
  /** Grouping for the Connections tab ("shopping"). */
  category?: string;
}
export const CONNECTIONS = connectionsJson as ConnectionDef[];
/** `connecting` is client-local (a connect dialog is open); the server never returns it for a card, only from a flow's /poll. */
export type ConnectionState = "not_connected" | "connecting" | "connected" | "needs_attention";
export interface Connection {
  id: string; name: string; kind: AuthKind; icon: string; state: ConnectionState; account?: string | null;
  unlocks: string[]; configured: boolean; fields?: ConnectionDef["fields"]; help?: string;
  /** ConnectionDef.category ("shopping"). */
  category?: string;
  /** OAuth capabilities and whether the stored grant allows each (write ones are allowed on demand). */
  access?: AccessItem[];
  /** Connected, but the user turned off some read access at consent. Neutral (their choice), never a warning. */
  limited?: boolean;
  /** Shopify only: the store lacks permissions this version needs; the card offers "Reconnect to grant new permissions". */
  needsReconnect?: boolean; missingScopes?: string[];
  /** Browser extensions (Chrome, Safari) that read connected: each paired browser and whether its extension is online now. */
  browsers?: BrowserPresence[];
}
/** One paired browser of an extension connection: online = its extension has a live link now (edge presence). */
export interface BrowserPresence { id: string; name: string; online: boolean; lastSeenAt: string | null }

export interface CredentialRequest {
  id: string; service: string; fields: Array<{ name: string; label: string; secret: boolean }>;
  reason: string; scope: string; /** Site the login is for (https://host), when the teammate said. */ origin?: string | null;
  /** `site_login`: saved into Saved site logins for `origin` (Vixi fills it on that site only). */
  kind?: "secret" | "site_login";
  /** `social`: the user chose "Continue with <provider>" instead of a password (QA-160); `provider` says which. */
  status: "pending" | "fulfilled" | "declined" | "expired" | "cancelled" | "social"; createdAt: string;
  provider?: SocialProvider | null;
}

export const ActivitySnapshot = z.object({
  instanceId: z.string(),
  at: z.string().datetime(),
  lastUserActivityAt: z.string().datetime().nullable(),
  activeRuns: z.number().int().nonnegative(),
  activeSubagents: z.number().int().nonnegative(),
  backgroundProcesses: z.number().int().nonnegative(),
  kanbanRunning: z.number().int().nonnegative(),
  browserBusy: z.boolean(),
  voiceOpen: z.boolean(),
  nextCronFireAt: z.string().datetime().nullable(),
  pinnedAwakeUntil: z.string().datetime().nullable(),
  /**
   * What `nextCronFireAt` is (docs/SWARM.md §14.5): `wake_me` = a chat's timed wake-up (control may wake just in time),
   * `cron` = a scheduled job; null when `nextCronFireAt` is null. Optional: older images don't send it.
   */
  nextWakeKind: z.enum(["wake_me", "cron"]).nullable().optional(),
  /**
   * Active helpers of open swarm runs (docs/SWARM.md §14.5): `live` do work now; `parked` wait on a time, mail, an
   * event, the person's answer or their own helpers (swarm.db `members.waiting_on`) and do nothing until woken. A parked
   * helper is still a thread blocked inside the gateway: a plain sleep (driver stop, SIGTERM) ends it (the next boot marks
   * it interrupted); only a hibernate (gVisor checkpoint) keeps it. The earliest parked deadline is in nextCronFireAt
   * (`wake_me`). So parked helpers keep the instance awake unless the sleep hibernates (liveSubagents `parkedMaySleep`).
   * Optional: older images don't send it.
   */
  helpers: z.object({ live: z.number().int().nonnegative(), parked: z.number().int().nonnegative() }).optional(),
  /**
   * Boot phases of this wake (ms since the instance agent started), on the first snapshot after boot only: containerMs,
   * healthMs, gatewayWarmMs, sessionDbMs, readyMs, partial, steps {imports, tools, envProbe, modelContext, proxy}.
   * Control logs it as `instance.boot.timing`. Optional: older images don't send it.
   */
  boot: z.record(z.string(), z.union([z.number(), z.boolean(), z.null(), z.record(z.string(), z.number())])).optional(),
});
export type ActivitySnapshot = z.infer<typeof ActivitySnapshot>;

export const STALE_AFTER_MS = 5 * 60 * 60 * 1000;
/**
 * No idle sleep while a cron fire or timed wake_me is due within this (control CRON_GUARD_MS overrides it). It must be
 * well above the longest scheduler wake lead (cron: 1-5 min) plus a drain (17-27 s, at most 75 s) and a cold wake (~10 s),
 * or the instance is woken again right after it went to sleep. 10 min leaves every sleep >= ~4 min (cron) / ~9 min
 * (wake_me); it was 30 min, which kept every swarm waiting under half an hour awake for the whole wait.
 */
export const CRON_GUARD_MS = 10 * 60 * 1000;

/** The next time the instance must be up for (nextCronFireAt) and whether it is a timed wake_me or a cron fire. */
export function nextFire(s: Pick<ActivitySnapshot, "nextCronFireAt" | "nextWakeKind">): { at: number; kind: "cron" | "wake_me" } | null {
  const at = s.nextCronFireAt ? Date.parse(s.nextCronFireAt) : NaN;
  return Number.isNaN(at) ? null : { at, kind: s.nextWakeKind === "wake_me" ? "wake_me" : "cron" };
}

/** How the caller's sleep treats parked swarm helpers (see liveSubagents). */
export type SubagentOpts = { parkedMaySleep?: boolean };

/**
 * Subagents that need the instance awake. Older images (no `helpers`): every async delegation. With `helpers` (images
 * since §14.5), by default every helper, live or parked, or every delegation, whichever is more: a plain sleep (driver
 * stop, SIGTERM) ends a parked helper's thread. `parkedMaySleep` is for a sleep that hibernates (gVisor checkpoint, the
 * threads survive in the snapshot): then only the live helpers, or the delegations not accounted for by parked helpers
 * (one outside any swarm run still counts), whichever is more; the parked deadlines wake it through nextCronFireAt.
 */
export function liveSubagents(s: Pick<ActivitySnapshot, "activeSubagents" | "helpers">, opts: SubagentOpts = {}): number {
  if (!s.helpers) return s.activeSubagents;
  if (opts.parkedMaySleep) return Math.max(0, s.helpers.live, s.activeSubagents - s.helpers.parked);
  return Math.max(0, s.helpers.live + s.helpers.parked, s.activeSubagents);
}

/** HANDOFF B4: an instance may sleep only when every condition holds. `opts.parkedMaySleep`: the sleep hibernates (liveSubagents). */
export function isStale(s: ActivitySnapshot, now: number, lastSeenForeground?: number | null, staleAfterMs: number = STALE_AFTER_MS, cronGuardMs: number = CRON_GUARD_MS, opts: SubagentOpts = {}): { stale: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const last = Math.max(s.lastUserActivityAt ? Date.parse(s.lastUserActivityAt) : 0, lastSeenForeground ?? 0);
  if (!last || now - last < staleAfterMs) reasons.push("recent_user_activity");
  if (s.activeRuns > 0) reasons.push("active_runs");
  if (liveSubagents(s, opts) > 0) reasons.push("active_subagents");
  if (s.backgroundProcesses > 0) reasons.push("background_processes");
  if (s.kanbanRunning > 0) reasons.push("kanban_running");
  if (s.browserBusy) reasons.push("browser_busy");
  if (s.voiceOpen) reasons.push("voice_open");
  if (s.pinnedAwakeUntil && Date.parse(s.pinnedAwakeUntil) > now) reasons.push("pinned_awake");
  const next = nextFire(s);
  if (next && next.at <= now + cronGuardMs) reasons.push(next.kind === "wake_me" ? "wake_due" : "cron_due");
  // No activity ever recorded counts as "not recent" only if the instance itself has been up 5h; callers pass wokeAt via lastSeenForeground.
  if (!last) reasons.splice(reasons.indexOf("recent_user_activity"), 1, "no_activity_record");
  return { stale: reasons.length === 0, reasons };
}

// Edge client frames
export const ClientFrame = z.object({
  ch: z.enum(["rpc", "events", "presence", "hands", "vault", "push-ack", "ping", "pong", "auth"]),
  id: z.string().optional(),
  kind: z.string(),
  body: z.unknown().optional(),
});
export type ClientFrame = z.infer<typeof ClientFrame>;

// Tunnel frames
export const TunnelFrame = z.discriminatedUnion("t", [
  z.object({ t: z.literal("req"), id: z.string(), method: z.string(), path: z.string(), headers: z.record(z.string(), z.string()), body: z.string().optional() }),
  z.object({ t: z.literal("res"), id: z.string(), status: z.number().int(), headers: z.record(z.string(), z.string()) }),
  z.object({ t: z.literal("data"), id: z.string(), b64: z.string() }),
  z.object({ t: z.literal("end"), id: z.string() }),
  z.object({ t: z.literal("err"), id: z.string(), message: z.string() }),
  z.object({ t: z.literal("cancel"), id: z.string() }),
  z.object({ t: z.literal("hands"), to: z.string().optional(), from: z.string().optional(), frame: z.unknown() }),
  z.object({ t: z.literal("ping") }),
  z.object({ t: z.literal("pong") }),
  // Control -> instance: the org or plan changed, re-read now (work = org context, settings = plan/permissions).
  z.object({ t: z.literal("refresh"), what: z.enum(["work", "settings"]) }),
  // Instance -> edge (SWARM.md §14.2): an account event for the tunnel's own user, published by the edge on the person's
  // channel without a control hop. The edge accepts only TUNNEL_EVENT_KINDS, checks the body's schema, size and rate.
  z.object({ t: z.literal("event"), kind: z.string().min(1).max(60), body: z.unknown() }),
]);
export type TunnelFrame = z.infer<typeof TunnelFrame>;
/** The account event kinds an instance may send on its tunnel (`{t:"event"}`); everything else goes through control. */
export const TUNNEL_EVENT_KINDS = ["swarm.event"] as const;
export type TunnelEventKind = (typeof TUNNEL_EVENT_KINDS)[number];

export const EDGE_ALLOWED_PREFIXES = [
  "/api/sessions", "/v1/runs", "/v1/models", "/v1/skills", "/v1/toolsets", "/api/jobs", "/health", "/v1/capabilities", "/hermes-cloud/",
];
export function edgePathAllowed(path: string): boolean {
  if (path.includes("..")) return false;
  return EDGE_ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(p.endsWith("/") ? p : p + "/") || path.startsWith(p + "?"));
}

/** Legacy name for a payment request (v1 `Mandate`). v2 contract: ./payments.ts, docs/PAYMENTS.md. */
export type Mandate = Payment;
export function refreshSigningString(deviceId: string, ts: number): string {
  return `refresh:${deviceId}:${ts}`;
}

export interface ClientConfig {
  apiUrl: string; edgeUrl: string; webUrl: string; version: string;
  /** `eduClasses`: Vixi AI for Education classes (EDU_CLASSES_ENABLED); absent on old control = false, hide class UI. */
  features: { google: boolean; apple: boolean; magicLinkEmail: boolean; eduClasses?: boolean; /** Passkey sign-in (discoverable credentials) on the web. */ passkeys?: boolean };
  /** Absent on old control versions. */
  payments?: PaymentsConfig;
  /** Hermes plans (docs/BILLING.md); absent on old control versions. */
  plans?: PlanInfo[];
  /** Self-hosted servers (self-hosted.ts). Absent on old control versions, which are all cloud. */
  edition?: Edition;
  registrationMode?: RegistrationMode;
  needsSetup?: boolean;
  endpoints?: { apiUrl: string; edgeUrl: string; webUrl: string };
}
export * from "./oauth-hosts.ts";
export * from "./redact.ts";
