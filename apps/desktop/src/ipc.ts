/**
 * The only door between the bundled UI and the Rust shell. Everything goes through `invoke`/`listen` so tests can pass a
 * fake and no other module imports a Tauri API (except the http fetch the host hands to the client).
 */
import type { ServerChoice } from "@hermes/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface Ipc {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  /** Raw binary body (Tauri binary IPC: no JSON, no number array). */
  invokeRaw<T = unknown>(cmd: string, body: ArrayBuffer | Uint8Array, headers?: Record<string, string>): Promise<T>;
  listen<T = unknown>(event: string, cb: (payload: T) => void): Promise<() => void>;
}

export const tauriIpc: Ipc = {
  invoke: (cmd, args) => invoke(cmd, args),
  invokeRaw: (cmd, body, headers) => invoke(cmd, body, headers ? { headers } : undefined),
  listen: async (event, cb) => listen(event, (e) => cb(e.payload as never)),
};

export type DesktopOs = "macos" | "windows" | "linux";

/** What `app_info` tells the UI about this install. */
export interface AppInfo {
  version: string;
  env: string;
  apiUrl: string;
  edgeUrl: string;
  /** The public web origin (return URLs, shareable links). */
  webUrl: string;
  /** The self-hosted server the person chose; null on Vixi Cloud. */
  server?: ServerChoice | null;
  /** The server can be changed here (false when the environment sets it). */
  serverSwitch?: boolean;
  os: DesktopOs;
  deviceName: string;
  /** The tray icon exists (false on a Linux desktop without a status notifier). */
  tray: boolean;
  updatesConfigured: boolean;
  nodeBundled: boolean;
  /** Native approval (Touch ID / Windows Hello / polkit) can run on this machine. */
  nativeApproval: boolean;
  logDir: string;
}

export interface PickedMeta { path: string; name: string; size: number; mime: string }
