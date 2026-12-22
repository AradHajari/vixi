/**
 * The on-disk contract. Plain SQLite (WAL + FTS5) so a non-TS runtime can read and write the
 * same file: every materialized table is a deterministic fold of `op`, ordered by `hlc`.
 * Active slots are deliberately not UNIQUE; offline devices may both assert one, and the fold
 * closes the older.
 */
import type { StorageAdapter } from "./storage.ts";

export const SCHEMA_VERSION = 3;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS domain (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  angle REAL NOT NULL,
  color_token TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS entity (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  etype TEXT NOT NULL,
  domain_id TEXT REFERENCES domain(id),
  parent_id TEXT REFERENCES entity(id),
  scope TEXT NOT NULL,
  sensitivity INTEGER NOT NULL DEFAULT 0,
  importance REAL NOT NULL DEFAULT 0.5,
  stab REAL,
  last_at INTEGER,
  n INTEGER NOT NULL DEFAULT 1,
  pinned INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'active',
  redirect_to TEXT,
  pos_x REAL,
  pos_y REAL,
  created_hlc TEXT,
  updated_hlc TEXT
);
CREATE INDEX IF NOT EXISTS entity_norm ON entity(norm_name, etype);
CREATE TABLE IF NOT EXISTS memory (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) <= 300),
  subject_id TEXT REFERENCES entity(id),
  predicate TEXT,
  object_id TEXT REFERENCES entity(id),
  slot TEXT,
  ctx_key TEXT NOT NULL DEFAULT 'default',
  scope TEXT NOT NULL,
  valid_from INTEGER,
  valid_to INTEGER,
  recorded_hlc TEXT,
  retracted_hlc TEXT,
  superseded_by TEXT REFERENCES memory(id),
  origin TEXT NOT NULL,
  sensitivity INTEGER NOT NULL DEFAULT 0,
  importance REAL NOT NULL DEFAULT 0.5,
  stab REAL,
  last_at INTEGER,
  n INTEGER NOT NULL DEFAULT 1,
  pinned INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'active',
  emb_model TEXT,
  confirmed_at INTEGER,
  evidence_at INTEGER,
  expires_at INTEGER,
  review_at INTEGER,
  disputed INTEGER NOT NULL DEFAULT 0,
  dismissals INTEGER NOT NULL DEFAULT 0,
  used_day INTEGER,
  gen INTEGER NOT NULL DEFAULT 0,
  compressed_into TEXT
);
CREATE INDEX IF NOT EXISTS memory_slot ON memory(slot, subject_id, scope, ctx_key, state);
CREATE INDEX IF NOT EXISTS memory_state ON memory(state, scope);
CREATE TABLE IF NOT EXISTS memory_entity (
  memory_id TEXT NOT NULL REFERENCES memory(id),
  entity_id TEXT NOT NULL REFERENCES entity(id),
  role TEXT NOT NULL,
  PRIMARY KEY (memory_id, entity_id, role)
);
CREATE INDEX IF NOT EXISTS memory_entity_entity ON memory_entity(entity_id);
CREATE TABLE IF NOT EXISTS link (
  id TEXT PRIMARY KEY,
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  type TEXT NOT NULL,
  origin TEXT NOT NULL,
  stab REAL,
  last_at INTEGER,
  w_cache REAL,
  predicate TEXT
);
CREATE INDEX IF NOT EXISTS link_src ON link(src);
CREATE INDEX IF NOT EXISTS link_dst ON link(dst);
CREATE TABLE IF NOT EXISTS slot_registry (
  key TEXT PRIMARY KEY,
  cardinality TEXT NOT NULL DEFAULT 'many',
  spread REAL NOT NULL DEFAULT 0.8,
  examples TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS episode (
  id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL,
  thread_id TEXT,
  turn_id TEXT,
  provider TEXT,
  device_id TEXT,
  at INTEGER NOT NULL,
  quote TEXT CHECK (quote IS NULL OR length(quote) <= 200)
);
CREATE TABLE IF NOT EXISTS evidence (
  item_id TEXT NOT NULL,
  episode_id TEXT NOT NULL REFERENCES episode(id),
  role TEXT NOT NULL,
  PRIMARY KEY (item_id, episode_id, role)
);
CREATE TABLE IF NOT EXISTS emb (
  item_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  scale REAL NOT NULL,
  vec BLOB NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(item_id UNINDEXED, name, text, tokenize='porter unicode61');
CREATE VIRTUAL TABLE IF NOT EXISTS fts_trigram USING fts5(item_id UNINDEXED, name, text, tokenize='trigram');
CREATE TABLE IF NOT EXISTS op (
  hlc TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS op_device_seq ON op(device_id, seq);
CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scope_state (
  scope TEXT PRIMARY KEY,
  last_at INTEGER,
  hibernated_at INTEGER,
  capsule TEXT
);
-- Local to this device, never synced and never folded from ops.
CREATE TABLE IF NOT EXISTS layout (
  entity_id TEXT PRIMARY KEY,
  x REAL,
  y REAL
);
CREATE TABLE IF NOT EXISTS fts_map (
  item_id TEXT PRIMARY KEY,
  rowid_ INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,
  hash TEXT UNIQUE,
  statement TEXT,
  kind TEXT,
  scope TEXT,
  source TEXT,
  quote TEXT,
  sessions INTEGER,
  score REAL,
  state TEXT,
  at INTEGER
);
CREATE TABLE IF NOT EXISTS watch_cursor (
  path TEXT PRIMARY KEY,
  inode INTEGER,
  offset INTEGER,
  mtime INTEGER
);
`;

/** v2 only. The table stays so v2 can open the same file, but nothing seeds it any more. */
export const DOMAINS = [
  { id: "identity", name: "Identity", angle: 0, colorToken: "prism.0" },
  { id: "work", name: "Work", angle: 60, colorToken: "prism.1" },
  { id: "people", name: "People", angle: 120, colorToken: "prism.2" },
  { id: "tools", name: "Tools", angle: 180, colorToken: "prism.3" },
  { id: "life", name: "Life", angle: 240, colorToken: "accent" },
  { id: "knowledge", name: "Knowledge", angle: 300, colorToken: "accentInk" },
] as const;

export type DomainId = (typeof DOMAINS)[number]["id"];

/** Slots where a newer statement replaces the older one, with words that identify them. */
export const SEED_SLOTS: ReadonlyArray<{
  readonly key: string;
  readonly examples: ReadonlyArray<string>;
}> = [
  {
    key: "preference.package_manager",
    examples: ["pnpm", "npm", "yarn", "bun", "package manager"],
  },
  { key: "preference.theme", examples: ["dark mode", "light mode", "dark theme", "light theme"] },
  { key: "preference.editor", examples: ["vscode", "vs code", "neovim", "vim", "zed", "cursor"] },
  { key: "preference.indentation", examples: ["tabs", "spaces", "indent"] },
  { key: "preference.language", examples: ["reply in", "respond in", "language"] },
  { key: "preference.test_runner", examples: ["vitest", "jest", "mocha", "pytest", "test runner"] },
  { key: "identity.timezone", examples: ["timezone", "time zone", "utc", "pst", "est", "cet"] },
  { key: "identity.name", examples: ["my name is", "call me"] },
  { key: "identity.role", examples: ["i am a", "i work as", "my role"] },
  { key: "relation.HOSTED_ON", examples: ["hosted on", "deployed to", "runs on"] },
];

/** Single synthetic entity for "the user"; the same id on every device. */
export const SELF_ENTITY_ID = "self";

const MEMORY_V3_COLUMNS: ReadonlyArray<readonly [name: string, type: string]> = [
  ["confirmed_at", "INTEGER"],
  ["evidence_at", "INTEGER"],
  ["expires_at", "INTEGER"],
  ["review_at", "INTEGER"],
  ["disputed", "INTEGER NOT NULL DEFAULT 0"],
  ["dismissals", "INTEGER NOT NULL DEFAULT 0"],
  ["used_day", "INTEGER"],
  ["gen", "INTEGER NOT NULL DEFAULT 0"],
  ["compressed_into", "TEXT"],
];

/** Additive upgrades for files created by an older version. Run inside the write transaction. */
export const migrateSchema = (db: StorageAdapter) => {
  const linkColumns = db.prepare("PRAGMA table_info(link)").all();
  if (!linkColumns.some((column) => column.name === "predicate")) {
    db.exec("ALTER TABLE link ADD COLUMN predicate TEXT");
  }
  const memoryColumns = new Set(
    db
      .prepare("PRAGMA table_info(memory)")
      .all()
      .map((column) => column.name),
  );
  for (const [name, type] of MEMORY_V3_COLUMNS) {
    if (!memoryColumns.has(name)) db.exec(`ALTER TABLE memory ADD COLUMN ${name} ${type}`);
  }
};
