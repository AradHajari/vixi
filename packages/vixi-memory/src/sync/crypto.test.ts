import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { memoryPathsFor } from "../core/paths.ts";
import { loadSyncConfig, saveSyncConfig } from "./config.ts";
import { ensureKey, exportKey, joinKey, open, readKey, seal } from "./crypto.ts";

const tempPaths = () =>
  memoryPathsFor(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-sync-")));

const mode = (path: string) => NodeFS.statSync(path).mode & 0o777;

describe("sealed objects", () => {
  const key = new Uint8Array(32).fill(7);
  const plain = new TextEncoder().encode('{"hlc":"1"}\n{"hlc":"2"}');
  const objectKey = "ops/deviceaa/000000000001-000000000002.jsonl.zst.enc";

  it("round-trips and starts with the VXM1 magic", () => {
    const sealed = seal(key, objectKey, plain);
    expect(new TextDecoder().decode(sealed.subarray(0, 4))).toBe("VXM1");
    expect(open(key, objectKey, sealed)).toEqual(plain);
    // Random nonce: sealing twice never yields the same bytes.
    expect(seal(key, objectKey, plain)).not.toEqual(sealed);
  });

  it("rejects a flipped byte, a wrong key and a renamed object", () => {
    const sealed = seal(key, objectKey, plain);
    const flipped = sealed.slice();
    flipped[flipped.length - 5]! ^= 1;
    expect(() => open(key, objectKey, flipped)).toThrow();
    expect(() => open(new Uint8Array(32).fill(8), objectKey, sealed)).toThrow();
    expect(() =>
      open(key, "ops/deviceaa/000000000003-000000000004.jsonl.zst.enc", sealed),
    ).toThrow();
    expect(() => open(key, objectKey, sealed.subarray(0, 20))).toThrow();
  });
});

describe("vault key", () => {
  it("creates a 0600 key once and tightens a wider mode on read", () => {
    const paths = tempPaths();
    const key = ensureKey(paths);
    expect(key).toHaveLength(32);
    expect(mode(paths.vaultKey)).toBe(0o600);
    expect(ensureKey(paths)).toEqual(key);
    NodeFS.chmodSync(paths.vaultKey, 0o644);
    expect(readKey(paths)).toEqual(key);
    expect(mode(paths.vaultKey)).toBe(0o600);
  });

  it("exports, joins, and refuses to replace a different key unless forced", () => {
    const a = tempPaths();
    const b = tempPaths();
    const exported = exportKey(a);
    expect(exported).toMatch(/^vxm1-[A-Za-z0-9_-]{43}-[0-9a-f]{8}$/);
    joinKey(b, ` ${exported}\n`);
    expect(readKey(b)).toEqual(readKey(a));
    expect(mode(b.vaultKey)).toBe(0o600);

    const c = tempPaths();
    ensureKey(c);
    expect(() => joinKey(c, exported)).toThrow(/different sync key/);
    joinKey(c, exported, { force: true });
    expect(readKey(c)).toEqual(readKey(a));
    expect(mode(c.vaultKey)).toBe(0o600);

    const broken = `${exported.slice(0, 10)}${exported[10] === "A" ? "B" : "A"}${exported.slice(11)}`;
    expect(() => joinKey(tempPaths(), broken)).toThrow(/checksum/);
    expect(() => joinKey(tempPaths(), "not a key")).toThrow(/vxm1/);
  });
});

describe("sync config", () => {
  it("prefers MEMORY_SYNC_DIR, resolves icloud, and saves 0600 keeping other keys", () => {
    const paths = tempPaths();
    expect(loadSyncConfig(paths, {})).toBeNull();
    expect(loadSyncConfig(paths, { MEMORY_SYNC_DIR: "/tmp/x", HOME: "/home/me" })).toEqual({
      transport: "folder",
      dir: "/tmp/x",
    });
    NodeFS.writeFileSync(paths.config, JSON.stringify({ theme: "dark" }));
    saveSyncConfig(paths, { transport: "folder", dir: "icloud" });
    expect(mode(paths.config)).toBe(0o600);
    expect(JSON.parse(NodeFS.readFileSync(paths.config, "utf8")).theme).toBe("dark");
    expect(loadSyncConfig(paths, { HOME: "/home/me" })).toEqual({
      transport: "folder",
      dir: "/home/me/Library/Mobile Documents/com~apple~CloudDocs/PersonalMemorySync",
    });
    saveSyncConfig(paths, null);
    expect(loadSyncConfig(paths, {})).toBeNull();
    NodeFS.writeFileSync(paths.config, JSON.stringify({ sync: { transport: "ftp" } }));
    expect(() => loadSyncConfig(paths, {})).toThrow(/Unknown sync transport/);
  });
});
