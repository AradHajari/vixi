// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
// T3 Code (and its Vixi build) keep chats in one SQLite file that the app may have open right now.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import type { OnMessage } from "./types.ts";

export const t3Databases = (home: string): ReadonlyArray<string> =>
  [".t3", ".vixi"]
    .map((dir) => NodePath.join(home, dir, "userdata", "statev2.sqlite"))
    .filter((path) => NodeFS.statSync(path, { throwIfNoEntry: false })?.isFile());

const openQueryOnly = (path: string | URL) => {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;");
    // Opening is lazy: this is where an unreadable file fails.
    db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};

/**
 * Opens the database so that nothing in its directory changes, or null when that takes a copy. A
 * plain read-only connection to a WAL database still creates and updates `-wal` and `-shm`.
 */
const openInPlace = (path: string): NodeSqlite.DatabaseSync | null => {
  const wal = NodeFS.existsSync(`${path}-wal`);
  if (wal && !NodeFS.existsSync(`${path}-shm`)) return null;
  const url = NodeURL.pathToFileURL(path);
  // Without a WAL the main file is all there is, and `immutable` keeps SQLite from starting one.
  url.search = wal ? "mode=ro&readonly_shm=1" : "immutable=1";
  try {
    return openQueryOnly(url);
  } catch {
    // Node before 22.15 takes no URL.
    return null;
  }
};

const withDatabase = <T>(path: string, use: (db: NodeSqlite.DatabaseSync) => T): T => {
  const db = openInPlace(path);
  if (db !== null) {
    try {
      return use(db);
    } finally {
      db.close();
    }
  }
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "growthring-history-"));
  try {
    const copy = NodePath.join(dir, "state.sqlite");
    NodeFS.copyFileSync(path, copy, NodeFS.constants.COPYFILE_FICLONE);
    if (NodeFS.existsSync(`${path}-wal`)) NodeFS.copyFileSync(`${path}-wal`, `${copy}-wal`);
    const copied = openQueryOnly(copy);
    try {
      return use(copied);
    } finally {
      copied.close();
    }
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
};

/** Fields that mark a user-role message as written by an agent, a schedule or the app itself. */
const NOT_TYPED = [
  "senderThreadId",
  "linkedSender",
  "notification",
  "delegatedCompletion",
  "workflowScript",
  "scheduledTaskId",
  "idleCompaction",
];

interface MessagePayload {
  readonly text?: unknown;
  readonly createdBy?: unknown;
  readonly [key: string]: unknown;
}

const parse = (json: unknown): MessagePayload | null => {
  try {
    const value: unknown = JSON.parse(String(json));
    return typeof value === "object" && value !== null ? (value as MessagePayload) : null;
  } catch {
    return null;
  }
};

/** Each thread's directory. Older files may lack these tables; their messages still count. */
const threadDirs = (db: NodeSqlite.DatabaseSync) => {
  const dirs = new Map<string, string>();
  const deleted = new Set<string>();
  try {
    const roots = new Map(
      db
        .prepare("SELECT project_id, workspace_root FROM projection_projects")
        .all()
        .map((row) => [String(row.project_id), String(row.workspace_root)]),
    );
    for (const row of db
      .prepare("SELECT thread_id, project_id, deleted_at FROM orchestration_v2_projection_threads")
      .all()) {
      const id = String(row.thread_id);
      if (row.deleted_at !== null) deleted.add(id);
      // The project root, not the thread's worktree: it shares the remote and outlives it.
      const root = roots.get(String(row.project_id));
      if (root !== undefined) dirs.set(id, root);
    }
  } catch {}
  return { dirs, deleted };
};

/** Messages the user typed after `since` (epoch ms), oldest first. */
export const readT3Database = (path: string, since: number, onMessage: OnMessage): void =>
  withDatabase(path, (db) => {
    const { dirs, deleted } = threadDirs(db);
    const rows = db
      .prepare(
        `SELECT thread_id, created_at, payload_json FROM orchestration_v2_projection_messages
         WHERE role = 'user' AND streaming = 0 AND created_at > ? ORDER BY created_at`,
      )
      .iterate(new Date(since).toISOString());
    for (const row of rows) {
      const threadId = String(row.thread_id);
      const payload = parse(row.payload_json);
      if (
        payload === null ||
        typeof payload.text !== "string" ||
        payload.createdBy === "agent" ||
        deleted.has(threadId) ||
        NOT_TYPED.some((key) => Boolean(payload[key]))
      ) {
        continue;
      }
      onMessage({
        source: "t3code",
        sessionId: threadId,
        text: payload.text,
        at: Date.parse(String(row.created_at)) || 0,
        cwd: dirs.get(threadId),
      });
    }
  });
