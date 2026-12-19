import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { MemoryPaths } from "../core/paths.ts";
import type { MemorySyncConfig } from "./types.ts";

export const ICLOUD_SYNC_SUBDIR = "Library/Mobile Documents/com~apple~CloudDocs/PersonalMemorySync";

/** `icloud` → the iCloud Drive folder; `~` → home. */
export const resolveSyncDir = (dir: string, home: string = NodeOS.homedir()): string => {
  const trimmed = dir.trim();
  if (trimmed.toLowerCase() === "icloud") return NodePath.join(home, ICLOUD_SYNC_SUBDIR);
  return NodePath.resolve(trimmed.replace(/^~(?=$|\/)/, home));
};

const readConfigFile = (path: string): Record<string, unknown> => {
  let raw: string;
  try {
    raw = NodeFS.readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return parsed as Record<string, unknown>;
};

const text = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`sync.${field} must be a non-empty string`);
  }
  return value.trim();
};

const optionalText = (value: unknown, field: string): string | undefined =>
  value === undefined || value === null || value === "" ? undefined : text(value, field);

export const parseSyncConfig = (value: unknown, home?: string): MemorySyncConfig => {
  if (typeof value !== "object" || value === null) throw new Error("sync must be an object");
  const raw = value as Record<string, unknown>;
  switch (raw.transport) {
    case "folder":
      return { transport: "folder", dir: resolveSyncDir(text(raw.dir, "dir"), home) };
    case "http":
      return {
        transport: "http",
        url: text(raw.url, "url"),
        token: optionalText(raw.token, "token"),
      };
    case "s3":
      return {
        transport: "s3",
        endpoint: text(raw.endpoint, "endpoint"),
        bucket: text(raw.bucket, "bucket"),
        region: optionalText(raw.region, "region"),
        prefix: optionalText(raw.prefix, "prefix"),
        accessKeyId: text(raw.accessKeyId, "accessKeyId"),
        secretAccessKey: text(raw.secretAccessKey, "secretAccessKey"),
      };
    default:
      throw new Error(`Unknown sync transport ${JSON.stringify(raw.transport)}`);
  }
};

/** `MEMORY_SYNC_DIR` wins; else `config.json` `sync`. Null when sync is not configured. */
export const loadSyncConfig = (
  paths: MemoryPaths,
  env: NodeJS.ProcessEnv = process.env,
): MemorySyncConfig | null => {
  const home = env.HOME?.trim() || NodeOS.homedir();
  const dir = env.MEMORY_SYNC_DIR?.trim();
  if (dir) return { transport: "folder", dir: resolveSyncDir(dir, home) };
  const sync = readConfigFile(paths.config).sync;
  if (sync === undefined || sync === null) return null;
  return parseSyncConfig(sync, home);
};

/** Keeps the rest of `config.json`. 0600 because the S3 section holds a secret. */
export const saveSyncConfig = (paths: MemoryPaths, config: MemorySyncConfig | null): void => {
  const current = readConfigFile(paths.config);
  if (config === null) delete current.sync;
  else current.sync = config;
  NodeFS.mkdirSync(NodePath.dirname(paths.config), { recursive: true, mode: 0o700 });
  const temp = `${paths.config}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temp, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
  NodeFS.chmodSync(temp, 0o600);
  NodeFS.renameSync(temp, paths.config);
};
