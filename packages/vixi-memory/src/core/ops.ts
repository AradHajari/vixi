/**
 * The op log and its fold. Every materialized row is derived by applying ops in HLC order, so
 * any device (or another runtime) that holds the same ops computes the same state, whatever
 * order they arrived in. Plasticity is never synced as floats: `reinforce` carries `q` and the
 * fold recomputes stability from the op's own timestamp.
 */
import { hlcWall } from "./hlc.ts";
import {
  DAY_MS,
  DISMISS_FACTOR,
  DISPUTED_STABILITY,
  HEBBIAN_FAN_OUT,
  HEBBIAN_MAX_IDS,
  QUALITY,
  hebbian,
  initialStability,
  reinforce,
  reinforceStability,
  retrievability,
  weakenStability,
} from "./plasticity.ts";
import type { EntityPosition } from "./graph.ts";
import { SEED_SLOTS, SELF_ENTITY_ID } from "./schema.ts";
import { num, str, type StorageAdapter } from "./storage.ts";

export const MEMORY_KINDS = [
  "relation",
  "preference",
  "fact",
  "rule",
  "procedure",
  "decision",
  "insight",
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const LINK_TYPES = [
  "REINFORCES",
  "CONTRADICTS",
  "LEARNED_FROM",
  "ASSOC",
  "PART_OF",
  "REL",
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export interface EpisodeInput {
  readonly sourceKind: string;
  readonly threadId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly provider?: string | undefined;
  /** At most 200 characters of what was said. Never a raw transcript. */
  readonly quote?: string | undefined;
}

export interface EntityUpsertPayload {
  readonly id: string;
  readonly name: string;
  readonly etype: string;
  readonly scope: string;
  readonly parentId?: string | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly sensitivity?: number | undefined;
  readonly importance?: number | undefined;
}

export interface MemoryAssertPayload {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly scope: string;
  readonly origin: string;
  readonly importance: number;
  readonly sensitivity: number;
  readonly subjectId?: string | undefined;
  readonly predicate?: string | undefined;
  readonly objectId?: string | undefined;
  readonly slot?: string | undefined;
  readonly ctxKey?: string | undefined;
  readonly about?: ReadonlyArray<string> | undefined;
  readonly pinned?: boolean | undefined;
  /** Explicit correction: closes this memory whatever its slot. */
  readonly supersedes?: string | undefined;
  readonly episode?: EpisodeInput | undefined;
  /** Epoch ms. */
  readonly expiresAt?: number | undefined;
  readonly reviewAt?: number | undefined;
}

export const FEEDBACK_VERDICTS = ["confirm", "dismiss", "override"] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];

export type OpPayload =
  | { readonly type: "entity.upsert"; readonly payload: EntityUpsertPayload }
  | { readonly type: "memory.assert"; readonly payload: MemoryAssertPayload }
  | {
      readonly type: "memory.retract";
      readonly payload: { readonly id: string; readonly mode: "archive" | "restore" };
    }
  | {
      readonly type: "reinforce";
      readonly payload: {
        readonly id: string;
        readonly q: number;
        readonly episode?: EpisodeInput | undefined;
      };
    }
  | {
      readonly type: "pin";
      readonly payload: {
        readonly id: string;
        readonly pinned: boolean;
        /** Epoch ms. Expiry unpins the memory; it never archives it. */
        readonly expiresAt?: number | undefined;
        readonly reviewAt?: number | undefined;
      };
    }
  | { readonly type: "decay"; readonly payload: { readonly id: string; readonly factor: number } }
  | { readonly type: "merge"; readonly payload: { readonly from: string; readonly into: string } }
  | {
      readonly type: "link.upsert";
      readonly payload: {
        readonly id: string;
        readonly src: string;
        readonly dst: string;
        readonly type: LinkType;
        readonly origin: string;
        /** a_i · a_j for ASSOC co-activation. */
        readonly coactivation?: number | undefined;
        /** Free-text label of a `REL` link, normalized by the writer. */
        readonly predicate?: string | undefined;
        readonly episode?: EpisodeInput | undefined;
      };
    }
  | { readonly type: "link.remove"; readonly payload: { readonly ids: ReadonlyArray<string> } }
  | {
      readonly type: "memory.supersede";
      readonly payload: { readonly id: string; readonly by: string };
    }
  | {
      readonly type: "entity.place";
      readonly payload: { readonly positions: ReadonlyArray<EntityPosition> };
    }
  | { readonly type: "forget"; readonly payload: { readonly id: string } }
  /** One per recall: everything it surfaced. Moves `last_at`, never the evidence clock. */
  | { readonly type: "use"; readonly payload: { readonly ids: ReadonlyArray<string> } }
  | {
      readonly type: "feedback";
      readonly payload: {
        readonly id: string;
        readonly verdict: FeedbackVerdict;
        readonly by: "user" | "agent";
      };
    }
  /** Folds `ids` into the insight `into`; each original stays individually restorable. */
  | {
      readonly type: "memory.compress";
      readonly payload: { readonly ids: ReadonlyArray<string>; readonly into: string };
    }
  | {
      readonly type: "scope.hibernate";
      readonly payload: {
        readonly scope: string;
        readonly capsule: string;
        /** Memories the capsule quotes, so erasing one redacts it. */
        readonly ids?: ReadonlyArray<string> | undefined;
      };
    }
  | { readonly type: "scope.wake"; readonly payload: { readonly scope: string } };

export type OpType = OpPayload["type"];

export type Op = OpPayload & {
  readonly hlc: string;
  readonly deviceId: string;
  readonly seq: number;
};

export const ERASED_TEXT = "[erased]";

export const normName = (name: string): string =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_]+/g, " ")
    .trim();

export const seedStatic = (db: StorageAdapter) => {
  const slot = db.prepare(
    "INSERT OR IGNORE INTO slot_registry (key, cardinality, spread, examples) VALUES (?, 'one', 0.8, ?)",
  );
  for (const entry of SEED_SLOTS) slot.run(entry.key, JSON.stringify(entry.examples));
  db.prepare(
    `INSERT OR IGNORE INTO entity (id, name, norm_name, aliases, etype, scope, importance, created_hlc, updated_hlc)
     VALUES (?, 'Me', 'me', '["user","my","myself"]', 'person', 'personal', 1.0, '', '')`,
  ).run(SELF_ENTITY_ID);
};

/**
 * Both FTS tables hold an item under one rowid, kept in `fts_map`: `item_id` is unindexed, so
 * deleting by it scans the table and makes a refold quadratic.
 */
const ftsRowid = (db: StorageAdapter, itemId: string): number | null =>
  num(db.prepare("SELECT rowid_ FROM fts_map WHERE item_id = ?").get(itemId)?.rowid_);

const nextFtsRowid = (db: StorageAdapter): number =>
  num(
    db
      .prepare(
        `SELECT MAX(IFNULL((SELECT rowid FROM fts ORDER BY rowid DESC LIMIT 1), 0),
           IFNULL((SELECT rowid FROM fts_trigram ORDER BY rowid DESC LIMIT 1), 0)) + 1 AS next`,
      )
      .get()?.next,
  )!;

const ftsReplace = (db: StorageAdapter, itemId: string, name: string, text: string) => {
  const existing = ftsRowid(db, itemId);
  const rowid = existing ?? nextFtsRowid(db);
  if (existing === null) {
    db.prepare("INSERT INTO fts_map (item_id, rowid_) VALUES (?, ?)").run(itemId, rowid);
  }
  for (const table of ["fts", "fts_trigram"]) {
    if (existing !== null) db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(rowid);
    db.prepare(`INSERT INTO ${table} (rowid, item_id, name, text) VALUES (?, ?, ?, ?)`).run(
      rowid,
      itemId,
      name,
      text,
    );
  }
};

const ftsDelete = (db: StorageAdapter, itemId: string) => {
  const rowid = ftsRowid(db, itemId);
  if (rowid === null) return;
  db.prepare("DELETE FROM fts WHERE rowid = ?").run(rowid);
  db.prepare("DELETE FROM fts_trigram WHERE rowid = ?").run(rowid);
  db.prepare("DELETE FROM fts_map WHERE item_id = ?").run(itemId);
};

/** Vectors only serve recall, which only returns active memories. A restore is re-embedded. */
const dropEmbedding = (db: StorageAdapter, memoryId: string) => {
  db.prepare("DELETE FROM emb WHERE item_id = ?").run(memoryId);
};

const entityNames = (db: StorageAdapter, memoryId: string): string =>
  db
    .prepare(
      "SELECT e.name FROM memory_entity me JOIN entity e ON e.id = me.entity_id WHERE me.memory_id = ? ORDER BY e.name",
    )
    .all(memoryId)
    .map((row) => String(row.name))
    .join(" ");

const insertEpisode = (
  db: StorageAdapter,
  op: Op,
  itemId: string,
  role: string,
  episode: EpisodeInput | undefined,
) => {
  if (episode === undefined) return;
  const id = `ep_${op.hlc}`;
  db.prepare(
    `INSERT OR IGNORE INTO episode (id, source_kind, thread_id, turn_id, provider, device_id, at, quote)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    episode.sourceKind,
    episode.threadId ?? null,
    episode.turnId ?? null,
    episode.provider ?? null,
    op.deviceId,
    hlcWall(op.hlc),
    episode.quote === undefined ? null : episode.quote.slice(0, 200),
  );
  db.prepare("INSERT OR IGNORE INTO evidence (item_id, episode_id, role) VALUES (?, ?, ?)").run(
    itemId,
    id,
    role,
  );
};

export const resolveEntity = (db: StorageAdapter, id: string): string => {
  let current = id;
  for (let hops = 0; hops < 8; hops += 1) {
    const row = db.prepare("SELECT redirect_to FROM entity WHERE id = ?").get(current);
    const next = str(row?.redirect_to);
    if (next === null) return current;
    current = next;
  }
  return current;
};

const applyEntityUpsert = (db: StorageAdapter, op: Op, payload: EntityUpsertPayload) => {
  const existing = db.prepare("SELECT name FROM entity WHERE id = ?").get(payload.id);
  const aliases = JSON.stringify(payload.aliases ?? []);
  if (existing === undefined) {
    db.prepare(
      `INSERT INTO entity (id, name, norm_name, aliases, etype, parent_id, scope, sensitivity, importance, stab, last_at, created_hlc, updated_hlc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      payload.id,
      payload.name,
      normName(payload.name),
      aliases,
      payload.etype,
      payload.parentId ?? null,
      payload.scope,
      payload.sensitivity ?? 0,
      payload.importance ?? 0.5,
      initialStability(payload.importance ?? 0.5),
      hlcWall(op.hlc),
      op.hlc,
      op.hlc,
    );
  } else {
    db.prepare(
      `UPDATE entity SET name = ?, norm_name = ?, aliases = ?, etype = ?,
         parent_id = COALESCE(?, parent_id), scope = ?, sensitivity = COALESCE(?, sensitivity),
         importance = COALESCE(?, importance), n = n + 1, last_at = ?, updated_hlc = ? WHERE id = ?`,
    ).run(
      payload.name,
      normName(payload.name),
      aliases,
      payload.etype,
      payload.parentId ?? null,
      payload.scope,
      payload.sensitivity ?? null,
      payload.importance ?? null,
      hlcWall(op.hlc),
      op.hlc,
      payload.id,
    );
  }
  ftsReplace(db, payload.id, payload.name, (payload.aliases ?? []).join(" "));
  // Memories index their entities' names, so a rename (or an erased name) must reach them too.
  if (existing !== undefined && str(existing.name) !== payload.name) {
    for (const row of db
      .prepare(
        "SELECT m.id, m.text FROM memory_entity me JOIN memory m ON m.id = me.memory_id WHERE me.entity_id = ?",
      )
      .all(payload.id)) {
      ftsReplace(db, String(row.id), entityNames(db, String(row.id)), String(row.text));
    }
  }
};

const slotCardinality = (db: StorageAdapter, slot: string): "one" | "many" => {
  db.prepare("INSERT OR IGNORE INTO slot_registry (key) VALUES (?)").run(slot);
  const row = db.prepare("SELECT cardinality FROM slot_registry WHERE key = ?").get(slot);
  return str(row?.cardinality) === "one" ? "one" : "many";
};

const closeMemory = (db: StorageAdapter, id: string, by: string, at: number) => {
  if (id !== by) dropEmbedding(db, id);
  db.prepare(
    "UPDATE memory SET valid_to = ?, superseded_by = ?, state = 'superseded' WHERE id = ? AND id != ?",
  ).run(at, by, id, by);
};

const applySupersede = (db: StorageAdapter, op: Op, id: string, by: string) => {
  const winner = db.prepare("SELECT 1 FROM memory WHERE id = ?").get(by);
  const loser = db.prepare("SELECT state FROM memory WHERE id = ?").get(id);
  if (winner === undefined || str(loser?.state) !== "active") return;
  closeMemory(db, id, by, hlcWall(op.hlc));
};

export const PIN_REVIEW_DAYS = 180;

/** v2 pins carry no dates at all; reviewing them later beats keeping them unquestioned forever. */
const pinReview = (
  pin: { readonly expiresAt?: number | undefined; readonly reviewAt?: number | undefined },
  at: number,
): number | null =>
  pin.reviewAt ?? (pin.expiresAt === undefined ? at + PIN_REVIEW_DAYS * DAY_MS : null);

const applyMemoryAssert = (db: StorageAdapter, op: Op, payload: MemoryAssertPayload) => {
  const at = hlcWall(op.hlc);
  const subjectId = payload.subjectId === undefined ? null : resolveEntity(db, payload.subjectId);
  const objectId = payload.objectId === undefined ? null : resolveEntity(db, payload.objectId);
  const ctxKey = payload.ctxKey ?? "default";
  const pinned = payload.pinned === true;
  db.prepare("DELETE FROM memory WHERE id = ?").run(payload.id);
  db.prepare("DELETE FROM memory_entity WHERE memory_id = ?").run(payload.id);
  db.prepare(
    `INSERT INTO memory (id, kind, text, subject_id, predicate, object_id, slot, ctx_key, scope, valid_from,
       recorded_hlc, origin, sensitivity, importance, stab, last_at, n, pinned, state,
       confirmed_at, evidence_at, expires_at, review_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'active', ?, ?, ?, ?)`,
  ).run(
    payload.id,
    payload.kind,
    payload.text.slice(0, 300),
    subjectId,
    payload.predicate ?? null,
    objectId,
    payload.slot ?? null,
    ctxKey,
    payload.scope,
    at,
    op.hlc,
    payload.origin,
    payload.sensitivity,
    payload.importance,
    initialStability(payload.importance),
    at,
    pinned ? 1 : 0,
    payload.origin === "user" ? at : null,
    at,
    payload.expiresAt ?? null,
    pinned ? pinReview(payload, at) : (payload.reviewAt ?? null),
  );
  const link = db.prepare(
    "INSERT OR IGNORE INTO memory_entity (memory_id, entity_id, role) VALUES (?, ?, ?)",
  );
  if (subjectId !== null) link.run(payload.id, subjectId, "subject");
  if (objectId !== null) link.run(payload.id, objectId, "object");
  for (const about of payload.about ?? []) {
    const entityId = resolveEntity(db, about);
    if (entityId !== subjectId && entityId !== objectId) link.run(payload.id, entityId, "about");
  }
  if (payload.supersedes !== undefined) closeMemory(db, payload.supersedes, payload.id, at);
  if (payload.slot !== undefined && slotCardinality(db, payload.slot) === "one") {
    const older = db
      .prepare(
        `SELECT id FROM memory WHERE id != ? AND state = 'active' AND slot = ? AND IFNULL(subject_id, '') = ?
           AND scope = ? AND ctx_key = ?`,
      )
      .all(payload.id, payload.slot, subjectId ?? "", payload.scope, ctxKey);
    for (const row of older) closeMemory(db, String(row.id), payload.id, at);
  }
  insertEpisode(db, op, payload.id, "asserted", payload.episode);
  ftsReplace(db, payload.id, entityNames(db, payload.id), payload.text);
};

const reinforceMemory = (db: StorageAdapter, id: string, at: number, q: number): boolean => {
  const row = db
    .prepare(
      "SELECT stab, last_at, importance, valid_from, evidence_at, confirmed_at FROM memory WHERE id = ?",
    )
    .get(id);
  if (row === undefined) return false;
  const next = reinforce(
    {
      stab: num(row.stab) ?? initialStability(num(row.importance) ?? 0.5),
      lastAt: num(row.last_at) ?? at,
      evidenceAt: num(row.evidence_at) ?? num(row.valid_from) ?? at,
      confirmedAt: num(row.confirmed_at),
    },
    at,
    q,
  );
  db.prepare(
    "UPDATE memory SET stab = ?, last_at = ?, evidence_at = ?, confirmed_at = ?, n = n + 1 WHERE id = ?",
  ).run(next.stab, next.lastAt, next.evidenceAt, next.confirmedAt, id);
  if (q >= QUALITY.userStatement) {
    db.prepare("UPDATE memory SET disputed = 0, dismissals = 0 WHERE id = ?").run(id);
  } else if (q === QUALITY.recalledUsed) {
    // How v2 logged a recall.
    db.prepare("UPDATE memory SET used_day = ? WHERE id = ?").run(Math.floor(at / DAY_MS), id);
  }
  return true;
};

const applyReinforce = (db: StorageAdapter, op: Op, id: string, q: number) => {
  const at = hlcWall(op.hlc);
  if (reinforceMemory(db, id, at, q)) return;
  const row = db.prepare("SELECT stab, last_at, importance FROM entity WHERE id = ?").get(id);
  if (row === undefined) return;
  const stability = num(row.stab) ?? initialStability(num(row.importance) ?? 0.5);
  const r = retrievability((at - (num(row.last_at) ?? at)) / DAY_MS, stability);
  db.prepare(
    "UPDATE entity SET stab = ?, last_at = MAX(IFNULL(last_at, 0), ?), n = n + 1 WHERE id = ?",
  ).run(reinforceStability(stability, r, q), at, id);
};

const applyFeedback = (
  db: StorageAdapter,
  op: Op,
  payload: Extract<OpPayload, { type: "feedback" }>["payload"],
) => {
  switch (payload.verdict) {
    case "confirm": {
      // An agent agreeing with memory is recall, not evidence.
      if (payload.by !== "user") return;
      const at = hlcWall(op.hlc);
      if (!reinforceMemory(db, payload.id, at, QUALITY.userStatement)) return;
      db.prepare(
        "UPDATE memory SET expires_at = NULL, review_at = CASE pinned WHEN 1 THEN ? END WHERE id = ?",
      ).run(at + PIN_REVIEW_DAYS * DAY_MS, payload.id);
      return;
    }
    case "dismiss": {
      const row = db.prepare("SELECT stab FROM memory WHERE id = ?").get(payload.id);
      if (row === undefined) return;
      db.prepare("UPDATE memory SET stab = ?, dismissals = dismissals + 1 WHERE id = ?").run(
        weakenStability(num(row.stab) ?? 1, DISMISS_FACTOR),
        payload.id,
      );
      return;
    }
    case "override":
      db.prepare("UPDATE memory SET disputed = 1, stab = MIN(IFNULL(stab, ?), ?) WHERE id = ?").run(
        DISPUTED_STABILITY,
        DISPUTED_STABILITY,
        payload.id,
      );
      return;
  }
};

/**
 * What a recall of `ids` changes at `at`: memories not yet used this UTC day, and pairs not yet
 * associated this UTC day. The writer asks first so a repeated recall appends nothing.
 */
export const planUse = (db: StorageAdapter, ids: ReadonlyArray<string>, at: number) => {
  const day = Math.floor(at / DAY_MS);
  const active: Array<string> = [];
  const fresh: Array<string> = [];
  for (const id of [...new Set(ids)].sort()) {
    const row = db.prepare("SELECT used_day FROM memory WHERE id = ? AND state = 'active'").get(id);
    if (row === undefined) continue;
    active.push(id);
    if (num(row.used_day) !== day) fresh.push(id);
  }
  const together = active.slice(0, HEBBIAN_MAX_IDS);
  const pairs = together.flatMap((src, index) =>
    together.slice(index + 1).flatMap((dst) => {
      const id = `assoc:${src}|${dst}`;
      const lastAt = num(db.prepare("SELECT last_at FROM link WHERE id = ?").get(id)?.last_at);
      return lastAt !== null && Math.floor(lastAt / DAY_MS) === day ? [] : [{ id, src, dst }];
    }),
  );
  return { active, fresh, pairs };
};

const applyUse = (db: StorageAdapter, op: Op, ids: ReadonlyArray<string>) => {
  const at = hlcWall(op.hlc);
  const { fresh, pairs } = planUse(db, ids, at);
  for (const id of fresh) {
    db.prepare(
      "UPDATE memory SET last_at = MAX(IFNULL(last_at, 0), ?), used_day = ? WHERE id = ?",
    ).run(at, Math.floor(at / DAY_MS), id);
  }
  for (const pair of pairs) {
    applyLinkUpsert(db, op, { ...pair, type: "ASSOC", origin: "recall", coactivation: 1 });
  }
};

const applyCompress = (db: StorageAdapter, op: Op, ids: ReadonlyArray<string>, into: string) => {
  if (db.prepare("SELECT 1 FROM memory WHERE id = ?").get(into) === undefined) return;
  for (const id of ids) {
    // `valid_to` stays open: the original did not stop being true, it is only folded away.
    const { changes } = db
      .prepare(
        `UPDATE memory SET state = 'archived', retracted_hlc = ?, compressed_into = ?
         WHERE id = ? AND id != ? AND state = 'active'`,
      )
      .run(op.hlc, into, id, into);
    if (Number(changes) === 0) continue;
    dropEmbedding(db, id);
    applyLinkUpsert(db, op, {
      id: `learned:${into}|${id}`,
      src: into,
      dst: id,
      type: "LEARNED_FROM",
      origin: "consolidate",
    });
  }
  db.prepare("UPDATE memory SET gen = 1 WHERE id = ?").run(into);
};

const applyHibernate = (db: StorageAdapter, op: Op, scope: string, capsule: string) => {
  // Two offline devices may both put a scope to sleep; it has slept since the first one.
  db.prepare(
    `INSERT INTO scope_state (scope, hibernated_at, capsule) VALUES (?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET capsule = excluded.capsule,
       hibernated_at = IFNULL(scope_state.hibernated_at, excluded.hibernated_at)`,
  ).run(scope, hlcWall(op.hlc), capsule);
};

/** Time asleep does not count as forgetting, so strength resumes; truth kept aging throughout. */
const applyWake = (db: StorageAdapter, op: Op, scope: string) => {
  const at = hlcWall(op.hlc);
  const hibernatedAt = num(
    db.prepare("SELECT hibernated_at FROM scope_state WHERE scope = ?").get(scope)?.hibernated_at,
  );
  if (hibernatedAt !== null) {
    db.prepare("UPDATE memory SET last_at = MIN(?, last_at + ?) WHERE scope = ?").run(
      at,
      Math.max(0, at - hibernatedAt),
      scope,
    );
  }
  db.prepare(
    `INSERT INTO scope_state (scope, last_at) VALUES (?, ?)
     ON CONFLICT(scope) DO UPDATE SET last_at = excluded.last_at, hibernated_at = NULL, capsule = NULL`,
  ).run(scope, at);
};

const applyLinkUpsert = (
  db: StorageAdapter,
  op: Op,
  payload: Extract<OpPayload, { type: "link.upsert" }>["payload"],
) => {
  const at = hlcWall(op.hlc);
  const existing = db
    .prepare("SELECT w_cache, stab, last_at FROM link WHERE id = ?")
    .get(payload.id);
  const current = num(existing?.w_cache) ?? 0;
  const next =
    payload.type === "ASSOC"
      ? hebbian(current, payload.coactivation ?? 1, 1)
      : Math.max(current, 1);
  if (existing === undefined) {
    db.prepare(
      "INSERT INTO link (id, src, dst, type, origin, stab, last_at, w_cache, predicate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      payload.id,
      payload.src,
      payload.dst,
      payload.type,
      payload.origin,
      initialStability(0.5),
      at,
      next,
      payload.predicate ?? null,
    );
  } else {
    // Asserting a link again strengthens it the way a repeated statement strengthens a memory.
    const stability = num(existing.stab) ?? initialStability(0.5);
    const r = retrievability((at - (num(existing.last_at) ?? at)) / DAY_MS, stability);
    db.prepare(
      "UPDATE link SET w_cache = ?, stab = ?, last_at = MAX(IFNULL(last_at, 0), ?) WHERE id = ?",
    ).run(next, reinforceStability(stability, r, 1), at, payload.id);
  }
  insertEpisode(db, op, payload.id, "linked", payload.episode);
  if (payload.type !== "ASSOC") return;
  for (const node of [payload.src, payload.dst]) {
    const extra = db
      .prepare(
        `SELECT id FROM link WHERE type = 'ASSOC' AND (src = ? OR dst = ?)
         ORDER BY w_cache DESC, id ASC LIMIT -1 OFFSET ?`,
      )
      .all(node, node, HEBBIAN_FAN_OUT);
    for (const row of extra) db.prepare("DELETE FROM link WHERE id = ?").run(String(row.id));
  }
};

/** Forgets a memory, or an entity that only an erased memory named. */
const applyForget = (db: StorageAdapter, id: string) => {
  db.prepare("DELETE FROM memory WHERE id = ?").run(id);
  db.prepare("DELETE FROM entity WHERE id = ?").run(id);
  db.prepare("DELETE FROM memory_entity WHERE memory_id = ? OR entity_id = ?").run(id, id);
  db.prepare("DELETE FROM link WHERE src = ? OR dst = ?").run(id, id);
  dropEmbedding(db, id);
  db.prepare("DELETE FROM layout WHERE entity_id = ?").run(id);
  db.prepare("UPDATE memory SET superseded_by = NULL WHERE superseded_by = ?").run(id);
  db.prepare("UPDATE memory SET compressed_into = NULL WHERE compressed_into = ?").run(id);
  // The erase redacted any capsule in the log that quoted it; the materialized copy follows.
  db.prepare(
    `UPDATE scope_state SET capsule = (
       SELECT json_extract(op.payload, '$.capsule') FROM op WHERE op.type = 'scope.hibernate'
         AND json_extract(op.payload, '$.scope') = scope_state.scope ORDER BY op.hlc DESC LIMIT 1)
     WHERE hibernated_at IS NOT NULL`,
  ).run();
  const episodes = db
    .prepare("SELECT episode_id FROM evidence WHERE item_id = ?")
    .all(id)
    .map((row) => String(row.episode_id));
  db.prepare("DELETE FROM evidence WHERE item_id = ?").run(id);
  for (const episode of episodes) {
    const used = db.prepare("SELECT 1 FROM evidence WHERE episode_id = ? LIMIT 1").get(episode);
    if (used === undefined) db.prepare("DELETE FROM episode WHERE id = ?").run(episode);
  }
  ftsDelete(db, id);
};

const applyMerge = (db: StorageAdapter, op: Op, from: string, into: string) => {
  if (from === into) return;
  db.prepare("UPDATE OR IGNORE memory_entity SET entity_id = ? WHERE entity_id = ?").run(
    into,
    from,
  );
  db.prepare("DELETE FROM memory_entity WHERE entity_id = ?").run(from);
  db.prepare("UPDATE memory SET subject_id = ? WHERE subject_id = ?").run(into, from);
  db.prepare("UPDATE memory SET object_id = ? WHERE object_id = ?").run(into, from);
  db.prepare("UPDATE entity SET parent_id = ? WHERE parent_id = ?").run(into, from);
  db.prepare("UPDATE link SET src = ? WHERE src = ?").run(into, from);
  db.prepare("UPDATE link SET dst = ? WHERE dst = ?").run(into, from);
  db.prepare("DELETE FROM link WHERE src = dst").run();
  db.prepare(
    "UPDATE entity SET state = 'merged', redirect_to = ?, updated_hlc = ? WHERE id = ?",
  ).run(into, op.hlc, from);
  ftsDelete(db, from);
};

/** Applies one op to the materialized tables. Callers hold the write transaction. */
export const applyOp = (db: StorageAdapter, op: Op) => {
  switch (op.type) {
    case "entity.upsert":
      return applyEntityUpsert(db, op, op.payload);
    case "memory.assert":
      return applyMemoryAssert(db, op, op.payload);
    case "memory.retract": {
      if (op.payload.mode === "archive") {
        dropEmbedding(db, op.payload.id);
        db.prepare(
          "UPDATE memory SET state = 'archived', retracted_hlc = ? WHERE id = ? AND state != 'superseded'",
        ).run(op.hlc, op.payload.id);
      } else {
        db.prepare(
          "UPDATE memory SET state = 'active', retracted_hlc = NULL, compressed_into = NULL, last_at = ? WHERE id = ? AND state = 'archived'",
        ).run(hlcWall(op.hlc), op.payload.id);
      }
      return;
    }
    case "reinforce": {
      applyReinforce(db, op, op.payload.id, op.payload.q);
      insertEpisode(db, op, op.payload.id, "reinforced", op.payload.episode);
      return;
    }
    case "pin": {
      const { id, pinned } = op.payload;
      db.prepare("UPDATE memory SET pinned = ?, expires_at = ?, review_at = ? WHERE id = ?").run(
        pinned ? 1 : 0,
        pinned ? (op.payload.expiresAt ?? null) : null,
        pinned ? pinReview(op.payload, hlcWall(op.hlc)) : null,
        id,
      );
      db.prepare("UPDATE entity SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id);
      return;
    }
    case "decay":
      for (const table of ["memory", "entity"]) {
        db.prepare(`UPDATE ${table} SET stab = MAX(0.05, IFNULL(stab, 1) * ?) WHERE id = ?`).run(
          Math.min(1, Math.max(0, op.payload.factor)),
          op.payload.id,
        );
      }
      return;
    case "merge":
      return applyMerge(db, op, op.payload.from, op.payload.into);
    case "link.upsert":
      return applyLinkUpsert(db, op, op.payload);
    case "link.remove":
      for (const id of op.payload.ids) db.prepare("DELETE FROM link WHERE id = ?").run(id);
      return;
    case "memory.supersede":
      return applySupersede(db, op, op.payload.id, op.payload.by);
    case "entity.place":
      for (const position of op.payload.positions) {
        db.prepare("UPDATE entity SET pos_x = ?, pos_y = ? WHERE id = ?").run(
          position.x,
          position.y,
          position.id,
        );
      }
      return;
    case "forget":
      return applyForget(db, op.payload.id);
    case "use":
      return applyUse(db, op, op.payload.ids);
    case "feedback":
      return applyFeedback(db, op, op.payload);
    case "memory.compress":
      return applyCompress(db, op, op.payload.ids, op.payload.into);
    case "scope.hibernate":
      return applyHibernate(db, op, op.payload.scope, op.payload.capsule);
    case "scope.wake":
      return applyWake(db, op, op.payload.scope);
  }
};

const MATERIALIZED = [
  "memory_entity",
  "evidence",
  "episode",
  "link",
  "memory",
  "entity",
  "fts",
  "fts_trigram",
  "fts_map",
  "scope_state",
  "slot_registry",
  "domain",
];

/** Rebuilds every derived table from the op log. Embeddings are a local cache and survive. */
export const refold = (db: StorageAdapter, ops: Iterable<Op>) => {
  for (const table of MATERIALIZED) db.exec(`DELETE FROM ${table}`);
  seedStatic(db);
  for (const op of ops) applyOp(db, op);
  db.exec("DELETE FROM emb WHERE item_id NOT IN (SELECT id FROM memory WHERE state = 'active')");
};

export const rowToOp = (row: Record<string, unknown>): Op =>
  ({
    hlc: String(row.hlc),
    deviceId: String(row.device_id),
    seq: Number(row.seq),
    type: String(row.type),
    payload: JSON.parse(String(row.payload)),
  }) as Op;

/** Op types whose payload can carry an erased item's words. */
export const REDACTED_OP_TYPES = [
  "memory.assert",
  "reinforce",
  "entity.upsert",
  "scope.hibernate",
] as const;

/** Rewrites every text-bearing op for an item, so an erased statement leaves no copy behind. */
export const redactOpsFor = (db: StorageAdapter, id: string) => {
  const text = str(
    db
      .prepare(
        "SELECT json_extract(payload, '$.text') AS text FROM op WHERE type = 'memory.assert' AND json_extract(payload, '$.id') = ? LIMIT 1",
      )
      .get(id)?.text,
  );
  // Capsules quote several memories; `ids` names them, and the words catch one that does not.
  const rows = db
    .prepare(
      `SELECT hlc, type, payload FROM op WHERE type IN (${REDACTED_OP_TYPES.map((type) => `'${type}'`).join(", ")})
         AND (json_extract(payload, '$.id') = ?
           OR EXISTS (SELECT 1 FROM json_each(op.payload, '$.ids') WHERE value = ?)
           OR instr(json_extract(payload, '$.capsule'), ?) > 0)`,
    )
    .all(id, id, text);
  for (const row of rows) {
    const payload = JSON.parse(String(row.payload)) as Record<string, unknown>;
    if (typeof payload.text === "string") payload.text = ERASED_TEXT;
    if (typeof payload.name === "string") payload.name = ERASED_TEXT;
    if (typeof payload.capsule === "string") payload.capsule = ERASED_TEXT;
    if (Array.isArray(payload.aliases)) payload.aliases = [];
    if (typeof payload.episode === "object" && payload.episode !== null) {
      payload.episode = { ...(payload.episode as object), quote: undefined };
    }
    db.prepare("UPDATE op SET payload = ? WHERE hlc = ?").run(
      JSON.stringify(payload),
      String(row.hlc),
    );
  }
};

export const SELF_DEFAULT_NAME = "Me";

/** Removes a name from every op that gave it to the self entity, as erasing its memory requires. */
export const scrubSelfName = (db: StorageAdapter, name: string) => {
  const norm = normName(name);
  for (const row of db
    .prepare(
      "SELECT hlc, payload FROM op WHERE type = 'entity.upsert' AND json_extract(payload, '$.id') = ?",
    )
    .all(SELF_ENTITY_ID)) {
    const payload = JSON.parse(String(row.payload)) as Record<string, unknown>;
    if (typeof payload.name === "string" && normName(payload.name) === norm) {
      payload.name = SELF_DEFAULT_NAME;
    }
    if (Array.isArray(payload.aliases)) {
      payload.aliases = payload.aliases.filter((alias) => normName(String(alias)) !== norm);
    }
    db.prepare("UPDATE op SET payload = ? WHERE hlc = ?").run(
      JSON.stringify(payload),
      String(row.hlc),
    );
  }
};
