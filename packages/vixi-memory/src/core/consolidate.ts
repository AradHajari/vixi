/**
 * The "sleep" pass. Each step only plans ops from the current tables; the store emits them in
 * the same write transaction, so consolidation stays op-log first and converges under sync.
 */
import { normName, type MemoryKind, type OpPayload } from "./ops.ts";
import { DAY_MS, HEBBIAN_FAN_OUT, retrievability } from "./plasticity.ts";
import { num, str, type SqlRow, type StorageAdapter } from "./storage.ts";
import { memoryWeight } from "./views.ts";

export interface ConsolidationReport {
  readonly merged: number;
  readonly contradictions: number;
  readonly distilled: number;
  readonly archived: number;
  readonly assocPruned: number;
  readonly primerRebuilt: boolean;
}

export interface ConsolidationPlan {
  readonly ops: ReadonlyArray<OpPayload>;
  readonly count: number;
}

export const DORMANT_ARCHIVE_DAYS = 90;
export const ARCHIVE_RETRIEVABILITY = 0.5;
export const DISTILL_MIN_EPISODES = 3;
/** Passively captured memories are the episodic layer that distillation folds up. */
export const EPISODIC_ORIGIN = "extractor";

const parseAliases = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((alias) => normName(String(alias))) : [];
  } catch {
    return [];
  }
};

/**
 * Union-find over active entities sharing a normalized name or alias and an etype (repos also
 * need the same scope: two remotes can share a basename). The oldest entity survives.
 */
export const planEntityMerges = (db: StorageAdapter): ConsolidationPlan => {
  const rows = db
    .prepare(
      `SELECT id, norm_name, aliases, etype, scope FROM entity WHERE state = 'active'
       ORDER BY IFNULL(created_hlc, ''), id`,
    )
    .all();
  const order = new Map(rows.map((row, index) => [String(row.id), index]));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (order.get(ra)! < order.get(rb)!) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  const owners = new Map<string, string>();
  for (const row of rows) {
    const id = String(row.id);
    parent.set(id, id);
    const etype = String(row.etype);
    const prefix = etype === "repo" ? `${etype}\u0000${String(row.scope)}` : etype;
    const names = new Set([String(row.norm_name), ...parseAliases(str(row.aliases))]);
    for (const name of names) {
      if (name.length < 2) continue;
      const key = `${prefix}\u0000${name}`;
      const owner = owners.get(key);
      if (owner === undefined) owners.set(key, id);
      else union(owner, id);
    }
  }
  const ops: Array<OpPayload> = [];
  for (const row of rows) {
    const id = String(row.id);
    const root = find(id);
    if (root !== id) ops.push({ type: "merge", payload: { from: id, into: root } });
  }
  return { ops, count: ops.length };
};

/** One-cardinality slots left with several active memories (offline split, merge, restore). */
export const planContradictions = (db: StorageAdapter): ConsolidationPlan => {
  const rows = db
    .prepare(
      `SELECT m.id, m.slot, IFNULL(m.subject_id, '') AS subject, m.scope, m.ctx_key
       FROM memory m JOIN slot_registry s ON s.key = m.slot
       WHERE m.state = 'active' AND s.cardinality = 'one'
       ORDER BY m.slot, subject, m.scope, m.ctx_key, IFNULL(m.recorded_hlc, '') DESC, m.id DESC`,
    )
    .all();
  const ops: Array<OpPayload> = [];
  let groupKey = "";
  let winner = "";
  for (const row of rows) {
    const key = [row.slot, row.subject, row.scope, row.ctx_key].map(String).join("\u0000");
    if (key !== groupKey) {
      groupKey = key;
      winner = String(row.id);
      continue;
    }
    ops.push({ type: "memory.supersede", payload: { id: String(row.id), by: winner } });
  }
  return { ops, count: ops.length };
};

/**
 * Episodes that restate one relation triple (same subject, predicate, object, scope) become one
 * semantic memory carrying the strongest episode's wording; the episodes are superseded by it.
 */
export const planDistillation = (
  db: StorageAdapter,
  now: number,
  newId: () => string,
): ConsolidationPlan => {
  const rows = db
    .prepare(
      `SELECT id, kind, text, subject_id, predicate, object_id, slot, ctx_key, scope, origin, sensitivity,
         importance, stab, last_at, valid_from, n, pinned, recorded_hlc
       FROM memory WHERE state = 'active' AND pinned = 0 AND origin = ?
         AND subject_id IS NOT NULL AND predicate IS NOT NULL AND object_id IS NOT NULL
       ORDER BY id`,
    )
    .all(EPISODIC_ORIGIN);
  const groups = new Map<string, Array<SqlRow>>();
  for (const row of rows) {
    const key = [row.scope, row.ctx_key, row.subject_id, row.predicate, row.object_id]
      .map(String)
      .join("\u0000");
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const strength = (row: SqlRow) => memoryWeight(row, now).weight;
  const ops: Array<OpPayload> = [];
  let count = 0;
  for (const group of groups.values()) {
    if (group.length < DISTILL_MIN_EPISODES) continue;
    const best = [...group].sort(
      (a, b) =>
        (num(b.n) ?? 1) - (num(a.n) ?? 1) ||
        strength(b) - strength(a) ||
        String(b.recorded_hlc ?? "").localeCompare(String(a.recorded_hlc ?? "")) ||
        (String(a.id) < String(b.id) ? -1 : 1),
    )[0]!;
    const about = new Set<string>();
    for (const row of group) {
      for (const link of db
        .prepare("SELECT entity_id FROM memory_entity WHERE memory_id = ? AND role = 'about'")
        .all(String(row.id))) {
        about.add(String(link.entity_id));
      }
    }
    const id = newId();
    ops.push({
      type: "memory.assert",
      payload: {
        id,
        kind: String(best.kind) as MemoryKind,
        text: String(best.text),
        scope: String(best.scope),
        origin: "agent",
        importance: Math.max(...group.map((row) => num(row.importance) ?? 0.5)),
        sensitivity: Math.max(...group.map((row) => num(row.sensitivity) ?? 0)),
        subjectId: String(best.subject_id),
        predicate: String(best.predicate),
        objectId: String(best.object_id),
        slot: str(best.slot) ?? undefined,
        ctxKey: String(best.ctx_key),
        about: [...about].sort(),
        episode: { sourceKind: "consolidate" },
      },
    });
    for (const row of group) {
      ops.push({ type: "memory.supersede", payload: { id: String(row.id), by: id } });
    }
    count += 1;
  }
  return { ops, count };
};

/** Unpinned memories untouched for 90 days that have mostly faded. */
export const planArchive = (db: StorageAdapter, now: number): ConsolidationPlan => {
  const cutoff = now - DORMANT_ARCHIVE_DAYS * DAY_MS;
  const ops: Array<OpPayload> = [];
  for (const row of db
    .prepare(
      `SELECT id, pinned, origin, importance, stab, last_at, valid_from FROM memory
       WHERE state = 'active' AND pinned = 0 AND IFNULL(last_at, valid_from) < ? ORDER BY id`,
    )
    .all(cutoff)) {
    const { stability, lastAt } = memoryWeight(row, now);
    if (retrievability((now - lastAt) / DAY_MS, stability) >= ARCHIVE_RETRIEVABILITY) continue;
    ops.push({ type: "memory.retract", payload: { id: String(row.id), mode: "archive" } });
  }
  return { ops, count: ops.length };
};

/** The fold already caps ASSOC fan-out per upsert; this repairs anything that slipped past. */
export const planAssocPrune = (db: StorageAdapter): ConsolidationPlan => {
  const crowded = db
    .prepare(
      `SELECT node FROM (SELECT src AS node FROM link WHERE type = 'ASSOC'
         UNION ALL SELECT dst AS node FROM link WHERE type = 'ASSOC')
       GROUP BY node HAVING COUNT(*) > ? ORDER BY node`,
    )
    .all(HEBBIAN_FAN_OUT)
    .map((row) => String(row.node));
  const removed = new Set<string>();
  for (const node of crowded) {
    const kept = db
      .prepare(
        "SELECT id FROM link WHERE type = 'ASSOC' AND (src = ? OR dst = ?) ORDER BY w_cache DESC, id ASC",
      )
      .all(node, node)
      .map((row) => String(row.id))
      .filter((id) => !removed.has(id));
    for (const id of kept.slice(HEBBIAN_FAN_OUT)) removed.add(id);
  }
  const ids = [...removed].sort();
  return {
    ops: ids.length === 0 ? [] : [{ type: "link.remove", payload: { ids } }],
    count: ids.length,
  };
};
