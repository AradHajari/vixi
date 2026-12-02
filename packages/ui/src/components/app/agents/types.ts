// Settings → "Coding agents and subscriptions": the shapes the screen renders.
// Agent ids match AgentId (FACTORY-API.md). Detection facts come from the node's `coder.detect` (ADAPTER-EVENTS.md),
// relayed by control as GET /v1/coding/agents (contract: qa-archive/software-factory/SETTINGS-AGENTS-API.md); usage shapes
// are what control returns from GET /v1/coding/usage. Nothing here ever carries a token, key or account id.

export type AgentKey = "hermes" | "claude-code" | "codex" | "opencode" | "cursor" | "antigravity" | "gemini";
export const AGENT_KEYS: AgentKey[] = ["hermes", "claude-code", "codex", "opencode", "cursor", "antigravity", "gemini"];
/** Name to show; brand names are not translated. */
export const AGENT_NAME: Record<AgentKey, string> = { hermes: "Vixi", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", cursor: "Cursor", antigravity: "Antigravity", gemini: "Gemini CLI" };
export const AGENT_ICON: Record<AgentKey, string> = { hermes: "sparkle", "claude-code": "code", codex: "code", opencode: "code", cursor: "code", antigravity: "code", gemini: "code" };

export type ConnectKind = "cli_login" | "api_key" | "none";
export type CheckState = "never" | "ok" | "failed";

export interface AgentInfo {
  id: AgentKey;
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  /** How it signs in right now: the user's subscription, an API key Vixi holds in the Keychain, or not at all. */
  auth: "subscription" | "api_key" | null;
  plan: string | null;            // "Max", "Plus", "Pro", or null when the tool does not say
  /** The ways to connect it: its own login, a pasted key, or none needed (Vixi's own agent). */
  connect: ConnectKind[];
  keySet: boolean;
  enabled: boolean;               // the account-wide switch
  check: { state: CheckState; at: string | null; ms: number | null; message: string | null };
  computerName: string | null;    // where it was found
  installHint: string | null;     // one command or link when not installed
}

export type LimitStatus = "ok" | "warning" | "limited";
export interface UsageWindow {
  window: string;                 // "5h" | "7d" | "primary" | "secondary" | ...
  utilization: number | null;     // 0..1, null = not reported
  resetsAt: string | null;        // ISO
  status: LimitStatus;
}
export interface UsagePeriod { tokens: number | null; costUsd: number | null }
export interface ProjectUsage { projectId: string; name: string; tokens: number | null; costUsd: number | null }
export interface AgentUsage {
  agent: AgentKey;
  plan: string | null;
  /** provider = its own endpoint, cli = its status command, logs = parsed session logs, counted = only what Vixi counted, none = nothing. */
  source: "provider" | "cli" | "logs" | "counted" | "none";
  windows: UsageWindow[];
  session: UsagePeriod | null; week: UsagePeriod | null; month: UsagePeriod | null;
  byProject: ProjectUsage[];
  syncedAt: string | null;
}

/** What starting a sign-in answered (the node's `coder.connect`): browser = the tool opened the browser (url = its link, for a copy),
 *  terminal = a Terminal window runs `command`. `error` = it could not start. */
export interface ConnectInfo { started?: boolean; method?: "browser" | "terminal"; url?: string | null; command?: string; message?: string; error?: string }
/** Where one sign-in is, for the card: starting, waiting for the person, or failed with a plain reason. */
export type SignInPhase =
  | { kind: "starting" }
  | { kind: "waiting"; method: "browser" | "terminal"; url: string | null; command: string | null }
  | { kind: "failed"; reason: string; timedOut: boolean; command: string | null };

export interface CheckResult { ok: boolean; ms: number | null; message: string | null }

/** What the screen calls. The HTTP version (api.ts) talks to control, which relays to the node; tests pass a fake. */
export interface AgentsApi {
  /** True when keys can be entered here (the desktop app: the key goes to this computer's Keychain). The web shows "open the desktop app". */
  keysHere?: boolean;
  list(signal?: AbortSignal): Promise<AgentInfo[]>;
  usage(projectId?: string, signal?: AbortSignal): Promise<AgentUsage[]>;
  connect(id: AgentKey): Promise<ConnectInfo | void>;
  /** Open Terminal on this computer running the tool's own sign-in (desktop app only). */
  openTerminal?(id: AgentKey): Promise<void>;
  setKey(id: AgentKey, key: string): Promise<void>;
  clearKey(id: AgentKey): Promise<void>;
  check(id: AgentKey): Promise<CheckResult>;
  setEnabled(id: AgentKey, enabled: boolean): Promise<void>;
}
