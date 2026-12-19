export type SqlValue = string | number | bigint | null | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface SqlStatement {
  readonly run: (...params: ReadonlyArray<SqlValue>) => { readonly changes: number | bigint };
  readonly get: (...params: ReadonlyArray<SqlValue>) => SqlRow | undefined;
  readonly all: (...params: ReadonlyArray<SqlValue>) => ReadonlyArray<SqlRow>;
}

/**
 * The only storage surface the core uses. Synchronous on purpose: SQLite in-process is
 * microseconds per statement, and a sync API maps 1:1 onto node:sqlite, better-sqlite3 and
 * rusqlite, so another runtime can read and write the same file.
 */
export interface StorageAdapter {
  readonly exec: (sql: string) => void;
  readonly prepare: (sql: string) => SqlStatement;
  readonly close: () => void;
}

export const transaction = <T>(storage: StorageAdapter, run: () => T): T => {
  storage.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    storage.exec("COMMIT");
    return result;
  } catch (error) {
    storage.exec("ROLLBACK");
    throw error;
  }
};

export const str = (value: SqlValue | undefined): string | null =>
  value === null || value === undefined ? null : String(value);

export const num = (value: SqlValue | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);
