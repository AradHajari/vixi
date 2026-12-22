import type { ConsolidationReport } from "../core/consolidate.ts";
import { num, transaction } from "../core/storage.ts";
import type { MemoryStore } from "../core/store.ts";

export const LAST_CONSOLIDATED_KEY = "last_consolidated_at";
const DAY_MS = 86_400_000;

/**
 * Runs the consolidation pass when the last one, in any process, is over a day old. Null when it
 * is not due or another process is at it.
 */
export const consolidateDaily = (store: MemoryStore): ConsolidationReport | null => {
  const due = () => {
    const last = num(
      store.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(LAST_CONSOLIDATED_KEY)?.value,
    );
    return last === null || store.now() - last >= DAY_MS;
  };
  if (!due()) return null;
  const owner = store.defaultConsolidationOwner();
  if (!store.claimConsolidation(owner)) return null;
  // Another process may have finished its pass between the check and the claim.
  if (!due()) {
    store.releaseConsolidation(owner);
    return null;
  }
  const report = store.consolidate({ owner });
  if (report !== null) {
    transaction(store.db, () =>
      store.db
        .prepare(
          "INSERT INTO kv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(LAST_CONSOLIDATED_KEY, String(store.now())),
    );
  }
  return report;
};
