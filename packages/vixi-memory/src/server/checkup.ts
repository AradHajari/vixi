// Checkup and local layout for the UI server. The store's own methods win when it has them; without
// them the queue holds inbox candidates only, read and written in the local tables directly.
import * as NodeCrypto from "node:crypto";

import type { EntityPosition } from "../core/graph.ts";
import {
  CHECKUP_MAX_CARDS,
  type CheckupAction,
  type CheckupCard,
  type CheckupResult,
  type InboxItem,
} from "../core/inbox.ts";
import { transaction } from "../core/storage.ts";
import { MemoryInputError, type MemoryStore } from "../core/store.ts";
import type { MemoryView } from "../core/views.ts";
import { inboxItem, pendingItems, setInboxState } from "../history/inbox.ts";

interface LongevityStore {
  checkup?(): ReadonlyArray<CheckupCard>;
  resolveCheckup?(action: CheckupAction): CheckupResult;
  saveLocalLayout?(positions: ReadonlyArray<EntityPosition>): void;
  resetLocalLayout?(): void;
}

const SNOOZE_MS = 30 * 86_400_000;
const UNDO_LIMIT = 50;

export const createCheckup = (base: MemoryStore) => {
  const store = base as MemoryStore & LongevityStore;
  const undos = new Map<string, () => void>();

  const checkup = (): ReadonlyArray<CheckupCard> =>
    store.checkup?.() ??
    pendingItems(store.db, store.now(), CHECKUP_MAX_CARDS).map((item) => ({
      type: "candidate",
      id: item.id,
      item,
    }));

  const keep = (item: InboxItem, statement: string) => {
    const known = new Set(store.list({ limit: Number.MAX_SAFE_INTEGER }).items.map(({ id }) => id));
    const result = store.remember(
      { statement, origin: "user", kind: item.kind, scope: item.scope, explicit: true },
      item.scope.startsWith("repo:") ? { repo: item.scope } : {},
      { sourceKind: "import", provider: item.source, quote: item.quote ?? undefined },
    );
    return {
      memory: result.memory,
      created: result.memory !== null && !known.has(result.memory.id),
    };
  };

  const resolveCheckup = (action: CheckupAction): CheckupResult => {
    if (store.resolveCheckup !== undefined) return store.resolveCheckup(action);
    if (action.type === "undo") {
      const undo = undos.get(action.undoToken);
      if (undo === undefined) {
        throw new MemoryInputError("not_found", "That can no longer be undone.");
      }
      undos.delete(action.undoToken);
      undo();
      return { cards: checkup(), memory: null, undoToken: null };
    }
    const item = inboxItem(store.db, action.id);
    if (item === undefined) throw new MemoryInputError("not_found", `No candidate ${action.id}.`);
    let memory: MemoryView | null = null;
    let created = false;
    if (action.type === "keep" || action.type === "edit") {
      ({ memory, created } = keep(
        item,
        action.type === "edit" ? action.statement : item.statement,
      ));
      setInboxState(store.db, item.id, "kept", store.now());
    } else if (action.type === "snooze") {
      setInboxState(store.db, item.id, "snoozed", store.now() + SNOOZE_MS);
    } else {
      setInboxState(store.db, item.id, "forgotten", store.now());
    }
    const undoToken = NodeCrypto.randomUUID();
    const createdId = created ? memory?.id : undefined;
    undos.set(undoToken, () => {
      if (createdId !== undefined) store.archive(createdId);
      setInboxState(store.db, item.id, item.state, item.at);
    });
    if (undos.size > UNDO_LIMIT) undos.delete(undos.keys().next().value!);
    return { cards: checkup(), memory, undoToken };
  };

  const saveLocalLayout = (positions: ReadonlyArray<EntityPosition>) => {
    if (store.saveLocalLayout !== undefined) return store.saveLocalLayout(positions);
    transaction(store.db, () => {
      const upsert = store.db.prepare(
        "INSERT OR REPLACE INTO layout (entity_id, x, y) VALUES (?, ?, ?)",
      );
      for (const { id, x, y } of positions) upsert.run(id, x, y);
    });
  };

  const resetLocalLayout = () => {
    if (store.resetLocalLayout !== undefined) return store.resetLocalLayout();
    store.db.exec("DELETE FROM layout");
  };

  return { checkup, resolveCheckup, saveLocalLayout, resetLocalLayout };
};
