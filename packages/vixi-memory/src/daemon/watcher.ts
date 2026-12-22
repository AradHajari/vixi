// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
// Follows agent transcripts as they grow and stages what it finds in the inbox. It only ever reads
// the transcripts, and only their new bytes.
import * as NodeFSP from "node:fs/promises";

import { num, transaction, type StorageAdapter } from "../core/storage.ts";
import type { MemoryStore } from "../core/store.ts";
import { stageCandidates } from "../history/inbox.ts";
import { createDigest } from "../history/pipeline.ts";
import { readT3Database, t3Databases } from "../history/t3code.ts";
import { listTranscripts, readTranscript } from "../history/transcripts.ts";

/** A file still being written is left alone until it has been quiet this long. */
export const QUIET_MS = 2 * 60_000;
/** The T3 Code database changes constantly and has no byte offset to resume from. */
const DATABASE_INTERVAL_MS = 10 * 60_000;
/** A message can reach the database a moment after its timestamp; re-reading adds nothing twice. */
const DATABASE_OVERLAP_MS = 60_000;
const BASELINE_KEY = "daemon_baseline_at";

interface Cursor {
  readonly inode: number;
  readonly offset: number;
  readonly mtime: number;
}

const readCursor = (db: StorageAdapter, path: string): Cursor | undefined => {
  const row = db.prepare("SELECT inode, offset, mtime FROM watch_cursor WHERE path = ?").get(path);
  return row === undefined
    ? undefined
    : { inode: num(row.inode) ?? 0, offset: num(row.offset) ?? 0, mtime: num(row.mtime) ?? 0 };
};

const writeCursor = (db: StorageAdapter, path: string, cursor: Cursor) => {
  db.prepare(
    "INSERT OR REPLACE INTO watch_cursor (path, inode, offset, mtime) VALUES (?, ?, ?, ?)",
  ).run(path, cursor.inode, cursor.offset, cursor.mtime);
};

export interface WatchResult {
  readonly files: number;
  readonly added: number;
}

export interface WatcherOptions {
  readonly store: MemoryStore;
  readonly home: string;
  readonly quietMs?: number | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

/** One pass over every transcript. Safe to repeat: candidates are deduplicated by hash. */
export const watchOnce = async (options: WatcherOptions): Promise<WatchResult> => {
  const { store, home } = options;
  const { db } = store;
  const now = store.now();
  const quietMs = options.quietMs ?? QUIET_MS;
  // Chats from before the daemon are `bootstrap`'s job, so the first pass only notes where files end.
  const baseline =
    db.prepare("SELECT 1 FROM kv_meta WHERE key = ?").get(BASELINE_KEY) === undefined;
  const digest = createDigest();
  const cursors = new Map<string, Cursor>();
  let files = 0;
  const attempt = async (path: string, read: () => Promise<void>) => {
    try {
      await read();
    } catch (error) {
      options.onError?.(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  for (const transcript of await listTranscripts(home, ["claude-code", "codex"])) {
    const { path } = transcript;
    await attempt(path, async () => {
      const stat = await NodeFSP.stat(path);
      const mtime = Math.trunc(stat.mtimeMs);
      const known = readCursor(db, path);
      if (baseline) {
        cursors.set(path, { inode: stat.ino, offset: stat.size, mtime });
        return;
      }
      const resumes = known?.inode === stat.ino && known.offset <= stat.size;
      if (resumes && (known.mtime === mtime || known.offset === stat.size)) return;
      if (now - mtime < quietMs) return;
      const offset = await readTranscript(
        transcript,
        { start: resumes ? known.offset : 0, end: stat.size },
        digest.add,
      );
      files += 1;
      cursors.set(path, { inode: stat.ino, offset, mtime });
    });
  }

  for (const path of t3Databases(home)) {
    await attempt(path, async () => {
      const stat = await NodeFSP.stat(path);
      const wal = await NodeFSP.stat(`${path}-wal`).catch(() => undefined);
      const mtime = Math.trunc(Math.max(stat.mtimeMs, wal?.mtimeMs ?? 0));
      const known = readCursor(db, path);
      // `offset` holds the time read up to, `mtime` when that was. Both are this machine's clock.
      if (baseline || known === undefined) {
        cursors.set(path, { inode: stat.ino, offset: now, mtime: now });
        return;
      }
      if (mtime < known.mtime || now - known.mtime < DATABASE_INTERVAL_MS) return;
      readT3Database(path, known.offset - DATABASE_OVERLAP_MS, digest.add);
      files += 1;
      cursors.set(path, { inode: stat.ino, offset: now, mtime: now });
    });
  }

  const added = stageCandidates(store, digest.candidates({ db, now }));
  // After staging: a crash in between re-reads the same bytes, which adds nothing twice.
  if (cursors.size > 0 || baseline) {
    transaction(db, () => {
      for (const [path, cursor] of cursors) writeCursor(db, path, cursor);
      if (baseline) {
        db.prepare("INSERT OR REPLACE INTO kv_meta (key, value) VALUES (?, ?)").run(
          BASELINE_KEY,
          String(now),
        );
      }
    });
  }
  return { files, added };
};
