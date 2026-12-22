// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
// Staging into the local `inbox` table. Nothing here becomes memory until the user keeps it.
import * as NodeCrypto from "node:crypto";

import { ulid } from "../core/ids.ts";
import * as CoreInbox from "../core/inbox.ts";
import type { InboxCandidate, InboxItem, InboxState } from "../core/inbox.ts";
import type { MemoryKind } from "../core/ops.ts";
import { num, str, transaction, type SqlRow, type StorageAdapter } from "../core/storage.ts";
import type { MemoryStore } from "../core/store.ts";

const { statementHash: coreHash } = CoreInbox as typeof CoreInbox & {
  readonly statementHash?: (statement: string) => string;
};

/**
 * Same statement modulo case, spacing and punctuation gives the same hash. The core's own hash wins
 * where it has one: erasing a memory blanks the candidates that share its hash.
 */
export const statementHash =
  coreHash ??
  ((statement: string): string =>
    NodeCrypto.createHash("sha256")
      .update(
        statement
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim(),
      )
      .digest("hex")
      .slice(0, 32));

/** Every hash ever offered, whatever the user decided about it. Empty for a file without the table. */
export const knownHashes = (db: StorageAdapter): ReadonlySet<string> => {
  try {
    return new Set(
      db
        .prepare("SELECT hash FROM inbox")
        .all()
        .map((row) => String(row.hash)),
    );
  } catch {
    return new Set();
  }
};

const count = (db: StorageAdapter) =>
  num(db.prepare("SELECT COUNT(*) AS n FROM inbox").get()?.n) ?? 0;

/** Adds candidates not offered before and returns how many were new. */
export const stageCandidates = (
  store: MemoryStore,
  candidates: ReadonlyArray<InboxCandidate>,
): number => {
  if (candidates.length === 0) return 0;
  const { inboxAdd }: { inboxAdd?: (candidates: ReadonlyArray<InboxCandidate>) => unknown } =
    store as MemoryStore & { inboxAdd?: (candidates: ReadonlyArray<InboxCandidate>) => unknown };
  const before = count(store.db);
  if (inboxAdd !== undefined) {
    inboxAdd.call(store, candidates);
  } else {
    transaction(store.db, () => {
      const insert = store.db.prepare(
        `INSERT OR IGNORE INTO inbox (id, hash, statement, kind, scope, source, quote, sessions, score, state, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      );
      for (const item of candidates) {
        insert.run(
          ulid(store.now()),
          item.hash,
          item.statement,
          item.kind,
          item.scope,
          item.source,
          item.quote,
          item.sessions,
          item.score,
          item.at,
        );
      }
    });
  }
  return count(store.db) - before;
};

const toItem = (row: SqlRow): InboxItem => ({
  id: String(row.id),
  hash: String(row.hash),
  statement: String(row.statement),
  kind: String(row.kind) as MemoryKind,
  scope: String(row.scope),
  source: String(row.source),
  quote: str(row.quote),
  sessions: num(row.sessions) ?? 1,
  score: num(row.score) ?? 0,
  state: String(row.state) as InboxState,
  at: num(row.at) ?? 0,
});

/** Pending items plus snoozed ones that are due, best first. */
export const pendingItems = (
  db: StorageAdapter,
  now: number,
  limit: number,
): ReadonlyArray<InboxItem> =>
  db
    .prepare(
      `SELECT * FROM inbox WHERE state = 'pending' OR (state = 'snoozed' AND at <= ?)
       ORDER BY score DESC, id LIMIT ?`,
    )
    .all(now, limit)
    .map(toItem);

export const inboxItem = (db: StorageAdapter, id: string): InboxItem | undefined => {
  const row = db.prepare("SELECT * FROM inbox WHERE id = ?").get(id);
  return row === undefined ? undefined : toItem(row);
};

export const setInboxState = (db: StorageAdapter, id: string, state: InboxState, at: number) => {
  db.prepare("UPDATE inbox SET state = ?, at = ? WHERE id = ?").run(state, at, id);
};
