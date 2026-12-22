import type { MemoryKind } from "./ops.ts";
import { DAY_MS, truth, truthHalfLife, weight, weightTier, type WeightTier } from "./plasticity.ts";
import { num, str, type SqlRow, type StorageAdapter } from "./storage.ts";

export type MemoryState = "active" | "superseded" | "archived";

export interface EntityRef {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly etype?: string | undefined;
}

export interface MemoryView {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly subject: { readonly id: string; readonly name: string } | null;
  readonly predicate: string | null;
  readonly object: { readonly id: string; readonly name: string } | null;
  readonly slot: string | null;
  readonly ctxKey: string;
  readonly scope: string;
  readonly state: MemoryState;
  readonly origin: string;
  readonly pinned: boolean;
  readonly sensitivity: number;
  readonly importance: number;
  readonly stability: number;
  readonly lastAt: number;
  readonly validFrom: number;
  readonly validTo: number | null;
  readonly supersededBy: string | null;
  readonly reinforcements: number;
  readonly weight: number;
  readonly tier: WeightTier;
  readonly entities: ReadonlyArray<EntityRef>;
  // The core always sets these; a host still on the v2 wire contract omits them.
  /** Truth V in [0, 1], which only evidence renews. Being recalled does not. */
  readonly truth?: number | undefined;
  readonly disputed?: boolean | undefined;
  readonly confirmedAt?: number | null | undefined;
  readonly evidenceAt?: number | undefined;
  /** When an agent's pin lapses. The memory stays. */
  readonly expiresAt?: number | null | undefined;
  readonly reviewAt?: number | null | undefined;
  /** 0 as stated, 1 for an insight compressed from other memories. */
  readonly gen?: number | undefined;
  readonly compressedInto?: string | null | undefined;
}

export const MEMORY_COLUMNS = `m.id, m.kind, m.text, m.subject_id, m.predicate, m.object_id, m.slot, m.ctx_key, m.scope,
  m.valid_from, m.valid_to, m.superseded_by, m.origin, m.sensitivity, m.importance, m.stab, m.last_at, m.n,
  m.pinned, m.state, m.confirmed_at, m.evidence_at, m.expires_at, m.review_at, m.disputed, m.gen, m.compressed_into,
  s.name AS subject_name, o.name AS object_name`;

export const MEMORY_FROM = `memory m LEFT JOIN entity s ON s.id = m.subject_id LEFT JOIN entity o ON o.id = m.object_id`;

export const entitiesOf = (db: StorageAdapter, memoryId: string): ReadonlyArray<EntityRef> =>
  db
    .prepare(
      `SELECT e.id, e.name, e.etype, me.role FROM memory_entity me JOIN entity e ON e.id = me.entity_id
       WHERE me.memory_id = ? ORDER BY CASE me.role WHEN 'subject' THEN 0 WHEN 'object' THEN 1 ELSE 2 END, e.name`,
    )
    .all(memoryId)
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      role: String(row.role),
      etype: String(row.etype),
    }));

/** The columns `memoryWeight` reads. */
export const WEIGHT_COLUMNS =
  "kind, slot, pinned, origin, importance, stab, last_at, valid_from, evidence_at";

/** Weight and tier of a `memory` row at `now`; every view of a memory uses this. */
export const memoryWeight = (row: SqlRow, now: number) => {
  const pinned = num(row.pinned) === 1;
  const origin = String(row.origin);
  const importance = num(row.importance) ?? 0.5;
  const stability = num(row.stab) ?? 1;
  const lastAt = num(row.last_at) ?? num(row.valid_from) ?? now;
  const evidenceAt = num(row.evidence_at) ?? num(row.valid_from) ?? lastAt;
  const v = truth(
    (now - evidenceAt) / DAY_MS,
    truthHalfLife(String(row.kind) as MemoryKind, str(row.slot)),
  );
  const w = weight({ pinned, origin, importance, stab: stability, lastAt, truth: v }, now);
  return {
    pinned,
    origin,
    importance,
    stability,
    lastAt,
    evidenceAt,
    truth: v,
    weight: w,
    tier: weightTier(w, pinned),
  };
};

/** Pins that count: past this, only the strongest ones reach the primer. */
export const MAX_PINS = 12;

/** Active pinned memories, strongest first, ranked by what each would weigh unpinned. */
export const rankedPins = (db: StorageAdapter, now: number): ReadonlyArray<string> =>
  db
    .prepare(`SELECT id, ${WEIGHT_COLUMNS} FROM memory WHERE state = 'active' AND pinned = 1`)
    .all()
    .map((row) => ({
      id: String(row.id),
      strength: memoryWeight({ ...row, pinned: 0 }, now).weight,
    }))
    .sort((a, b) => b.strength - a.strength || (a.id < b.id ? -1 : 1))
    .map((pin) => pin.id);

export const toMemoryView = (db: StorageAdapter, row: SqlRow, now: number): MemoryView => {
  const {
    pinned,
    origin,
    importance,
    stability,
    lastAt,
    evidenceAt,
    truth: v,
    weight: w,
    tier,
  } = memoryWeight(row, now);
  const subjectId = str(row.subject_id);
  const objectId = str(row.object_id);
  return {
    id: String(row.id),
    kind: String(row.kind) as MemoryKind,
    text: String(row.text),
    subject:
      subjectId === null ? null : { id: subjectId, name: str(row.subject_name) ?? subjectId },
    predicate: str(row.predicate),
    object: objectId === null ? null : { id: objectId, name: str(row.object_name) ?? objectId },
    slot: str(row.slot),
    ctxKey: str(row.ctx_key) ?? "default",
    scope: String(row.scope),
    state: String(row.state) as MemoryState,
    origin,
    pinned,
    sensitivity: num(row.sensitivity) ?? 0,
    importance,
    stability,
    lastAt,
    validFrom: num(row.valid_from) ?? lastAt,
    validTo: num(row.valid_to),
    supersededBy: str(row.superseded_by),
    reinforcements: num(row.n) ?? 1,
    weight: w,
    tier,
    entities: entitiesOf(db, String(row.id)),
    truth: v,
    disputed: num(row.disputed) === 1,
    confirmedAt: num(row.confirmed_at),
    evidenceAt,
    expiresAt: num(row.expires_at),
    reviewAt: num(row.review_at),
    gen: num(row.gen) ?? 0,
    compressedInto: str(row.compressed_into),
  };
};

export const loadMemory = (db: StorageAdapter, id: string, now: number): MemoryView | undefined => {
  const row = db.prepare(`SELECT ${MEMORY_COLUMNS} FROM ${MEMORY_FROM} WHERE m.id = ?`).get(id);
  return row === undefined ? undefined : toMemoryView(db, row, now);
};

const KIND_TAG: Record<MemoryKind, string> = {
  relation: "rel",
  preference: "pref",
  fact: "fact",
  rule: "rule",
  procedure: "proc",
  decision: "decision",
  insight: "insight",
};

/** Ultra-compact one-liner for prompts: `[pref] …`, `[rel] A —pred→ B`. */
export const memoryLine = (memory: MemoryView): string => {
  const text = memory.text.replace(/\s+/g, " ").trim();
  const flag = memory.disputed === true ? " (disputed)" : "";
  if (
    memory.kind === "relation" &&
    memory.subject !== null &&
    memory.object !== null &&
    memory.predicate !== null
  ) {
    // oxlint-disable-next-line t3code/no-em-dash-copy -- model-facing relation notation, not UI copy
    return `[rel] ${memory.subject.name} —${memory.predicate}→ ${memory.object.name}${flag}`;
  }
  return `[${KIND_TAG[memory.kind] ?? memory.kind}] ${text}${flag}`;
};

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4) + 1;

const WORD = /[\p{L}\p{N}][\p{L}\p{N}_.+#-]*/gu;
const STOPWORDS = new Set(
  "a an and are as at be but by do does for from has have how i in is it its me my of on or our so that the their them then there these they this to us was we what when where which who why will with you your".split(
    " ",
  ),
);

export const tokenize = (text: string): ReadonlyArray<string> =>
  (text.toLowerCase().match(WORD) ?? [])
    .map((token) => token.replace(/[.+#-]+$/u, ""))
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));

export const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const value of a) if (b.has(value)) shared += 1;
  return shared / (a.size + b.size - shared);
};

export const trigrams = (text: string): ReadonlySet<string> => {
  const normalized = ` ${text.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= normalized.length; index += 1) {
    grams.add(normalized.slice(index, index + 3));
  }
  return grams;
};

/** Whether a lowercase phrase appears as whole words. */
export const containsPhrase = (text: string, phrase: string): boolean =>
  new RegExp(`[^a-z0-9]${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^a-z0-9]`).test(
    ` ${text.toLowerCase()} `,
  );
