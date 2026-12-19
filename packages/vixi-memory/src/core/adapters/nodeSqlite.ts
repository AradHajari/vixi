import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { SqlRow, SqlValue, StorageAdapter } from "../storage.ts";

/** node:sqlite (built into Node 22.13+ and Electron), WAL mode. `:memory:` for tests. */
export const openNodeSqlite = (path: string): StorageAdapter => {
  if (path !== ":memory:") NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        run: (...params) => statement.run(...(params as Array<SqlValue>)),
        get: (...params) => statement.get(...(params as Array<SqlValue>)) as SqlRow | undefined,
        all: (...params) => statement.all(...(params as Array<SqlValue>)) as ReadonlyArray<SqlRow>,
      };
    },
    close: () => db.close(),
  };
};
