import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import type { MemoryPaths } from "../core/paths.ts";
import type { ScopeContext } from "../core/scope.ts";
import { MemoryStore } from "../core/store.ts";

declare const __MEMORY_CLI_VERSION__: string | undefined;
export const VERSION = typeof __MEMORY_CLI_VERSION__ === "string" ? __MEMORY_CLI_VERSION__ : "dev";

export const openStore = (paths: MemoryPaths): MemoryStore => {
  NodeFS.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  return MemoryStore.open({ storage: openNodeSqlite(paths.db) });
};

/** Agents launch MCP servers and hooks in the project directory, so cwd picks the repo scope. */
export const cwdContext = (cwd: string = process.cwd()): ScopeContext => ({ cwd });

/**
 * Background sync for a long-running command. It follows `config.json`, so `sync setup` or
 * `sync off` in another terminal takes effect without restarting this process.
 */
export const startSync = async (
  store: MemoryStore,
  paths: MemoryPaths,
  onRemoteOps: () => void,
  log: (message: string) => void,
) => {
  try {
    const { SyncHub } = await import("../sync/hub.ts");
    return SyncHub.start({ store, paths, onRemoteOps });
  } catch (error) {
    log(`sync disabled: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
};

/** Whether opening a browser here would show the user anything (not over SSH or headless). */
export const hasDisplay = (env: NodeJS.ProcessEnv = process.env, platform = process.platform) => {
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (platform === "darwin" || platform === "win32") return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
};

export const openInBrowser = (url: string) => {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const child = NodeChildProcess.spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
};
