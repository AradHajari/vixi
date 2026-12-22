/** Read models for the map and the Activity view. Pure reads over the materialized tables. */
import type {
  GraphEntity,
  GraphLink,
  GraphMemory,
  GraphSnapshot,
  GraphSnapshotOptions,
  MemoryActivityEntry,
} from "./graph.ts";
import { hlcWall } from "./hlc.ts";
import { rowToOp, type FeedbackVerdict, type MemoryKind, type Op } from "./ops.ts";
import { QUALITY } from "./plasticity.ts";
import { SELF_ENTITY_ID } from "./schema.ts";
import { num, str, type SqlRow, type StorageAdapter } from "./storage.ts";
import { WEIGHT_COLUMNS, memoryWeight, type MemoryState } from "./views.ts";

const toLink = (row: SqlRow): GraphLink => ({
  id: String(row.id),
  from: String(row.src),
  to: String(row.dst),
  type: String(row.type),
  predicate: str(row.predicate),
  weight: num(row.w_cache) ?? 0,
});

export const LINK_COLUMNS = "id, src, dst, type, predicate, w_cache";

export const loadLink = (db: StorageAdapter, id: string): GraphLink | undefined => {
  const row = db.prepare(`SELECT ${LINK_COLUMNS} FROM link WHERE id = ?`).get(id);
  return row === undefined ? undefined : toLink(row);
};

export const graphSnapshot = (
  db: StorageAdapter,
  now: number,
  revision: number,
  options: GraphSnapshotOptions = {},
): GraphSnapshot => {
  const entityIds = new Map<string, Array<string>>();
  for (const row of db
    .prepare(
      `SELECT me.memory_id, me.entity_id FROM memory_entity me JOIN entity e ON e.id = me.entity_id
       ORDER BY me.memory_id, CASE me.role WHEN 'subject' THEN 0 WHEN 'object' THEN 1 ELSE 2 END, e.name`,
    )
    .all()) {
    const memoryId = String(row.memory_id);
    const list = entityIds.get(memoryId) ?? [];
    list.push(String(row.entity_id));
    entityIds.set(memoryId, list);
  }

  const mass = new Map<string, number>();
  const mentioned = new Set<string>();
  const memories: Array<GraphMemory> = db
    .prepare(
      `SELECT id, text, state, scope, valid_to, retracted_hlc, compressed_into, disputed, expires_at,
         review_at, gen, ${WEIGHT_COLUMNS}
       FROM memory ${options.history === true ? "" : "WHERE state = 'active'"} ORDER BY id`,
    )
    .all()
    .map((row) => {
      const id = String(row.id);
      const { weight, tier, pinned, lastAt, truth } = memoryWeight(row, now);
      const state = String(row.state) as MemoryState;
      const ids = entityIds.get(id) ?? [];
      const retractedHlc = str(row.retracted_hlc);
      for (const entityId of ids) mentioned.add(entityId);
      if (state === "active") {
        for (const entityId of ids) mass.set(entityId, (mass.get(entityId) ?? 0) + weight);
      }
      return {
        id,
        kind: String(row.kind) as MemoryKind,
        text: String(row.text),
        state,
        scope: String(row.scope),
        weight,
        tier,
        pinned,
        validFrom: num(row.valid_from) ?? lastAt,
        validTo: num(row.valid_to),
        retractedAt: retractedHlc === null ? null : hlcWall(retractedHlc),
        compressedInto: str(row.compressed_into),
        disputed: num(row.disputed) === 1,
        expiresAt: num(row.expires_at),
        reviewAt: num(row.review_at),
        gen: num(row.gen) ?? 0,
        truth,
        entityIds: ids,
      };
    });

  const memoryIds = new Set(memories.map((memory) => memory.id));
  const allLinks = db.prepare(`SELECT ${LINK_COLUMNS} FROM link ORDER BY id`).all().map(toLink);
  const related = new Set(
    allLinks.flatMap((link) => (link.type === "REL" ? [link.from, link.to] : [])),
  );
  // Nothing appears until something was said about it: no seeded self node, no leftover orphans.
  const entities: Array<GraphEntity> = db
    .prepare(
      `SELECT e.id, e.name, e.etype, e.parent_id, e.pinned, e.created_hlc,
         IFNULL(e.pos_x, l.x) AS x, IFNULL(e.pos_y, l.y) AS y
       FROM entity e LEFT JOIN layout l ON l.entity_id = e.id WHERE e.state = 'active' ORDER BY e.id`,
    )
    .all()
    .filter((row) => {
      const id = String(row.id);
      if (mentioned.has(id)) return true;
      return id !== SELF_ENTITY_ID && (related.has(id) || num(row.pinned) === 1);
    })
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      etype: String(row.etype),
      domainId: null,
      parentId: str(row.parent_id),
      x: num(row.x),
      y: num(row.y),
      mass: mass.get(String(row.id)) ?? 0,
      createdAt: hlcWall(str(row.created_hlc) ?? ""),
    }));

  const present = new Set([...memoryIds, ...entities.map((entity) => entity.id)]);
  const links = allLinks.filter((link) => present.has(link.from) && present.has(link.to));
  return { revision, domains: [], entities, links, memories };
};

const clip = (text: string, max = 60) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/**
 * Labels come from the materialized tables, never from op payloads, so an erased memory (row
 * deleted, payload redacted or not yet redacted on this device) never shows its text.
 */
const labelOf = (db: StorageAdapter, id: string): string => {
  const memory = str(db.prepare("SELECT text FROM memory WHERE id = ?").get(id)?.text);
  if (memory !== null) return `“${clip(memory)}”`;
  const entity = str(db.prepare("SELECT name FROM entity WHERE id = ?").get(id)?.name);
  return entity === null ? "an erased item" : clip(entity, 40);
};

const isMemory = (db: StorageAdapter, id: string) =>
  db.prepare("SELECT 1 FROM memory WHERE id = ?").get(id) !== undefined;

const FEEDBACK_LABEL: Record<FeedbackVerdict, string> = {
  confirm: "Confirmed",
  dismiss: "Dismissed",
  override: "Disputed",
};

const summarize = (db: StorageAdapter, op: Op): { summary: string; memoryId: string | null } => {
  switch (op.type) {
    case "memory.assert":
      return {
        memoryId: op.payload.id,
        summary: isMemory(db, op.payload.id)
          ? `${op.payload.supersedes === undefined ? "Remembered" : "Corrected to"} ${labelOf(db, op.payload.id)}`
          : "Remembered an erased item",
      };
    case "memory.retract":
      return {
        memoryId: op.payload.id,
        summary: `${op.payload.mode === "archive" ? "Archived" : "Restored"} ${labelOf(db, op.payload.id)}`,
      };
    case "memory.supersede":
      return {
        memoryId: op.payload.id,
        summary: `Superseded ${labelOf(db, op.payload.id)} by ${labelOf(db, op.payload.by)}`,
      };
    case "reinforce":
      return {
        memoryId: isMemory(db, op.payload.id) ? op.payload.id : null,
        summary: `${op.payload.q === QUALITY.recalledUsed ? "Recalled" : "Reinforced"} ${labelOf(db, op.payload.id)}`,
      };
    case "pin":
      return {
        memoryId: isMemory(db, op.payload.id) ? op.payload.id : null,
        summary: `${op.payload.pinned ? "Pinned" : "Unpinned"} ${labelOf(db, op.payload.id)}`,
      };
    case "decay":
      return {
        memoryId: isMemory(db, op.payload.id) ? op.payload.id : null,
        summary: `Weakened ${labelOf(db, op.payload.id)}`,
      };
    case "forget":
      return { memoryId: op.payload.id, summary: "Erased a memory" };
    case "merge":
      return {
        memoryId: null,
        summary: `Merged ${labelOf(db, op.payload.from)} into ${labelOf(db, op.payload.into)}`,
      };
    case "link.upsert": {
      const from = labelOf(db, op.payload.src);
      const to = labelOf(db, op.payload.dst);
      return {
        memoryId: null,
        summary:
          op.payload.type === "ASSOC"
            ? `Associated ${from} ↔ ${to}`
            : `Linked ${from} → ${to} (${op.payload.predicate ?? op.payload.type.toLowerCase()})`,
      };
    }
    case "link.remove":
      return {
        memoryId: null,
        summary: `Removed ${op.payload.ids.length} ${op.payload.ids.length === 1 ? "link" : "links"}`,
      };
    case "entity.upsert":
      return { memoryId: null, summary: `Noted ${clip(op.payload.name, 40)}` };
    case "entity.place":
      return {
        memoryId: null,
        summary: `Arranged ${op.payload.positions.length} ${op.payload.positions.length === 1 ? "entity" : "entities"}`,
      };
    case "use":
      return {
        memoryId: null,
        summary: `Recalled ${op.payload.ids.length} ${op.payload.ids.length === 1 ? "memory" : "memories"}`,
      };
    case "feedback":
      return {
        memoryId: op.payload.id,
        summary: `${FEEDBACK_LABEL[op.payload.verdict]} ${labelOf(db, op.payload.id)}`,
      };
    case "memory.compress":
      return {
        memoryId: op.payload.into,
        summary: `Compressed ${op.payload.ids.length} memories into ${labelOf(db, op.payload.into)}`,
      };
    case "scope.hibernate":
      return { memoryId: null, summary: `Hibernated ${op.payload.scope}` };
    case "scope.wake":
      return { memoryId: null, summary: `Woke ${op.payload.scope}` };
  }
};

/** Newest first. Page with the last entry's `hlc` as `beforeHlc`. */
export const activityLog = (
  db: StorageAdapter,
  limit: number,
  beforeHlc?: string,
): ReadonlyArray<MemoryActivityEntry> =>
  db
    .prepare(
      // Entity upserts (and the forgets that follow an erase) ride along with their memory.
      `SELECT hlc, device_id, seq, type, payload FROM op WHERE type != 'entity.upsert'
       AND NOT (type = 'forget' AND json_extract(payload, '$.id') IN
         (SELECT json_extract(payload, '$.id') FROM op WHERE type = 'entity.upsert'))
       ${beforeHlc === undefined ? "" : "AND hlc < ?"} ORDER BY hlc DESC LIMIT ?`,
    )
    .all(...(beforeHlc === undefined ? [] : [beforeHlc]), Math.max(0, Math.floor(limit)))
    .map((row) => {
      const op = rowToOp(row);
      return {
        hlc: op.hlc,
        at: hlcWall(op.hlc),
        type: op.type,
        deviceId: op.deviceId,
        ...summarize(db, op),
      };
    });
