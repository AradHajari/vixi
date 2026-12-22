import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "./adapters/nodeSqlite.ts";
import { MemoryStore } from "./store.ts";
import { distinctStatement, removeDir, tempDir } from "./testHelpers.ts";

const opsOf = (store: MemoryStore) =>
  store.db
    .prepare("SELECT hlc, device_id, seq FROM op ORDER BY hlc")
    .all()
    .map((row) => ({
      hlc: String(row.hlc),
      deviceId: String(row.device_id),
      seq: Number(row.seq),
    }));

/** HLCs are the op table's key, so uniqueness is enforced; seq must also follow HLC order. */
const expectOrderedLog = (store: MemoryStore, total: number) => {
  const ops = opsOf(store);
  expect(ops).toHaveLength(total);
  expect(new Set(ops.map((op) => op.hlc)).size).toBe(total);
  const byDevice = Map.groupBy(ops, (op) => op.deviceId);
  for (const deviceOps of byDevice.values()) {
    expect(deviceOps.map((op) => op.seq)).toEqual(deviceOps.map((_, index) => index + 1));
  }
};

describe("one database, several connections", () => {
  it("interleaves writes from two connections without clashing HLCs or seqs", () => {
    const dir = tempDir("connections");
    try {
      const path = NodePath.join(dir, "memory.db");
      const a = MemoryStore.open({ storage: openNodeSqlite(path) });
      const b = MemoryStore.open({ storage: openNodeSqlite(path) });
      expect(b.deviceId).toBe(a.deviceId);
      for (let index = 0; index < 10; index += 1) {
        a.remember(
          { statement: distinctStatement(index, "Alpha"), origin: "agent", about: [] },
          {},
        );
        b.remember(
          { statement: distinctStatement(index, "Bravo"), origin: "agent", about: [] },
          {},
        );
      }
      expectOrderedLog(a, 20);
      expect(a.list().total).toBe(20);
      expect(b.list().total).toBe(20);

      const version = a.dataVersion();
      a.remember({ statement: distinctStatement(99, "Alpha"), origin: "agent", about: [] }, {});
      expect(a.dataVersion()).toBe(version);
      b.remember({ statement: distinctStatement(99, "Bravo"), origin: "agent", about: [] }, {});
      expect(a.dataVersion()).not.toBe(version);
      expect(a.list({ query: "Bravo" }).total).toBe(11);
      a.close();
      b.close();
    } finally {
      removeDir(dir);
    }
  });

  it("stays consistent while another process writes concurrently", async () => {
    const dir = tempDir("processes");
    try {
      const path = NodePath.join(dir, "memory.db");
      const store = MemoryStore.open({ storage: openNodeSqlite(path) });
      const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
      const url = (file: string) => NodeURL.pathToFileURL(NodePath.join(here, file)).href;
      const writes = 40;
      const script = `
        import { MemoryStore } from ${JSON.stringify(url("store.ts"))};
        import { openNodeSqlite } from ${JSON.stringify(url("adapters/nodeSqlite.ts"))};
        import { distinctStatement } from ${JSON.stringify(url("testHelpers.ts"))};
        const store = MemoryStore.open({ storage: openNodeSqlite(process.argv[1]) });
        process.stdout.write("ready\\n");
        for (let i = 0; i < ${writes}; i += 1) {
          store.remember({ statement: distinctStatement(i, "Child"), origin: "agent", about: [] }, {});
        }
        store.close();
      `;
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["--no-warnings", "--input-type=module", "-e", script, path],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
      await new Promise((resolve) => child.stdout.once("data", resolve));
      // The child is now writing; these synchronous writes contend with it for the same file.
      for (let index = 0; index < writes; index += 1) {
        store.remember(
          { statement: distinctStatement(index, "Parent"), origin: "agent", about: [] },
          {},
        );
      }
      expect(await exited, stderr).toBe(0);
      expectOrderedLog(store, 2 * writes);
      expect(store.list({ limit: 1_000 }).total).toBe(2 * writes);
      store.close();
    } finally {
      removeDir(dir);
    }
  });
});
