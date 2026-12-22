import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { SqlRow, SqlValue, StorageAdapter } from "../storage.ts";

/** Folding an op log runs the same few statements thousands of times; preparing dominates it. */
const STATEMENT_CACHE_LIMIT = 256;

/** node:sqlite (built into Node 22.13+ and Electron), WAL mode. `:memory:` for tests. */
export const openNodeSqlite = (path: string): StorageAdapter => {
  if (path !== ":memory:") NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(path);
  // Set busy_timeout before switching journal_mode so concurrent startups wait instead of failing.
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;");
  const statements = new Map<string, NodeSqlite.StatementSync>();
  const prepared = (sql: string) => {
    const known = statements.get(sql);
    if (known !== undefined) return known;
    if (statements.size >= STATEMENT_CACHE_LIMIT) statements.clear();
    const statement = db.prepare(sql);
    statements.set(sql, statement);
    return statement;
  };
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = prepared(sql);
      return {
        run: (...params) => statement.run(...(params as Array<SqlValue>)),
        get: (...params) => statement.get(...(params as Array<SqlValue>)) as SqlRow | undefined,
        all: (...params) => statement.all(...(params as Array<SqlValue>)) as ReadonlyArray<SqlRow>,
      };
    },
    close: () => db.close(),
  };
};
