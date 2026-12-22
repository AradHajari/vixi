/** The Checkup queue: the few memories and candidates only the user can settle. */
import { dormantMemories } from "./consolidate.ts";
import {
  CHECKUP_MAX_CARDS,
  type CheckupAction,
  type CheckupCard,
  type CheckupReason,
  type CheckupResult,
  type InboxItem,
} from "./inbox.ts";
import { DAY_MS } from "./plasticity.ts";
import { num } from "./storage.ts";
import { MemoryInputError, type AcceptedMemory, type MemoryStore } from "./store.ts";
import {
  MAX_PINS,
  WEIGHT_COLUMNS,
  loadMemory,
  memoryWeight,
  rankedPins,
  type MemoryView,
} from "./views.ts";

export const SNOOZE_DAYS = 30;
const STALE_TRUTH = 0.5;
const STALE_RECALL_DAYS = 30;
const DISMISSALS_BEFORE_CHECKUP = 3;

/** Most urgent first; a memory appears once, under its first reason. */
const dueMemories = (store: MemoryStore): ReadonlyArray<readonly [string, CheckupReason]> => {
  const { db } = store;
  const now = store.now();
  const rows = db
    .prepare(
      `SELECT id, disputed, dismissals, used_day, review_at, ${WEIGHT_COLUMNS} FROM memory
       WHERE state = 'active' ORDER BY id`,
    )
    .all()
    .map((row) => ({ row, id: String(row.id), ...memoryWeight(row, now) }));
  const recently = Math.floor(now / DAY_MS) - STALE_RECALL_DAYS;
  const pick = (reason: CheckupReason, ids: ReadonlyArray<string>) =>
    ids.map((id) => [id, reason] as const);
  const due = [
    ...pick(
      "disputed",
      rows.filter(({ row }) => num(row.disputed) === 1).map(({ id }) => id),
    ),
    ...pick(
      "dismissed",
      rows
        .filter(({ row }) => (num(row.dismissals) ?? 0) >= DISMISSALS_BEFORE_CHECKUP)
        .map(({ id }) => id),
    ),
    ...pick(
      "stale",
      rows
        .filter(
          ({ row, truth }) =>
            truth < STALE_TRUTH && (num(row.used_day) ?? Number.NEGATIVE_INFINITY) >= recently,
        )
        .sort((a, b) => a.truth - b.truth || (a.id < b.id ? -1 : 1))
        .map(({ id }) => id),
    ),
    ...pick(
      "pin_due",
      rows
        .filter(({ row }) => (num(row.review_at) ?? Number.POSITIVE_INFINITY) <= now)
        .map(({ id }) => id),
    ),
    ...pick("pin_overflow", rankedPins(db, now).slice(MAX_PINS)),
    ...pick(
      "fading",
      dormantMemories(db, now).flatMap((memory) => (memory.guarded ? [memory.id] : [])),
    ),
  ];
  const seen = new Set<string>();
  return due.filter(([id]) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

export const checkupCards = (store: MemoryStore): ReadonlyArray<CheckupCard> => {
  const snoozed = store.snoozedMemories();
  const cards: Array<CheckupCard> = [];
  for (const [id, reason] of dueMemories(store)) {
    if (cards.length >= CHECKUP_MAX_CARDS) break;
    const memory = snoozed.has(id) ? undefined : loadMemory(store.db, id, store.now());
    if (memory !== undefined) cards.push({ type: "memory", id, reason, memory });
  }
  for (const item of store.inbox.pending(CHECKUP_MAX_CARDS - cards.length)) {
    cards.push({ type: "candidate", id: item.id, item });
  }
  return cards;
};

/** Everything `undo` needs. It travels through the client, so undo re-checks what it names. */
type Undo =
  | { readonly type: "restore"; readonly id: string }
  | { readonly type: "unsnooze"; readonly id: string }
  | { readonly type: "reword"; readonly id: string; readonly text: string }
  | {
      readonly type: "candidate";
      readonly item: InboxItem;
      readonly created?: string | undefined;
      readonly replaced?: ReadonlyArray<string> | undefined;
    };

const readUndo = (token: string): Undo => {
  try {
    const parsed: unknown = JSON.parse(token);
    if (typeof parsed === "object" && parsed !== null && "type" in parsed) return parsed as Undo;
  } catch {}
  throw new MemoryInputError("invalid", "That can no longer be undone.");
};

const undo = (store: MemoryStore, action: Undo): MemoryView | null => {
  switch (action.type) {
    case "restore":
      return store.restore(action.id);
    case "unsnooze":
      store.snoozeMemory(action.id, null);
      return null;
    case "reword":
      return store.correct(action.id, action.text, {}, "user", { sourceKind: "ui" }).memory;
    case "candidate": {
      if (store.inbox.get(action.item.id) === undefined) return null;
      if (action.created !== undefined) {
        store.undoCapture([
          { id: action.created, status: "added", supersededIds: action.replaced ?? [] },
        ]);
      }
      store.inbox.restore(action.item);
      return null;
    }
    default:
      throw new MemoryInputError("invalid", "That can no longer be undone.");
  }
};

const resolveCandidate = (
  store: MemoryStore,
  item: InboxItem,
  action: Exclude<CheckupAction, { type: "undo" }>,
): { readonly memory: MemoryView | null; readonly undo: Undo } => {
  const now = store.now();
  if (action.type === "forget" || action.type === "snooze") {
    if (action.type === "forget") store.inbox.setState(item.id, "forgotten", now);
    else store.inbox.setState(item.id, "snoozed", now + SNOOZE_DAYS * DAY_MS);
    return { memory: null, undo: { type: "candidate", item } };
  }
  const saved: AcceptedMemory = store.remember(
    {
      statement: action.type === "edit" ? action.statement : item.statement,
      // An edit can change what kind of statement it is.
      kind: action.type === "edit" ? undefined : item.kind,
      scope: item.scope,
      origin: "user",
    },
    {},
    { sourceKind: "ui", quote: item.quote ?? undefined },
  );
  store.inbox.setState(item.id, "kept", now);
  return {
    memory: saved.memory,
    undo: {
      type: "candidate",
      item,
      ...(saved.status === "reinforced"
        ? {}
        : { created: saved.memory.id, replaced: saved.superseded.map((old) => old.id) }),
    },
  };
};

const resolveMemory = (
  store: MemoryStore,
  action: Exclude<CheckupAction, { type: "undo" }>,
): { readonly memory: MemoryView | null; readonly undo: Undo | null } => {
  const { id } = action;
  switch (action.type) {
    case "keep": {
      const overflow = rankedPins(store.db, store.now()).indexOf(id) >= MAX_PINS;
      const kept = store.feedback(id, "confirm", "user");
      // Confirming makes it strong again, but only so many pins fit: it stays, without its pin.
      return { memory: overflow ? store.pin(id, false) : kept, undo: null };
    }
    case "edit": {
      const old = store.requireMemory(id);
      const { memory } = store.correct(id, action.statement, {}, "user", { sourceKind: "ui" });
      return { memory, undo: { type: "reword", id: memory.id, text: old.text } };
    }
    case "forget":
      return { memory: store.archive(id), undo: { type: "restore", id } };
    case "snooze":
      store.requireMemory(id);
      store.snoozeMemory(id, store.now() + SNOOZE_DAYS * DAY_MS);
      return { memory: null, undo: { type: "unsnooze", id } };
  }
};

export const resolveCheckup = (store: MemoryStore, action: CheckupAction): CheckupResult => {
  if (action.type === "undo") {
    const memory = undo(store, readUndo(action.undoToken));
    return { cards: checkupCards(store), memory, undoToken: null };
  }
  const item = store.inbox.get(action.id);
  const result =
    item === undefined ? resolveMemory(store, action) : resolveCandidate(store, item, action);
  return {
    cards: checkupCards(store),
    memory: result.memory,
    undoToken: result.undo === null ? null : JSON.stringify(result.undo),
  };
};
