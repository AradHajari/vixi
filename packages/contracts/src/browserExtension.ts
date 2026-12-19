import * as Schema from "effect/Schema";

/**
 * The Vixi browser extension (`apps/browser-extension`) pairs a real Chrome-family
 * browser with this server so agents can drive the user's own tabs through the
 * `preview_*` tools. Wire between the extension and the server is JSON-RPC 2.0
 * over `/ws/browser-extension` (see `BROWSER_EXTENSION_PROTOCOL`).
 */

export const BROWSER_EXTENSION_WS_PATH = "/ws/browser-extension";
export const BROWSER_EXTENSION_PAIR_PATH = "/api/browser-extension/pair";
export const BROWSER_EXTENSION_DOWNLOAD_PATH = "/api/browser-extension/download.zip";
export const BROWSER_EXTENSION_PAIRING_TTL_MS = 10 * 60_000;

export const BrowserExtensionDeviceId = Schema.String.check(Schema.isMaxLength(128));
export type BrowserExtensionDeviceId = typeof BrowserExtensionDeviceId.Type;

export const BrowserExtensionTab = Schema.Struct({
  tabId: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  active: Schema.Boolean,
  /** Inside the extension's red "Vixi" tab group (opened or claimed by an agent). */
  agent: Schema.optional(Schema.Boolean),
});
export type BrowserExtensionTab = typeof BrowserExtensionTab.Type;

export const BrowserExtensionDevice = Schema.Struct({
  deviceId: BrowserExtensionDeviceId,
  label: Schema.String,
  /** "chrome" | "edge" | "brave" | "arc" | "vivaldi" | "opera" | "chromium" */
  browser: Schema.String,
  extensionVersion: Schema.optional(Schema.String),
  online: Schema.Boolean,
  pairedAt: Schema.String,
  lastSeenAt: Schema.optional(Schema.String),
  tabs: Schema.Array(BrowserExtensionTab),
});
export type BrowserExtensionDevice = typeof BrowserExtensionDevice.Type;

export const BrowserExtensionPairing = Schema.Struct({
  /** One-time code, e.g. "VX7-K2Q9". */
  code: Schema.String,
  /** One-click setup link: the app's Settings → Browser page with `?pair=<code>`; the extension's content script offers to pair from it. */
  url: Schema.String,
  /** Server origin the extension should connect to. */
  server: Schema.String,
  expiresAt: Schema.String,
});
export type BrowserExtensionPairing = typeof BrowserExtensionPairing.Type;

export const BrowserExtensionInstall = Schema.Struct({
  /** Built unpacked extension folder on the server host (Load unpacked); null when not built/bundled. */
  folderPath: Schema.NullOr(Schema.String),
  /** Server-relative zip download (`BROWSER_EXTENSION_DOWNLOAD_PATH`) when a build is available. */
  downloadPath: Schema.NullOr(Schema.String),
  /** Chrome Web Store listing once published (server setting / env `VIXI_BROWSER_EXTENSION_STORE_URL`). */
  storeUrl: Schema.NullOr(Schema.String),
});
export type BrowserExtensionInstall = typeof BrowserExtensionInstall.Type;

export const BrowserExtensionState = Schema.Struct({
  devices: Schema.Array(BrowserExtensionDevice),
  defaultDeviceId: Schema.NullOr(BrowserExtensionDeviceId),
  pairing: Schema.NullOr(BrowserExtensionPairing),
  install: BrowserExtensionInstall,
  /** Threads whose agent last chose the user's browser, so their preview shows it live. */
  threadTargets: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ deviceId: BrowserExtensionDeviceId, tabId: Schema.NullOr(Schema.Number) }),
    ),
  ),
});
export type BrowserExtensionState = typeof BrowserExtensionState.Type;

export const BrowserExtensionCreatePairingInput = Schema.Struct({
  /** Origin the user reaches this server at (window.location.origin); the extension connects there. */
  server: Schema.String,
});
export const BrowserExtensionDeviceInput = Schema.Struct({ deviceId: BrowserExtensionDeviceId });
export const BrowserExtensionSetDefaultDeviceInput = Schema.Struct({
  deviceId: Schema.NullOr(BrowserExtensionDeviceId),
});

export class BrowserExtensionError extends Schema.TaggedError<BrowserExtensionError>()(
  "BrowserExtensionError",
  { message: Schema.String },
) {}

/** HTTP `POST BROWSER_EXTENSION_PAIR_PATH` body / response (unauthenticated; the one-time code is the credential). */
export const BrowserExtensionPairRequest = Schema.Struct({
  code: Schema.String,
  label: Schema.String,
  browser: Schema.String,
  extensionVersion: Schema.optional(Schema.String),
});
export const BrowserExtensionPairResponse = Schema.Struct({
  deviceId: BrowserExtensionDeviceId,
  /** Long-lived per-browser bearer token; sent as WS subprotocols `["vixi-browser", token]`. */
  token: Schema.String,
});

// Extension ⇄ server JSON-RPC 2.0 (the extension's HNP dispatcher). Server → extension: tool.invoke
// {call_id, tool, args, timeout_s} → {call_id, ok, result, truncated}, tool.cancel {call_id}. Extension →
// server: node.register {deviceId, label, browser, extensionVersion, tools} request, tabs.update {tabs} notify.
export const BROWSER_EXTENSION_PROTOCOL = {
  invoke: "tool.invoke",
  cancel: "tool.cancel",
  register: "node.register",
  tabsUpdate: "tabs.update",
} as const;

/** Extension tool names the bridge relies on, beyond the ported `browser.*` set. */
export const BROWSER_EXTENSION_NEW_TOOLS = [
  "browser.batch",
  "browser.draw",
  "browser.mouse",
  "browser.handoff",
] as const;

/** Result of the `preview_connect_browser` MCP tool; the chat renders it as an inline Connect Chrome card. */
export const BrowserExtensionConnectRequest = Schema.Struct({
  connected: Schema.Boolean,
  defaultDeviceId: Schema.NullOr(BrowserExtensionDeviceId),
  pairing: Schema.NullOr(BrowserExtensionPairing),
  install: BrowserExtensionInstall,
  message: Schema.String,
});
export type BrowserExtensionConnectRequest = typeof BrowserExtensionConnectRequest.Type;
