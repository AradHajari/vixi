/** Candidates and memories waiting for the user's decision. Local to this device, never synced. */
import { fnv1a } from "./ids.ts";
import { ERASED_TEXT, type MemoryKind } from "./ops.ts";
import { num, str, transaction, type SqlRow, type StorageAdapter } from "./storage.ts";
import type { MemoryView } from "./views.ts";

export const CHECKUP_MAX_CARDS = 12;

export type InboxState = "pending" | "snoozed" | "kept" | "forgotten";

/** A statement found in past chats. Nothing here is active memory until the user keeps it. */
export interface InboxItem {
  readonly id: string;
  /** Hash of the normalized statement; a hash seen before is never offered again. */
  readonly hash: string;
  readonly statement: string;
  readonly kind: MemoryKind;
  readonly scope: string;
  /** The scanner that found it, such as `claude-code` or `codex`. */
  readonly source: string;
  readonly quote: string | null;
  /** Distinct sessions that said it. */
  readonly sessions: number;
  readonly score: number;
  readonly state: InboxState;
  /** Epoch ms when it was found or decided; for a snoozed item, when it comes back. */
  readonly at: number;
}

export type InboxCandidate = Omit<InboxItem, "id" | "state">;

export interface InboxStore {
  /** Adds new candidates and returns how many were not known by hash. */
  add(candidates: ReadonlyArray<InboxCandidate>): number;
  get(id: string): InboxItem | undefined;
  /** Pending items plus snoozed ones that are due, best score first. */
  pending(limit: number): ReadonlyArray<InboxItem>;
  setState(id: string, state: InboxState, at: number): void;
  /** Puts a candidate back exactly as it was, for undo. */
  restore(item: InboxItem): void;
  /** Blanks candidates that say `statement`; their hashes stay, so they are not offered again. */
  scrub(statement: string): void;
}

/** The same for statements that differ only in case, spacing or closing punctuation. */
export const statementHash = (statement: string): string =>
  fnv1a(
    statement
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!\s]+$/, ""),
  );

const toItem = (row: SqlRow): InboxItem => ({
  id: String(row.id),
  hash: String(row.hash),
  statement: str(row.statement) ?? "",
  kind: (str(row.kind) ?? "fact") as MemoryKind,
  scope: str(row.scope) ?? "personal",
  source: str(row.source) ?? "",
  quote: str(row.quote),
  sessions: num(row.sessions) ?? 1,
  score: num(row.score) ?? 0,
  state: (str(row.state) ?? "pending") as InboxState,
  at: num(row.at) ?? 0,
});

const COLUMNS = "id, hash, statement, kind, scope, source, quote, sessions, score, state, at";

export const openInbox = (
  db: StorageAdapter,
  options: { readonly newId: () => string; readonly now: () => number },
): InboxStore => ({
  add: (candidates) =>
    transaction(db, () => {
      let added = 0;
      for (const item of candidates) {
        const { changes } = db
          .prepare(
            `INSERT OR IGNORE INTO inbox (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          )
          .run(
            options.newId(),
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
        added += Number(changes);
      }
      return added;
    }),
  get: (id) => {
    const row = db.prepare(`SELECT ${COLUMNS} FROM inbox WHERE id = ?`).get(id);
    return row === undefined ? undefined : toItem(row);
  },
  pending: (limit) =>
    db
      .prepare(
        `SELECT ${COLUMNS} FROM inbox WHERE state = 'pending' OR (state = 'snoozed' AND at <= ?)
         ORDER BY score DESC, id LIMIT ?`,
      )
      .all(options.now(), Math.max(0, Math.floor(limit)))
      .map(toItem),
  setState: (id, state, at) => {
    db.prepare("UPDATE inbox SET state = ?, at = ? WHERE id = ?").run(state, at, id);
  },
  restore: (item) => {
    db.prepare("UPDATE inbox SET statement = ?, quote = ?, state = ?, at = ? WHERE id = ?").run(
      item.statement,
      item.quote,
      item.state,
      item.at,
      item.id,
    );
  },
  scrub: (statement) => {
    db.prepare(
      "UPDATE inbox SET statement = ?, quote = NULL, state = 'forgotten' WHERE hash = ? OR statement = ?",
    ).run(ERASED_TEXT, statementHash(statement), statement);
  },
});

export type CheckupReason =
  | "disputed"
  /** Dismissed repeatedly without ever being confirmed. */
  | "dismissed"
  /** Still recalled, but its evidence is old. */
  | "stale"
  /** A confirmed rule or preference that would otherwise be archived. */
  | "fading"
  /** Its review date passed: a pin, or something an agent saved with `explicit`. */
  | "pin_due"
  /** Over the global pin limit. */
  | "pin_overflow";

/** `id` is the memory's or the inbox item's own id. */
export type CheckupCard =
  | {
      readonly type: "memory";
      readonly id: string;
      readonly reason: CheckupReason;
      readonly memory: MemoryView;
    }
  | { readonly type: "candidate"; readonly id: string; readonly item: InboxItem };

export type CheckupAction =
  | { readonly type: "keep"; readonly id: string }
  | { readonly type: "edit"; readonly id: string; readonly statement: string }
  /** Archives a memory or drops a candidate; undoable, unlike erase. */
  | { readonly type: "forget"; readonly id: string }
  | { readonly type: "snooze"; readonly id: string }
  | { readonly type: "undo"; readonly undoToken: string };

export interface CheckupResult {
  /** The queue after the action. */
  readonly cards: ReadonlyArray<CheckupCard>;
  /** The memory the action kept, edited or archived; null when it touched none. */
  readonly memory: MemoryView | null;
  /** Pass to `undo`; null when there is nothing to take back. */
  readonly undoToken: string | null;
}

export interface BootstrapOptions {
  /** Without it the scan is a preview and writes nothing. */
  readonly apply?: boolean | undefined;
  /** Scanner names; every available source when omitted. */
  readonly sources?: ReadonlyArray<string> | undefined;
}

export interface BootstrapResult {
  readonly applied: boolean;
  readonly sources: ReadonlyArray<{
    readonly source: string;
    readonly sessions: number;
    readonly candidates: number;
  }>;
  readonly candidates: ReadonlyArray<InboxCandidate>;
  /** Items new to the inbox; 0 for a preview. */
  readonly added: number;
}
