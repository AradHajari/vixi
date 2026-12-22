import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { openNodeSqlite } from "./adapters/nodeSqlite.ts";
import { fnv1a } from "./ids.ts";
import { MemoryStore, type RememberResult } from "./store.ts";
import type { MemoryView } from "./views.ts";

export const T0 = Date.UTC(2026, 0, 1);

export const memoryStore = (deviceId: string, clock: { now: number }, path = ":memory:") =>
  MemoryStore.open({ storage: openNodeSqlite(path), deviceId, clock: () => clock.now });

export const tempDir = (prefix: string) =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `vixi-memory-${prefix}-`));

export const removeDir = (dir: string) => NodeFS.rmSync(dir, { recursive: true, force: true });

/** The memory a `remember` wrote; fails the test when admission turned it away. */
export const saved = (result: RememberResult): MemoryView => {
  if (result.memory === null) throw new Error(`rejected: ${result.reason}`);
  return result.memory;
};

/** Hex digits as the letters g to v, so admission does not take the words for commit ids. */
const word = (seed: string) =>
  fnv1a(seed).replace(/./g, (digit) => String.fromCharCode(103 + Number.parseInt(digit, 16)));

/** A statement no other index shares trigrams with, so the novelty gate never merges them. */
export const distinctStatement = (index: number, prefix = "Token") =>
  `${prefix} ${word(`a${index}`)} ${word(`b${index}`)}`;

/** Every materialized table, canonically ordered: equal dumps mean equal state. */
export const dumpTables = (store: MemoryStore) => {
  const tables = {
    entity: "SELECT * FROM entity ORDER BY id",
    memory: "SELECT * FROM memory ORDER BY id",
    memory_entity: "SELECT * FROM memory_entity ORDER BY memory_id, entity_id, role",
    link: "SELECT * FROM link ORDER BY id",
    episode: "SELECT * FROM episode ORDER BY id",
    evidence: "SELECT * FROM evidence ORDER BY item_id, episode_id, role",
    scope_state: "SELECT * FROM scope_state ORDER BY scope",
    slot_registry: "SELECT * FROM slot_registry ORDER BY key",
    fts: "SELECT item_id, name, text FROM fts ORDER BY item_id",
  };
  return Object.fromEntries(
    Object.entries(tables).map(([name, sql]) => [name, store.db.prepare(sql).all()]),
  );
};
