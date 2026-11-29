/**
 * The Tauri Host (packages/ui/src/platform/host.ts): what `@vixi/ui` gets on macOS, Windows and Linux. Tokens live in the
 * OS keychain, API traffic leaves from Rust (no CORS entry for the app's own origin), files come from the system dialogs,
 * Google/SSO sign-in runs in the system browser and returns through the `tavix://` deep link, and an Allow can be
 * confirmed with Touch ID / Windows Hello / polkit. Dictation is left out on purpose (WKWebView/WebView2/WebKitGTK have no
 * reliable Web Speech); the composer hides the mic when `caps.dictate` is false.
 */
import { discoverServer, serverScope, TOKENS_KEY, type SecretStore, type ServerChoice } from "@hermes/client";
import type { ApprovalPrompt, Host, HostCaps, HostWindows, PickedFile } from "@vixi/ui/platform/host";
import { newNonce, parseDeepLink, quickAskPath } from "./deeplink";
import type { AppInfo, Ipc, PickedMeta } from "./ipc";
import { toOpenMap, type WindowBoot } from "./window-boot";

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SAVE_BYTES = 1024 * 1024 * 1024; // keep equal to files.rs MAX_SAVE_BYTES
/** How long a sign-in in the browser may take before the app stops waiting. */
export const AUTH_TIMEOUT_MS = 10 * 60_000;

/** A keychain call that takes longer than this is most likely macOS asking for the login password (a new build is not yet trusted by the item). */
export const KEYCHAIN_SLOW_MS = 4000;
export const KEYCHAIN_WAIT_EVENT = "vixi:keychain-wait";

/** Calls currently past the slow threshold, across every store instance: the notice shows while this is above 0 and never stacks. */
let slowWaiting = 0;
const emitWait = (on: boolean) => { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(KEYCHAIN_WAIT_EVENT, { detail: on })); };

/**
 * Tells the window (KeychainPill) while a keychain read/write is genuinely slow (> slowMs), so the splash never hangs without a
 * reason. A call that returns promptly (including a prompt denial: no dialog can exist) never shows it; it hides the moment the
 * last slow call returns, success or failure. The Rust side gives up after 5 s, so it cannot stay on.
 */
export function watchKeychain(store: SecretStore, slowMs = KEYCHAIN_SLOW_MS): SecretStore {
  const timed = async <T>(run: () => Promise<T>): Promise<T> => {
    let slow = false;
    const timer = setTimeout(() => { slow = true; if (++slowWaiting === 1) emitWait(true); }, slowMs);
    try { return await run(); } finally { clearTimeout(timer); if (slow && --slowWaiting === 0) emitWait(false); }
  };
  return { get: (k) => timed(() => store.get(k)), set: (k, v) => timed(() => store.set(k, v)), delete: (k) => timed(() => store.delete(k)) };
}

/** Reads each key from the keychain once per session (a failed read is not cached); writes and deletes keep the memory copy in step. */
export function keychainStore(ipc: Ipc, prefix = ""): SecretStore {
  const cache = new Map<string, string | null>();
  return {
    get: async (k) => {
      // The session tokens are rotated by whichever window refreshes first: always read what the shell has, never this window's copy.
      if (k !== TOKENS_KEY && cache.has(k)) return cache.get(k) ?? null;
      const v = (await ipc.invoke<string | null>("secret_get", { key: prefix + k })) ?? null;
      cache.set(k, v);
      return v;
    },
    set: async (k, v) => { await ipc.invoke("secret_set", { key: prefix + k, value: v }); cache.set(k, v); },
    delete: async (k) => { await ipc.invoke("secret_delete", { key: prefix + k }); cache.set(k, null); },
  };
}

/**
 * Tells the shell whether someone is signed in (item 75: the node is not started while the app is signed out). The token store
 * is where sign-in shows: tokens read back at launch or saved = signed in; none at launch, or deleted (sign-out, a session the
 * server ended) = signed out. A failed read says nothing.
 */
export function sessionReportingStore(store: SecretStore, report: (signedIn: boolean) => void): SecretStore {
  return {
    get: async (k) => { const v = await store.get(k); if (k === TOKENS_KEY) report(v !== null); return v; },
    set: async (k, v) => { await store.set(k, v); if (k === TOKENS_KEY) report(true); },
    delete: async (k) => { await store.delete(k); if (k === TOKENS_KEY) report(false); },
  };
}

const bytesBlob = (buf: ArrayBuffer | Uint8Array | number[], type: string) => new Blob([(Array.isArray(buf) ? new Uint8Array(buf) : buf) as BlobPart], { type });

export interface HostDeps {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** For tests. */
  nonce?: () => string;
  setQuickAskGlobal?: (nonce: string) => void;
  timeoutMs?: number;
  /** Which window this is (window-boot.ts); the first window when absent. */
  boot?: WindowBoot;
}

/** Dispatched on `window` for a tavix://connect-computer link; the NodeBanner shows its connect pill again. */
export const CONNECT_COMPUTER_EVENT = "vixi:connect-computer";

export function tauriHost(ipc: Ipc, info: AppInfo, deps: HostDeps = {}): Host & { dispose(): void } {
  let secretStore: SecretStore | undefined; // one store per host: tokens are read from the keychain once per session
  const caps: HostCaps = {
    files: true, camera: false, scan: false, dictate: false, haptics: false, push: false, share: true,
    nativeApproval: info.nativeApproval, node: info.nodeBundled, desktopChrome: true, updates: info.updatesConfigured,
    // "Connect automatically" (localcli.rs) reads ~/.claude and ~/.codex through zsh and BSD `script`: macOS only for now.
    localCli: info.os === "macos",
  };

  // ---- deep links, Quick Ask, and the sign-in return share one listener each, buffered until the UI subscribes ----
  const subs = new Set<(path: string) => void>();
  const buffered: string[] = [];
  let authWaiter: { resolve(url: string): void; reject(e: Error): void } | null = null;
  const deliver = (path: string) => { if (subs.size) subs.forEach((s) => s(path)); else buffered.push(path); };
  const offs: Array<Promise<() => void>> = [
    ipc.listen<string>("deep-link", (raw) => {
      const link = parseDeepLink(raw);
      if (!link) return;
      if (link.kind === "auth") { authWaiter?.resolve(link.url); authWaiter = null; return; }
      // From "Connect this computer" on the web: show the page and bring the connect pill back. Pairing starts only from a
      // click in this app (or the first-ever setup's auto-connect): any page can open a tavix:// link, and it must not undo a
      // removal or a revoke by itself.
      if (link.kind === "pair") {
        deliver("/app/connections");
        if (typeof window !== "undefined") window.dispatchEvent(new Event(CONNECT_COMPUTER_EVENT));
        return;
      }
      deliver(link.path);
    }),
    ipc.listen<{ text: string }>("quick-ask", ({ text }) => {
      const nonce = (deps.nonce ?? newNonce)();
      (deps.setQuickAskGlobal ?? ((n) => { Object.defineProperty(window, "__tavixQuickAsk", { value: Object.freeze({ nonce: n }), configurable: true }); }))(nonce);
      deliver(quickAskPath(text, nonce));
    }),
  ];

  // ---- windows: the Rust registry says which chat is open where; this mirrors it for the sidebar marks ----
  const boot: WindowBoot = deps.boot ?? { label: "main", secondary: false, sidebar: null, path: null };
  let openChats: ReadonlyMap<string, string> = new Map();
  const winSubs = new Set<(m: ReadonlyMap<string, string>) => void>();
  const setOpenChats = (m: ReadonlyMap<string, string>) => { openChats = m; winSubs.forEach((cb) => cb(m)); };
  let winStarted = false;
  const startWindows = () => {
    if (winStarted) return;
    winStarted = true;
    offs.push(ipc.listen<unknown>("chat-windows", (l) => setOpenChats(toOpenMap(l))));
    void ipc.invoke<unknown>("chat_windows").then((l) => setOpenChats(toOpenMap(l)), () => undefined);
  };
  const windows: HostWindows = {
    label: boot.label, secondary: boot.secondary, initialSidebar: boot.sidebar,
    open: async (chat, helper) => { await ipc.invoke("open_chat_window", { chatId: chat, helper: helper ?? null }); },
    setChat: async (chat, helper, title) => (await ipc.invoke<string | null>("window_set_chat", { chatId: chat, helper, title })) ?? null,
    setSidebar: (open) => { void ipc.invoke("window_set_sidebar", { open }).catch(() => undefined); },
    onChange: (cb) => { startWindows(); winSubs.add(cb); cb(openChats); return () => { winSubs.delete(cb); }; },
    reopenAtLaunch: {
      get: async () => (await ipc.invoke<boolean>("windows_reopen", { on: null }).catch(() => true)) !== false,
      set: async (on) => { await ipc.invoke("windows_reopen", { on }); },
    },
  };

  const host: Host & { dispose(): void } = {
    windows,
    platform: info.os, kind: "desktop", caps,
    runtime: { apiUrl: info.apiUrl, edgeUrl: info.edgeUrl, androidApkUrl: null, webUrl: info.webUrl },
    origin: () => info.webUrl,
    // Discovery leaves from Rust (no redirects, no cookies); the choice is checked again there, saved, and the app restarts.
    ...(info.serverSwitch ? {
      server: {
        current: info.server ?? null,
        discover: (origin: string) => discoverServer(origin, async () => {
          const r = await ipc.invoke<{ status: number; body: string }>("server_discover", { server: origin });
          return new Response(r.body, { status: r.status });
        }),
        choose: async (server: ServerChoice | null) => { await ipc.invoke("server_choose", { server }); },
      },
    } : {}),
    secrets: async () => (secretStore ??= sessionReportingStore(watchKeychain(keychainStore(ipc, "hermes." + serverScope(info.server ?? null))), (signedIn) => { void ipc.invoke("session_state", { signedIn }).catch(() => undefined); })),
    device: { name: info.deviceName, platform: "desktop" },
    version: info.version,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.WebSocket ? { WebSocket: deps.WebSocket } : {}),
    openExternal: async (url) => { await ipc.invoke("open_external", { url }); },
    // Already paired: say so in plain words instead of starting a pairing the helper refuses with a command-line hint.
    connectThisComputer: async () => {
      const s = await ipc.invoke<{ paired: boolean; name: string }>("computer_state").catch(() => null);
      if (s?.paired) throw new Error(`This computer is already connected as ${s.name || info.deviceName}.`);
      await ipc.invoke("pair_start");
    },
    removeThisComputer: async () => (await ipc.invoke<string | null>("remove_computer")) ?? null,
    // New chats started here run on this computer when its node is paired (cross-device sessions: origin).
    localNode: async () => {
      const s = await ipc.invoke<{ paired: boolean; nodeId: string | null; name: string }>("computer_state").catch(() => null);
      return s?.paired && s.nodeId ? { nodeId: s.nodeId, name: s.name || info.deviceName, os: info.os } : null;
    },
    showPairCode: () => { window.dispatchEvent(new CustomEvent("vixi:show-pair-code")); },
    // Settings → "Check for updates" (QA-006). Only when this build has a feed (release builds; cmds.rs update_config).
    ...(info.updatesConfigured ? {
      updater: {
        check: async () => {
          const r = await ipc.invoke<{ version: string } | null>("update_check");
          return r ? { version: r.version } : null;
        },
        install: async () => { await ipc.invoke("update_install"); },
        onReady: (cb: (version: string) => void) => {
          let off: (() => void) | null = null;
          let dead = false;
          void ipc.listen<string>("update-available", cb).then((u) => { if (dead) u(); else off = u; });
          return () => { dead = true; off?.(); };
        },
      },
    } : {}),
    // Connections → Safari: the switch that replaces `browser enable safari` on the command line (Mac only).
    ...(info.os === "macos" && info.nodeBundled ? {
      safari: {
        enabled: async () => {
          const s = await ipc.invoke<{ reachable: boolean; browsers?: string[] }>("computer_state").catch(() => null);
          return s?.reachable ? (s.browsers ?? []).includes("safari") : null;
        },
        set: async (on: boolean) => { await ipc.invoke("computer_set_browser", { browser: "safari", on }); },
        // Automation → Safari as "Vixi AI Computer Use": macOS's prompt, then System Settings → Privacy & Security → Automation.
        requestAccess: async () => { await ipc.invoke("computer_request_access", { pane: "automation" }); },
      },
    } : {}),
    // Connections → Chrome → "No extension? Use a Vixi Chrome window": the helper drives its own Chrome profile (any OS).
    ...(info.nodeBundled ? {
      vixiChrome: {
        enabled: async () => {
          const s = await ipc.invoke<{ reachable: boolean; browsers?: string[] }>("computer_state").catch(() => null);
          return s?.reachable ? (s.browsers ?? []).includes("vixi-chrome") : null;
        },
        set: async (on: boolean) => { await ipc.invoke("computer_set_browser", { browser: "vixi-chrome", on }); },
      },
    } : {}),
    ...(info.nodeBundled ? {
      fullAccess: {
        get: async () => !!(await ipc.invoke<boolean>("computer_full_access_get").catch(() => false)),
        set: async (on: boolean) => { await ipc.invoke("computer_full_access_set", { on }); },
      },
    } : {}),
    // Settings → "Run Vixi on this computer" (the helper's on-device runner, docs/perf/on-device-offload.md).
    ...(info.nodeBundled ? {
      codingKeys: {
        list: async () => (await ipc.invoke<Record<string, boolean>>("coding_keys").catch(() => ({}))) ?? {},
        set: async (agent: string, key: string) => { await ipc.invoke("coding_key_set", { agent, key }); },
        clear: async (agent: string) => { await ipc.invoke("coding_key_clear", { agent }); },
        check: (agent: string) => ipc.invoke<{ ok: boolean; ms: number | null; message: string | null }>("coding_key_check", { agent }),
      },
      // "Choose folder…" in Add a project: the system folder picker (Rust `computer_add_folder`). Choosing a folder is the consent,
      // so the same command adds exactly that folder to the node's allowed folders. null = cancelled.
      pickFolder: async () => (await ipc.invoke<{ path: string } | null>("computer_add_folder"))?.path ?? null,
      factoryBridge: async () => (await ipc.invoke<{ url: string; token: string }>("factory_bridge", { origin: window.location.origin }).catch(() => null)) ?? null,
    } : {}),
    ...(info.nodeBundled ? {
      localRunner: {
        status: async () => (await ipc.invoke<{ enabled: boolean; state: string; detail: string; role?: string | null; preferred?: boolean } | null>("runner_status").catch(() => null)) ?? null,
        set: async (on: boolean) => { await ipc.invoke("runner_set", { on }); },
        setPreferred: async (preferred: boolean) => { await ipc.invoke("runner_set_preferred", { preferred }); },
      },
    } : {}),
    localLogin: async (id) => {
      const r = await ipc.invoke<{ token: string | null; auth_json: string | null }>("local_login", { which: id });
      return { ...(r.token ? { token: r.token } : {}), ...(r.auth_json ? { authJson: r.auth_json } : {}) };
    },
    authSession: async (url) => {
      authWaiter?.reject(new Error("Sign-in was started again."));
      const wait = new Promise<string>((resolve, reject) => {
        authWaiter = { resolve, reject };
        setTimeout(() => { if (authWaiter && authWaiter.resolve === resolve) { authWaiter = null; reject(new Error("Sign-in timed out. Try again.")); } }, deps.timeoutMs ?? AUTH_TIMEOUT_MS);
      });
      try { await ipc.invoke("open_external", { url }); } catch (e) { authWaiter = null; throw e; }
      return wait;
    },
    pickFiles: async (opts = {}) => {
      const metas = await ipc.invoke<PickedMeta[]>("pick_files", { accept: opts.accept ?? [], multiple: opts.multiple ?? true });
      const out: PickedFile[] = [];
      for (const m of metas) {
        if (m.size > MAX_FILE_BYTES) throw new Error(`“${m.name}” is larger than 64 MB.`);
        const buf = await ipc.invoke<ArrayBuffer | number[]>("read_picked", { path: m.path });
        out.push({ name: m.name, type: m.mime, size: m.size, path: m.path, blob: bytesBlob(buf, m.mime) });
      }
      return out;
    },
    saveFile: async (name, blob) => {
      if (blob.size > MAX_SAVE_BYTES) throw new Error("That file is too large to save from here (limit 1 GB).");
      const path = await ipc.invoke<string | null>("save_file_target", { name }); // system dialog first: a cancel moves no bytes
      if (!path) return;
      await ipc.invokeRaw("save_file", await blob.arrayBuffer(), { "x-save-path": encodeURIComponent(path) });
    },
    share: async (opts) => {
      const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
      const text = [opts.text, opts.url].filter(Boolean).join("\n");
      try {
        if (nav.share) { await nav.share({ ...(opts.title ? { title: opts.title } : {}), ...(opts.text ? { text: opts.text } : {}), ...(opts.url ? { url: opts.url } : {}) }); return; }
      } catch (e) { if ((e as Error)?.name === "AbortError") return; }
      await ipc.invoke("copy_text", { text }); // no system share sheet here: the link goes to the clipboard
    },
    approve: info.nativeApproval ? async (p: ApprovalPrompt) => {
      const r = await ipc.invoke<"once" | "always" | "deny" | "unavailable" | null>("native_approve", { title: p.title, body: p.body ?? null, rows: p.rows ?? [] });
      // This computer cannot check presence (no Touch ID / Hello / polkit). Rust no longer reports that as a confirmation.
      // The in-app approval card stays the approval: chat.tsx only calls this AFTER the person pressed Allow on that card,
      // so their own choice stands ("once", never a wider "always"); nothing is approved that they did not allow in the app.
      if (r === "unavailable") return "once";
      return r ?? null;
    } : undefined,
    notify: async (o) => {
      // The chat the notice is about (its `/app?s=<id>` path): a chat that is in the focused window needs no notice, and every window
      // runs its own notifier, so the shell also drops a notice it has just shown.
      const chatId = o.path ? new URL(o.path, "http://x").searchParams.get("s") : null;
      await ipc.invoke("notify", { title: o.title, body: o.body ?? null, chatId });
    },
    onDeepLink: (cb) => {
      subs.add(cb);
      for (const p of buffered.splice(0)) cb(p);
      return () => { subs.delete(cb); };
    },
    onVisibility: (cb) => {
      let off: (() => void) | null = null;
      let dead = false;
      void ipc.listen<boolean>("visibility", cb).then((u) => { if (dead) u(); else off = u; });
      const dom = () => cb(document.visibilityState !== "hidden");
      document.addEventListener("visibilitychange", dom);
      return () => { dead = true; off?.(); document.removeEventListener("visibilitychange", dom); };
    },
    ready: () => { void ipc.invoke("window_ready"); },
    dispose: () => { offs.forEach((o) => void o.then((u) => u())); },
  };
  if (!host.approve) delete host.approve;
  return host;
}
