import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { resolveSyncDir } from "./config.ts";
import { assertObjectKey } from "./keys.ts";
import { createS3Transport } from "./s3.ts";
import type { MemorySyncConfig, SyncObjectInfo, SyncTransport } from "./types.ts";

/** Skips in-flight writes and iCloud placeholders (`.name.icloud`) that are not downloaded yet. */
const ignoredName = (name: string) =>
  name.startsWith(".") || name.endsWith(".tmp") || name.endsWith(".icloud");

/** Any folder another tool syncs: iCloud Drive, Syncthing, Dropbox, a network share. */
export const createFolderTransport = (dir: string): SyncTransport => {
  const walk = (absolute: string, relative: string, out: Array<SyncObjectInfo>) => {
    let entries: Array<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(absolute, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (ignoredName(entry.name)) continue;
      const key = relative ? `${relative}/${entry.name}` : entry.name;
      const path = NodePath.join(absolute, entry.name);
      if (entry.isDirectory()) walk(path, key, out);
      else if (entry.isFile()) {
        const stat = NodeFS.statSync(path);
        out.push({ key, size: stat.size, modifiedAt: stat.mtimeMs });
      }
    }
  };
  return {
    kind: "folder",
    label: dir,
    list: async (prefix) => {
      const base = prefix.slice(0, prefix.lastIndexOf("/") + 1).replace(/\/$/, "");
      if (base) assertObjectKey(base);
      const out: Array<SyncObjectInfo> = [];
      walk(base ? NodePath.join(dir, base) : dir, base, out);
      return out.filter((item) => item.key.startsWith(prefix));
    },
    get: async (key) => {
      assertObjectKey(key);
      try {
        return new Uint8Array(NodeFS.readFileSync(NodePath.join(dir, key)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    put: async (key, body) => {
      assertObjectKey(key);
      const path = NodePath.join(dir, key);
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      const temp = NodePath.join(
        NodePath.dirname(path),
        `.${NodePath.basename(path)}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`,
      );
      NodeFS.writeFileSync(temp, body);
      NodeFS.renameSync(temp, path);
    },
  };
};

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/**
 * A minimal blob API: `GET {url}/list?prefix=` → `[{key,size,modifiedAt}]`,
 * `GET|PUT {url}/o/<key>`, optional bearer token.
 */
export const createHttpTransport = (url: string, token?: string): SyncTransport => {
  const base = url.replace(/\/+$/, "");
  const parsed = new URL(base);
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const fail = async (response: Response, what: string) => {
    throw new Error(`${what} failed: HTTP ${response.status}`);
  };
  return {
    kind: "http",
    label: `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`,
    list: async (prefix) => {
      const response = await fetch(`${base}/list?prefix=${encodeURIComponent(prefix)}`, {
        headers,
      });
      if (!response.ok) return fail(response, "list");
      const body: unknown = await response.json();
      if (!Array.isArray(body)) throw new Error("list did not return an array");
      return body.flatMap((item: unknown): Array<SyncObjectInfo> => {
        if (typeof item !== "object" || item === null) return [];
        const entry = item as Record<string, unknown>;
        if (typeof entry.key !== "string" || !entry.key.startsWith(prefix)) return [];
        return [
          {
            key: entry.key,
            size: typeof entry.size === "number" ? entry.size : 0,
            modifiedAt: typeof entry.modifiedAt === "number" ? entry.modifiedAt : null,
          },
        ];
      });
    },
    get: async (key) => {
      assertObjectKey(key);
      const response = await fetch(`${base}/o/${encodeKey(key)}`, { headers });
      if (response.status === 404) return null;
      if (!response.ok) return fail(response, `get ${key}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    put: async (key, body) => {
      assertObjectKey(key);
      const response = await fetch(`${base}/o/${encodeKey(key)}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/octet-stream" },
        body: new Uint8Array(body),
      });
      if (!response.ok) return fail(response, `put ${key}`);
    },
  };
};

/** `peer` transports come from the host app's device links (`createPeerTransport`), not config. */
export const createTransport = (config: MemorySyncConfig): SyncTransport => {
  switch (config.transport) {
    case "folder":
      return createFolderTransport(resolveSyncDir(config.dir));
    case "http":
      return createHttpTransport(config.url, config.token);
    case "s3":
      return createS3Transport(config);
  }
};
