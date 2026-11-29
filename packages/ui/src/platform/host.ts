/**
 * The Host: everything the shared UI needs from the shell it runs in. The web app, Tauri (macOS/Windows/Linux) and
 * Capacitor (iOS/Android) each provide one; the UI never imports a platform SDK. A shell reports what it can do in
 * `caps` and the UI hides what is missing (no empty gap). Differences between shells are explicit here, never accidental.
 */
import type { DiscoveredServer, SecretStore, ServerChoice } from "@hermes/client";
import type { PublicRuntimeConfig } from "../lib/env";

export type Platform = "web" | "macos" | "windows" | "linux" | "ios" | "android";

export interface PickedFile { name: string; type: string; size: number; blob: Blob; path?: string }

export interface HostCaps {
  files: boolean; camera: boolean; scan: boolean; dictate: boolean; haptics: boolean; push: boolean; share: boolean;
  /** Native approval (Touch ID / Windows Hello / Face ID) before a sensitive Allow leaves the card. */
  nativeApproval: boolean;
  /** A device node (computer use, local files) runs beside this shell. */
  node: boolean;
  /** Global shortcut / tray / menu bar (desktop). */
  desktopChrome: boolean;
  /** Check for and install app updates. */
  updates: boolean;
  /** Can run this computer's own Claude Code / Codex login and hand back the credential (desktop). */
  localCli?: boolean;
}

export const NO_CAPS: HostCaps = { files: false, camera: false, scan: false, dictate: false, haptics: false, push: false, share: false, nativeApproval: false, node: false, desktopChrome: false, updates: false };

export interface NativeCardSetup { publishableKey: string; clientSecret: string; customerId: string; ephemeralKey: string; currency?: string }

export interface ApprovalPrompt { title: string; body?: string; rows?: { label: string; value: string }[] }

/** More than one window (desktop app): each window shows one chat; one chat never has two windows. */
export interface HostWindows {
  /** This webview's window: "main" or "win-N". */
  label: string;
  secondary: boolean;
  /** Open a window on the chat (and helper `run:member`), or bring forward the one that has it; null = a new empty chat. */
  open(chat: string | null, helper?: string | null): Promise<void>;
  /** This window now shows the chat (null = a new chat), with its title. Resolves with the label of ANOTHER window that already has it. */
  setChat(chat: string | null, helper: string | null, title: string | null): Promise<string | null>;
  /** The sidebar of this window opened or closed (saved with the window). */
  setSidebar(open: boolean): void;
  /** Sidebar state this window was opened with (secondary windows start collapsed); null = use the saved preference. */
  initialSidebar: boolean | null;
  /** Chat keys that have a window, with the window's label; called now and on every change. */
  onChange(cb: (open: ReadonlyMap<string, string>) => void): () => void;
  /** Settings: reopen the windows of the last run at launch. */
  reopenAtLaunch?: { get(): Promise<boolean>; set(on: boolean): Promise<void> };
}

export interface Host {
  platform: Platform;
  /** Several windows, one per chat (desktop app only). */
  windows?: HostWindows;
  /** "web" for a browser tab; the installed app's kind otherwise. */
  kind: "web" | "desktop" | "mobile";
  caps: HostCaps;
  /** API/edge URLs. Absent on the web: the app reads /config.json served by its own origin. */
  runtime?: PublicRuntimeConfig;
  /**
   * Installed apps can sign in to a self-hosted server instead of Vixi Cloud. Absent on the web: a page belongs to the
   * server it came from. `discover` validates (client `server.ts`); `choose` saves the confirmed server and restarts the
   * app on it, with that server's own `secrets()` and network allow-list. `current` null = Vixi Cloud.
   */
  server?: { current: ServerChoice | null; discover(origin: string): Promise<DiscoveredServer>; choose(server: ServerChoice | null): Promise<void> };
  /** The public web origin: where return URLs (Stripe, OAuth), shareable links and marketing pages live. */
  origin(): string;
  /** Secure token storage (Keychain / Keystore / OS credential store / IndexedDB). */
  secrets?(): Promise<SecretStore>;
  /** Network access for the API/edge client when the webview's own fetch is not the right path (Tauri: requests leave from Rust, so no CORS entry is needed for the app's origin). */
  fetch?: typeof fetch;
  /** WebSocket implementation for the edge channel when the webview's own cannot be used (same reason as `fetch`). */
  WebSocket?: typeof WebSocket;
  device: { name: string; platform: "ios" | "android" | "web" | "desktop" };
  /** The installed app's build (Capacitor bundle, desktop release); Report a problem sends it. Absent on the web, which uses its build-time NEXT_PUBLIC_APP_VERSION. */
  version?: string;
  /**
   * In-app updates (the desktop app; present only when this build has an update feed). The app checks by itself on launch and every
   * few hours and downloads quietly; `check` does the same now and resolves with the version that is ready (null: this is the latest).
   * `install` restarts into it. `onReady` fires when a background check has one ready.
   */
  updater?: { check(): Promise<{ version: string } | null>; install(): Promise<void>; onReady(cb: (version: string) => void): () => void };
  openExternal(url: string): Promise<void>;
  /** Run an OAuth/SSO flow in the system browser and resolve with the callback URL (app deep link). */
  authSession?(url: string): Promise<string>;
  pickFiles?(opts?: { accept?: string[]; multiple?: boolean }): Promise<PickedFile[]>;
  camera?(): Promise<PickedFile | null>;
  scan?(): Promise<PickedFile[]>;
  /**
   * Native dictation. Rejects with an Error whose `code` is a Web Speech error code (`no-speech`, `not-allowed`,
   * `audio-capture`, `network`, `service-not-allowed`); the UI turns it into text. Resolves with what was heard
   * (may be `""` only when the user stopped it).
   */
  dictate?(onPartial: (text: string) => void, signal: AbortSignal): Promise<string>;
  haptic?(kind: "tap" | "success" | "warning"): void;
  share?(opts: { title?: string; text?: string; url?: string; file?: PickedFile }): Promise<void>;
  /** Save bytes to the user's disk / Files app (download that the webview cannot do). */
  saveFile?(name: string, blob: Blob): Promise<void>;
  /** Runs this computer's own `claude setup-token` / Codex login (the user's browser opens) and returns the credential. */
  /** Starts pairing this computer with the signed-in account (the desktop app approves its own code). */
  connectThisComputer?(): Promise<void>;
  /**
   * This computer's paired node, when one runs beside the shell: its local `node_id` (the UI maps it to the control device id
   * through `client.computers()`), name and OS. New chats then start with this computer as their origin. Null when unpaired.
   */
  localNode?(): Promise<{ nodeId: string; name: string; os: "macos" | "windows" | "linux" } | null>;
  /**
   * Signs this computer out of the account and stops its helper. Resolves with the message key (namespace `app.devices`) of a toast to show
   * when the account could not be reached to remove it there too, otherwise null.
   */
  removeThisComputer?(): Promise<string | null>;
  /** Shows this computer's pairing code and QR (copy it, or scan it with a phone). */
  showPairCode?(): void;
  /**
   * The Safari switch of this Mac's Vixi AI helper (the Mac app only). `enabled` is null while the helper is not running;
   * `set(true)` may ask for Touch ID and rejects with a user-readable message.
   */
  safari?: { enabled(): Promise<boolean | null>; set(on: boolean): Promise<void>; requestAccess?(): Promise<void> };
  /**
   * The "Vixi Chrome window" switch (desktop app with the bundled helper, any OS): browser control WITHOUT the extension. The helper
   * opens the installed Chrome on its own Vixi profile and drives it (docs/benchmarks/answers/F11.md). Same contract as `safari`.
   */
  vixiChrome?: { enabled(): Promise<boolean | null>; set(on: boolean): Promise<void> };
  /**
   * "Run Vixi on this computer" (desktop app only, docs/perf/on-device-offload.md): the helper runs the user's agent here
   * while the computer is on. `status` is null while the helper is not running.
   */
  /**
   * Settings > Coding agents on the desktop app (bundled node): API keys go to the node's Keychain-backed store, never to the
   * cloud. `check` is a tiny real test turn with the saved key. Absent on the web: the screen then points at the desktop app.
   */
  codingKeys?: {
    list(): Promise<Record<string, boolean>>;
    set(agent: string, key: string): Promise<void>;
    clear(agent: string): Promise<void>;
    check(agent: string): Promise<{ ok: boolean; ms: number | null; message: string | null }>;
  };
  /** The system folder picker (desktop app with the bundled node). Choosing a folder also allows it on this computer; null = cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** The loopback bridge to this computer's folders and coding tools (software factory): the app starts it, the page gets URL + token. */
  factoryBridge?: () => Promise<{ url: string; token: string } | null>;
  localRunner?: { status(): Promise<LocalRunnerStatus | null>; set(on: boolean): Promise<void>; setPreferred?(on: boolean): Promise<void> };
  /**
   * "This computer" (desktop app with the bundled node): the folders Vixi may use here (the node's workspaces; off = remembered
   * but not allowed) and Launch at login. The node's `no_workspaces` error points people at this card.
   */
  thisComputer?: {
    folders(): Promise<HostFolder[]>;
    /** Opens the system folder picker; null = cancelled. */
    add(): Promise<HostFolder | null>;
    set(path: string, enabled: boolean): Promise<void>;
    remove(path: string): Promise<void>;
    launchAtLogin?: { get(): Promise<boolean>; set(on: boolean): Promise<void> };
  };
  /** Settings → "Full access to this computer" (desktop): Vixi's terminal and files reach everything the person can, no sandbox. `set(true)` asks the person in a native dialog first and rejects with "cancelled" if they decline. */
  fullAccess?: { get(): Promise<boolean>; set(on: boolean): Promise<void> };
  localLogin?(id: "claude_code" | "codex"): Promise<{ token?: string; authJson?: string }>;
  approve?(prompt: ApprovalPrompt): Promise<"once" | "always" | "deny" | null>;
  /** Native payment sheet (Apple Pay / Google Pay / cards) for saving a card. Absent → the Stripe.js Payment Element is used. Resolves "added" or "cancelled"; throws with a user-readable message. */
  payments?: { addCard(setup: NativeCardSetup): Promise<"added" | "cancelled"> };
  /** A running turn, for the Lock Screen / Dynamic Island (iOS Live Activity). `id` is the session id. Fire-and-forget; absent = nothing shown. */
  turnActivity?(e: { id: string; phase: "start" | "step" | "end"; title?: string; step?: string; status?: "done" | "failed" | "stopped" }): void;
  /** Remote push (APNs/FCM). Present only when this build can register; absent → the UI uses local notifications. "failed" = registration error, timeout or offline. */
  push?: { enable(): Promise<"on" | "denied" | "failed">; disable(): Promise<void> };
  /** A local notification; `path` (e.g. /app?s=<session>) opens on click where the shell supports it. */
  notify?(opts: { title: string; body?: string; path?: string }): Promise<void>;
  /** Asks the OS for permission to show notifications (first time "Notifications on this device" is turned on). */
  notifyPermission?(): Promise<boolean>;
  /** Opens this app's notification settings in the system (after the user refused the prompt, the only way back). */
  openNotifySettings?(): Promise<void>;
  /** App-level links (vixi://…, https universal links): the router path to open. */
  onDeepLink?(cb: (path: string) => void): () => void;
  onVisibility?(cb: (visible: boolean) => void): () => void;
  /** Android system Back. `cb` returns true when the UI used it (closed a layer); otherwise the shell goes back in
   *  history, or sends the app to the background on the first screen. */
  onBack?(cb: () => boolean): () => void;
  /** Called by the shell once the first screen has painted (hide splash, mark a live-update bundle good). */
  ready?(): void;
}

export function mockHost(overrides: Partial<Host> = {}): Host {
  return {
    platform: "web", kind: "web", caps: NO_CAPS, origin: () => "http://localhost",
    device: { name: "Test device", platform: "web" }, openExternal: async () => undefined, ...overrides,
  };
}

let current: Host | null = null;
export function setHost(h: Host): void { current = h; }
/** The configured host, or a web host when none was set (the Next.js app never calls setHost). */
export function getHost(): Host { return current ?? (current = webHost()); }
/** The host if one is in use yet, without falling back (a crash screen before the shell mounted must not pin the web host). */
export function peekHost(): Host | null { return current; }

/** Browser tab: everything comes from the page itself. The macOS app loads this same page in a WKWebView, so it reports
 *  kind "desktop" there: it is an installed app (no associated domain for passkeys, no web push), not a browser tab. */
export function webHost(): Host {
  return {
    platform: "web", kind: isMacApp() ? "desktop" : "web", caps: NO_CAPS,
    origin: () => (typeof location === "undefined" ? "" : location.origin),
    device: { name: "", platform: "web" }, // name filled by lib/hermes.ts from the user agent
    openExternal: async (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
    // The macOS app's WKWebView sets window.__vixiLocalNode after each load when this Mac is paired (WebView.swift).
    localNode: async () => {
      const n = typeof window === "undefined" ? null : (window as { __vixiLocalNode?: { nodeId?: unknown; name?: unknown } }).__vixiLocalNode;
      return n && typeof n.nodeId === "string" ? { nodeId: n.nodeId, name: typeof n.name === "string" ? n.name : "Mac", os: "macos" } : null;
    },
    // The macOS app's WKWebView has no web push: it posts local notifications through its "vixiNotify" reply handler.
    ...(macNotify() ? {
      notify: async (o: { title: string; body?: string; path?: string }) => { await macNotify()?.postMessage({ op: "show", title: o.title, body: o.body ?? "", path: o.path ?? "/app" }); },
      notifyPermission: async () => (await macNotify()?.postMessage({ op: "authorize" })) === true,
      // Older app builds answer "unknown op" (a rejection): the chip then keeps its explanation only.
      openNotifySettings: async () => { await macNotify()?.postMessage({ op: "settings" }); },
    } : {}),
  };
}

const macNotify = () => (typeof window === "undefined" ? null
  : (window as { webkit?: { messageHandlers?: { vixiNotify?: { postMessage(m: unknown): Promise<unknown> } } } }).webkit?.messageHandlers?.vixiNotify ?? null);

/** The Vixi AI macOS app's WKWebView: its "vixiNotify" reply handler, or its user agent suffix (WebView.swift). */
export function isMacApp(): boolean {
  if (typeof window === "undefined") return false;
  return !!macNotify() || (typeof navigator !== "undefined" && /\bTavixMac\//.test(navigator.userAgent));
}

/** The origin return URLs and shareable links use: the web origin in a shell, the page origin on the web. */
export function appOrigin(): string { return getHost().origin(); }

/** The helper's on-device runner (python/hermes_node runner.py `snapshot`). */
export interface LocalRunnerStatus { enabled: boolean; state: string; detail: string; gen?: number | null; version?: string | null; role?: string | null; preferred?: boolean }

/** A folder on this computer Vixi may work in (`enabled` false = switched off, kept in the list). */
export interface HostFolder { path: string; enabled: boolean }
