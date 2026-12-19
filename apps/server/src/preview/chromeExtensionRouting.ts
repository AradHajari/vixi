import type { BrowserExtensionDevice } from "@t3tools/contracts";

const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;

/** Maps random bytes onto the unambiguous alphabet (no 0/O, 1/I/L). */
export const pairingCodeFromBytes = (bytes: Uint8Array): string =>
  Array.from(bytes.subarray(0, PAIRING_CODE_LENGTH), (byte) => PAIRING_ALPHABET[byte % 31]).join(
    "",
  );

export const formatPairingCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Accepts the code with or without the dash, in any case. */
export const normalizePairingCode = (input: string): string =>
  input.replace(/[\s-]/g, "").toUpperCase();

export type ExtensionTargetResolution =
  | { readonly _tag: "device"; readonly deviceId: string; readonly tabId?: number }
  | { readonly _tag: "offline"; readonly deviceId: string; readonly label: string }
  | { readonly _tag: "unknown"; readonly requested: string }
  | { readonly _tag: "none" };

/** Tab ids are only unique per browser, so a numeric tab matches by id alone, never by URL digits. */
export const asTabId = (tab: string | number): number | undefined => {
  const id =
    typeof tab === "number" ? tab : /^\d+$/.test(tab.trim()) ? Number(tab.trim()) : Number.NaN;
  return Number.isInteger(id) ? id : undefined;
};

const findTab = (device: BrowserExtensionDevice, tab: string | number) => {
  const id = asTabId(tab);
  if (id !== undefined) return device.tabs.find((candidate) => candidate.tabId === id);
  const needle = String(tab).toLowerCase();
  return device.tabs.find(
    (candidate) =>
      candidate.url.toLowerCase().includes(needle) ||
      candidate.title.toLowerCase().includes(needle),
  );
};

/**
 * Chosen device first: an explicit device wins (offline is an error, never a fallback); otherwise
 * the default device when online, looking at other online devices only for a requested tab the
 * default lacks. `none` means the built-in preview browser.
 */
export const resolveExtensionTarget = (input: {
  readonly devices: ReadonlyArray<BrowserExtensionDevice>;
  readonly defaultDeviceId: string | null;
  readonly requestedDeviceId?: string | undefined;
  readonly requestedTab?: string | number | undefined;
}): ExtensionTargetResolution => {
  const withTab = (device: BrowserExtensionDevice): ExtensionTargetResolution => {
    const tab = input.requestedTab === undefined ? undefined : findTab(device, input.requestedTab);
    return { _tag: "device", deviceId: device.deviceId, ...(tab ? { tabId: tab.tabId } : {}) };
  };
  if (input.requestedDeviceId !== undefined) {
    const requested = input.requestedDeviceId.toLowerCase();
    const device =
      input.devices.find((candidate) => candidate.deviceId === input.requestedDeviceId) ??
      input.devices.find((candidate) => candidate.label.toLowerCase() === requested);
    if (!device) return { _tag: "unknown", requested: input.requestedDeviceId };
    if (!device.online) return { _tag: "offline", deviceId: device.deviceId, label: device.label };
    return withTab(device);
  }
  const chosen = input.devices.find((candidate) => candidate.deviceId === input.defaultDeviceId);
  if (!chosen?.online) return { _tag: "none" };
  if (input.requestedTab === undefined || findTab(chosen, input.requestedTab)) {
    return withTab(chosen);
  }
  const elsewhere = input.devices.find(
    (candidate) =>
      candidate.online &&
      candidate.deviceId !== chosen.deviceId &&
      findTab(candidate, input.requestedTab!) !== undefined,
  );
  return withTab(elsewhere ?? chosen);
};

export interface ExtensionToolResult {
  readonly ok: boolean;
  readonly result: unknown;
  readonly truncated?: boolean;
  /** The JSON-RPC `result` as sent, for non-tool requests such as `stream.start`. */
  readonly raw?: unknown;
}

export type ExtensionInbound =
  | {
      readonly _tag: "register";
      readonly id: string | number;
      readonly params: Record<string, unknown>;
    }
  | { readonly _tag: "ping"; readonly id: string | number }
  | { readonly _tag: "tabs"; readonly tabs: ReadonlyArray<unknown> }
  | { readonly _tag: "streamFrame"; readonly params: Record<string, unknown> }
  | { readonly _tag: "streamEnded"; readonly params: Record<string, unknown> }
  | {
      readonly _tag: "response";
      readonly id: string | number;
      readonly result: ExtensionToolResult;
    }
  | { readonly _tag: "unknownRequest"; readonly id: string | number; readonly method: string }
  | { readonly _tag: "ignored" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Classifies one JSON-RPC 2.0 frame from the extension. */
export const parseExtensionMessage = (raw: string): ExtensionInbound => {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return { _tag: "ignored" };
  }
  if (!isRecord(message)) return { _tag: "ignored" };
  const id = message.id;
  const hasId = typeof id === "string" || typeof id === "number";
  if (typeof message.method === "string") {
    const params = isRecord(message.params) ? message.params : {};
    if (message.method === "tabs.update") {
      return { _tag: "tabs", tabs: Array.isArray(params.tabs) ? params.tabs : [] };
    }
    if (message.method === "stream.frame") return { _tag: "streamFrame", params };
    if (message.method === "stream.ended") return { _tag: "streamEnded", params };
    if (!hasId) return { _tag: "ignored" };
    if (message.method === "node.register") return { _tag: "register", id, params };
    if (message.method === "node.ping") return { _tag: "ping", id };
    return { _tag: "unknownRequest", id, method: message.method };
  }
  if (!hasId) return { _tag: "ignored" };
  if (isRecord(message.error)) {
    return {
      _tag: "response",
      id,
      result: {
        ok: false,
        result: {
          code: String(message.error.code ?? "rpc_error"),
          message: String(message.error.message ?? "Extension request failed."),
        },
      },
    };
  }
  const result = isRecord(message.result) ? message.result : {};
  return {
    _tag: "response",
    id,
    result: {
      ok: result.ok !== false,
      result: result.result ?? null,
      ...(result.truncated === true ? { truncated: true } : {}),
      raw: message.result,
    },
  };
};

export const jsonRpcResult = (id: string | number, result: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, result });

export const jsonRpcError = (id: string | number, code: number, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

export const jsonRpcRequest = (id: string | number, method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });

export const jsonRpcNotification = (method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", method, params });

/** Sanitizes a `tabs.update` entry; drops anything that is not a tab. */
export const toExtensionTab = (value: unknown) => {
  if (!isRecord(value) || typeof value.tabId !== "number") return undefined;
  return {
    tabId: value.tabId,
    title: typeof value.title === "string" ? value.title : "",
    url: typeof value.url === "string" ? value.url : "",
    active: value.active === true,
    ...(value.agent === true ? { agent: true } : {}),
  };
};
