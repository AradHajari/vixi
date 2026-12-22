import { isFirstPerson, selfNameIn, spotEntities } from "./entities.ts";
import {
  planArchive,
  planAssocPrune,
  planContradictions,
  planDistillation,
  planEntityMerges,
  type ConsolidationPlan,
  type ConsolidationReport,
} from "./consolidate.ts";
import { quantize, toBlob } from "./embed.ts";
import type {
  EntityPosition,
  GraphLink,
  GraphSnapshot,
  GraphSnapshotOptions,
  MemoryActivityEntry,
} from "./graph.ts";
import { encodeHlc, hlcWall, parseHlc, receiveHlc, tickHlc, type HlcState } from "./hlc.ts";
import { randomDeviceId, ulid } from "./ids.ts";
import {
  ERASED_TEXT,
  MEMORY_KINDS,
  SELF_DEFAULT_NAME,
  applyOp,
  normName,
  redactOpsFor,
  refold,
  resolveEntity,
  rowToOp,
  scrubSelfName,
  seedStatic,
  type EpisodeInput,
  type MemoryKind,
  type Op,
  type OpPayload,
} from "./ops.ts";
import {
  DAY_MS,
  IMPORTANCE,
  QUALITY,
  initialStability,
  reinforceStability,
  retrievability,
  weight,
  type WeightTier,
} from "./plasticity.ts";
import { buildPrimer, type Primer } from "./primer.ts";
import { recall, type RecallResult } from "./retrieval.ts";
import { SCHEMA_SQL, SCHEMA_VERSION, SEED_SLOTS, SELF_ENTITY_ID, migrateSchema } from "./schema.ts";
import {
  PERSONAL_SCOPE,
  resolveScope,
  scopeChain,
  scopeFactor,
  type ScopeChain,
  type ScopeContext,
} from "./scope.ts";
import { containsSecret } from "./scrub.ts";
import { activityLog, graphSnapshot, loadLink } from "./snapshot.ts";
import { num, str, transaction, type StorageAdapter } from "./storage.ts";
import {
  MEMORY_COLUMNS,
  MEMORY_FROM,
  loadMemory,
  tokenize,
  toMemoryView,
  trigrams,
  jaccard,
  type MemoryState,
  type MemoryView,
} from "./views.ts";

export const MAX_MEMORY_TEXT = 300;
export const MAX_PREDICATE_LENGTH = 40;
/** Hebbian pairs grow quadratically, so only the first few memories used together associate. */
export const HEBBIAN_MAX_IDS = 8;
const CONSOLIDATE_LEASE_KEY = "consolidate_lease";
const CONSOLIDATE_LEASE_MS = 5 * 60_000;
export const PRIMER_STAGED_KEY = "primer_staged";
/** Trigram Jaccard at which a new statement counts as one already known (FTS-only novelty gate). */
const NOVELTY_JACCARD = 0.8;

export type MemoryOrigin = "user" | "agent" | "extractor" | "import";

export interface Provenance {
  readonly sourceKind: "mcp" | "ui" | "import" | "capture";
  readonly threadId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly provider?: string | undefined;
  readonly quote?: string | undefined;
}

export interface RememberInput {
  readonly statement: string;
  readonly origin: MemoryOrigin;
  readonly kind?: MemoryKind | undefined;
  /** Entity names this is about; unknown names become topic entities. */
  readonly about?: ReadonlyArray<string> | undefined;
  /** `thread | repo | project | personal | global` or a full scope id. */
  readonly scope?: string | undefined;
  readonly pin?: boolean | undefined;
  readonly sensitivity?: number | undefined;
  readonly importance?: number | undefined;
  readonly slot?: string | undefined;
  readonly subject?: string | undefined;
  readonly predicate?: string | undefined;
  readonly object?: string | undefined;
}

export interface RememberResult {
  readonly status: "created" | "reinforced" | "superseded";
  readonly memory: MemoryView;
  readonly superseded: ReadonlyArray<MemoryView>;
}

export class MemoryInputError extends Error {
  readonly reason: "too_long" | "empty" | "secret" | "not_found" | "ambiguous" | "invalid";
  constructor(reason: MemoryInputError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface ListFilter {
  readonly query?: string | undefined;
  readonly scope?: string | undefined;
  readonly kinds?: ReadonlyArray<MemoryKind> | undefined;
  readonly states?: ReadonlyArray<MemoryState> | undefined;
  readonly tiers?: ReadonlyArray<WeightTier> | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface Episode {
  readonly id: string;
  readonly role: string;
  readonly sourceKind: string;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly provider: string | null;
  readonly at: number;
  readonly quote: string | null;
}

export interface ItemActivity {
  readonly hlc: string;
  readonly at: number;
  readonly type: Op["type"];
  readonly deviceId: string;
  readonly detail: string;
}

export interface MemoryDetail {
  readonly memory: MemoryView;
  readonly history: ReadonlyArray<MemoryView>;
  readonly episodes: ReadonlyArray<Episode>;
  readonly activity: ReadonlyArray<ItemActivity>;
  readonly weightSeries: ReadonlyArray<{ readonly at: number; readonly weight: number }>;
}

export interface RecallRequest {
  readonly query: string;
  readonly context: ScopeContext;
  readonly budget?: number | undefined;
  readonly maxSensitivity?: number | undefined;
  readonly aroundEntityId?: string | undefined;
  readonly exclude?: ReadonlySet<string> | undefined;
  readonly whyNot?: string | undefined;
  /** Query embedding from the same model as the stored vectors; adds a vector seed list. */
  readonly queryVector?: Float32Array | undefined;
  readonly embModel?: string | undefined;
}

export interface MemoryStats {
  readonly deviceId: string;
  readonly ops: number;
  readonly entities: number;
  readonly byState: Readonly<Record<MemoryState, number>>;
  readonly byTier: Readonly<Record<WeightTier, number>>;
}

const ETYPE_DOMAIN: Record<string, string> = {
  person: "people",
  repo: "work",
  project: "work",
  module: "work",
  org: "work",
  tool: "tools",
  device: "tools",
  place: "life",
  topic: "knowledge",
};

const inferKind = (text: string): MemoryKind => {
  const lower = text.toLowerCase();
  if (/\b(prefers?|likes?|wants?|favou?rite|rather)\b/.test(lower)) return "preference";
  if (/^(always|never|don't|do not|must|should)\b|\b(must|never|always)\b/.test(lower)) {
    return "rule";
  }
  if (/\b(decided|chose|agreed|we will|going with)\b/.test(lower)) return "decision";
  if (/^(to |how to )|\b(run|step \d|then run)\b/.test(lower)) return "procedure";
  return "fact";
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (text: string, phrase: string) =>
  new RegExp(`[^a-z0-9]${escapeRegExp(phrase)}[^a-z0-9]`).test(` ${text.toLowerCase()} `);

// "prefer npm" and "prefer pnpm" look alike to trigrams but contradict, so they never merge.
const slotValues = (text: string) =>
  SEED_SLOTS.flatMap((slot) => slot.examples.filter((example) => mentions(text, example)))
    .sort()
    .join("|");

export class MemoryStore {
  readonly db: StorageAdapter;
  readonly deviceId: string;
  readonly #clock: () => number;

  private constructor(db: StorageAdapter, deviceId: string, clock: () => number) {
    this.db = db;
    this.deviceId = deviceId;
    this.#clock = clock;
  }

  static open(options: {
    readonly storage: StorageAdapter;
    readonly deviceId?: string | undefined;
    readonly clock?: (() => number) | undefined;
  }): MemoryStore {
    const db = options.storage;
    db.exec(SCHEMA_SQL);
    const deviceId = transaction(db, () => {
      migrateSchema(db);
      seedStatic(db);
      const stored = str(
        db.prepare("SELECT value FROM kv_meta WHERE key = 'device_id'").get()?.value,
      );
      const id = options.deviceId ?? stored ?? randomDeviceId();
      db.prepare(
        "INSERT INTO kv_meta (key, value) VALUES ('device_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(id);
      db.prepare(
        "INSERT INTO kv_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(SCHEMA_VERSION));
      return id;
    });
    return new MemoryStore(db, deviceId, options.clock ?? Date.now);
  }

  now(): number {
    return this.#clock();
  }

  close() {
    this.db.close();
  }

  #meta(key: string): string | null {
    return str(this.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(key)?.value);
  }

  #setMeta(key: string, value: string) {
    this.db
      .prepare(
        "INSERT INTO kv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  #hlcState(): HlcState {
    const raw = this.#meta("hlc");
    if (raw === null) return { wall: 0, counter: 0 };
    const parsed = parseHlc(raw);
    return { wall: parsed.wall, counter: parsed.counter };
  }

  #emit(payloads: ReadonlyArray<OpPayload>): ReadonlyArray<Op> {
    return payloads.length === 0 ? [] : this.#emitIn(() => payloads);
  }

  /**
   * Appends local ops and applies them. `build` runs inside the write transaction, so decisions
   * that read the tables (coalescing, consolidation plans) hold against other processes too.
   */
  #emitIn(build: () => ReadonlyArray<OpPayload>): ReadonlyArray<Op> {
    return transaction(this.db, () => {
      const payloads = build();
      if (payloads.length === 0) return [];
      let state = this.#hlcState();
      let seq = Number(this.#meta("seq") ?? "0");
      const ops: Array<Op> = [];
      for (const payload of payloads) {
        state = tickHlc(state, this.now());
        seq += 1;
        const op = {
          ...payload,
          hlc: encodeHlc(state, this.deviceId),
          deviceId: this.deviceId,
          seq,
        } as Op;
        this.db
          .prepare("INSERT INTO op (hlc, device_id, seq, type, payload) VALUES (?, ?, ?, ?, ?)")
          .run(op.hlc, op.deviceId, op.seq, op.type, JSON.stringify(op.payload));
        applyOp(this.db, op);
        ops.push(op);
      }
      const last = ops[ops.length - 1]!.hlc;
      this.#setMeta("hlc", last);
      this.#setMeta("seq", String(seq));
      if ((this.#meta("applied_hlc") ?? "") < last) this.#setMeta("applied_hlc", last);
      return ops;
    });
  }

  /** Every op, oldest first. */
  ops(sinceHlc?: string): ReadonlyArray<Op> {
    return this.db
      .prepare("SELECT hlc, device_id, seq, type, payload FROM op WHERE hlc > ? ORDER BY hlc")
      .all(sinceHlc ?? "")
      .map(rowToOp);
  }

  opCount(): number {
    return num(this.db.prepare("SELECT COUNT(*) AS n FROM op").get()?.n) ?? 0;
  }

  /**
   * Merges ops from other devices. Ops that land behind what was already applied trigger a
   * refold, so the result never depends on arrival order.
   */
  ingest(ops: ReadonlyArray<Op>): { readonly added: number; readonly refolded: boolean } {
    return transaction(this.db, () => {
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO op (hlc, device_id, seq, type, payload) VALUES (?, ?, ?, ?, ?)",
      );
      const added: Array<Op> = [];
      for (const op of ops) {
        const result = insert.run(op.hlc, op.deviceId, op.seq, op.type, JSON.stringify(op.payload));
        if (Number(result.changes) > 0) added.push(op);
      }
      if (added.length === 0) return { added: 0, refolded: false };
      this.#redactErased(added);
      added.sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0));
      let state = this.#hlcState();
      for (const op of added) {
        const remote = parseHlc(op.hlc);
        state = receiveHlc(state, remote, this.now());
      }
      this.#setMeta("hlc", encodeHlc(state, this.deviceId));
      const applied = this.#meta("applied_hlc") ?? "";
      const refolded = added[0]!.hlc < applied;
      if (refolded) {
        refold(this.db, this.ops());
      } else {
        for (const op of added) applyOp(this.db, op);
      }
      const newest = added[added.length - 1]!.hlc;
      if (applied < newest) this.#setMeta("applied_hlc", newest);
      return { added: added.length, refolded };
    });
  }

  /** A remote erase scrubs this device's copies too, whichever op arrived first. */
  #redactErased(added: ReadonlyArray<Op>) {
    const forgotten = this.db.prepare(
      "SELECT 1 FROM op WHERE type = 'forget' AND json_extract(payload, '$.id') = ? LIMIT 1",
    );
    const ids = new Set<string>();
    for (const op of added) {
      if (op.type === "forget") ids.add(op.payload.id);
      else if (
        (op.type === "memory.assert" || op.type === "reinforce" || op.type === "entity.upsert") &&
        forgotten.get(op.payload.id) !== undefined
      ) {
        ids.add(op.payload.id);
      }
    }
    for (const id of ids) {
      this.#scrubSelfNameOf(id);
      redactOpsFor(this.db, id);
    }
  }

  /** If this memory named the user, strips that name from the self entity's ops; returns it. */
  #scrubSelfNameOf(memoryId: string): string | undefined {
    const text = str(
      this.db
        .prepare(
          "SELECT json_extract(payload, '$.text') AS text FROM op WHERE type = 'memory.assert' AND json_extract(payload, '$.id') = ? ORDER BY hlc DESC LIMIT 1",
        )
        .get(memoryId)?.text,
    );
    const name = text === null ? undefined : selfNameIn(text);
    if (name !== undefined) scrubSelfName(this.db, name);
    return name;
  }

  #selfAliases(): { readonly name: string; readonly aliases: ReadonlyArray<string> } {
    const row = this.db
      .prepare("SELECT name, aliases FROM entity WHERE id = ?")
      .get(SELF_ENTITY_ID);
    let aliases: Array<string> = [];
    try {
      const parsed: unknown = JSON.parse(str(row?.aliases) ?? "[]");
      if (Array.isArray(parsed)) aliases = parsed.map(String);
    } catch {}
    return { name: str(row?.name) ?? SELF_DEFAULT_NAME, aliases };
  }

  /**
   * "My name is Sam" names the self entity rather than a new person: the name becomes an alias,
   * and the display name while it is still the default. Aliases replace on upsert, so this
   * carries the whole list.
   */
  #selfNameOp(name: string): OpPayload | undefined {
    const current = this.#selfAliases();
    const norm = normName(name);
    const rename = normName(current.name) === normName(SELF_DEFAULT_NAME);
    const known = current.aliases.some((alias) => normName(alias) === norm);
    if (known && !rename) return undefined;
    const aliases = known ? [...current.aliases] : [...current.aliases, name];
    if (rename && !aliases.some((alias) => normName(alias) === normName(SELF_DEFAULT_NAME))) {
      aliases.push(SELF_DEFAULT_NAME);
    }
    return {
      type: "entity.upsert",
      payload: {
        id: SELF_ENTITY_ID,
        name: rename ? name : current.name,
        etype: "person",
        scope: PERSONAL_SCOPE,
        domainId: "identity",
        aliases,
      },
    };
  }

  /** Increments whenever another connection (process) commits to the database file. */
  dataVersion(): number {
    return num(this.db.prepare("PRAGMA data_version").get()?.data_version) ?? 0;
  }

  /** Highest seq (and its HLC) held for every device, for sync. */
  deviceHeads(): ReadonlyArray<{
    readonly deviceId: string;
    readonly seq: number;
    readonly hlc: string;
  }> {
    return this.db
      .prepare(
        "SELECT device_id, MAX(seq) AS seq, hlc FROM op GROUP BY device_id ORDER BY device_id",
      )
      .all()
      .map((row) => ({
        deviceId: String(row.device_id),
        seq: num(row.seq) ?? 0,
        hlc: String(row.hlc),
      }));
  }

  /** One device's ops after `afterSeq`, in seq order. Seq is the authoring device's, kept on ingest. */
  opsByDevice(deviceId: string, afterSeq: number, limit = 10_000): ReadonlyArray<Op> {
    return this.db
      .prepare(
        "SELECT hlc, device_id, seq, type, payload FROM op WHERE device_id = ? AND seq > ? ORDER BY seq LIMIT ?",
      )
      .all(deviceId, afterSeq, Math.max(0, Math.floor(limit)))
      .map(rowToOp);
  }

  /** Recomputes every derived table from the op log. */
  rebuild() {
    transaction(this.db, () => refold(this.db, this.ops()));
  }

  #findEntity(name: string): string | undefined {
    const norm = normName(name);
    const exact = this.db
      .prepare("SELECT id FROM entity WHERE state = 'active' AND norm_name = ? ORDER BY id LIMIT 1")
      .get(norm);
    if (exact !== undefined) return String(exact.id);
    for (const row of this.db
      .prepare("SELECT id, aliases FROM entity WHERE state = 'active' AND aliases LIKE ?")
      .all(`%${norm.replaceAll("%", "")}%`)) {
      try {
        const aliases = JSON.parse(String(row.aliases)) as Array<string>;
        if (aliases.some((alias) => normName(alias) === norm)) return String(row.id);
      } catch {}
    }
    return undefined;
  }

  /** Finds or creates an entity, returning its id and any op needed to create it. */
  #entityOps(
    name: string,
    etype: string,
    scope: string,
  ): { readonly id: string; readonly ops: ReadonlyArray<OpPayload> } {
    const existing = this.#findEntity(name);
    if (existing !== undefined) return { id: existing, ops: [] };
    const id = ulid(this.now());
    return {
      id,
      ops: [
        {
          type: "entity.upsert",
          payload: {
            id,
            name: name.trim(),
            etype,
            scope,
            domainId: ETYPE_DOMAIN[etype] ?? "knowledge",
          },
        },
      ],
    };
  }

  #repoEntityOps(chain: ScopeChain) {
    if (chain.repo === undefined) return undefined;
    const existing = this.db
      .prepare(
        "SELECT id FROM entity WHERE etype = 'repo' AND scope = ? AND state = 'active' ORDER BY id LIMIT 1",
      )
      .get(chain.repo);
    if (existing !== undefined)
      return { id: String(existing.id), ops: [] as ReadonlyArray<OpPayload> };
    const name = chain.repo.slice("repo:".length).split("/").pop() ?? chain.repo;
    const id = ulid(this.now());
    return {
      id,
      ops: [
        {
          type: "entity.upsert" as const,
          payload: {
            id,
            name,
            etype: "repo",
            scope: chain.repo,
            domainId: "work",
            aliases: [chain.repo.slice(5)],
          },
        },
      ],
    };
  }

  upsertEntity(input: {
    readonly name: string;
    readonly etype: string;
    readonly scope?: string | undefined;
    readonly aliases?: ReadonlyArray<string> | undefined;
    readonly parentId?: string | undefined;
  }): string {
    const id = this.#findEntity(input.name) ?? ulid(this.now());
    this.#emit([
      {
        type: "entity.upsert",
        payload: {
          id,
          name: input.name.trim(),
          etype: input.etype,
          scope: input.scope ?? PERSONAL_SCOPE,
          domainId: ETYPE_DOMAIN[input.etype] ?? "knowledge",
          aliases: input.aliases,
          parentId: input.parentId,
        },
      },
    ]);
    return id;
  }

  #resolveSlot(kind: MemoryKind, text: string): string | undefined {
    if (kind !== "preference" && kind !== "fact" && kind !== "relation") return undefined;
    const matches = SEED_SLOTS.filter(
      (slot) =>
        (kind === "preference"
          ? slot.key.startsWith("preference.")
          : !slot.key.startsWith("preference.")) &&
        slot.examples.some((example) => mentions(text, example)),
    );
    return matches.length === 1 ? matches[0]!.key : undefined;
  }

  #episode(provenance: Provenance | undefined, quote?: string): EpisodeInput | undefined {
    if (provenance === undefined) return undefined;
    return {
      sourceKind: provenance.sourceKind,
      threadId: provenance.threadId,
      turnId: provenance.turnId,
      provider: provenance.provider,
      quote: (provenance.quote ?? quote)?.slice(0, 200),
    };
  }

  #quality(origin: MemoryOrigin): number {
    return origin === "user"
      ? QUALITY.userStatement
      : origin === "agent"
        ? QUALITY.agentRemember
        : QUALITY.passiveMention;
  }

  /** Active memory in this scope that says nearly the same thing, if any. */
  #nearDuplicate(text: string, scope: string): string | undefined {
    const grams = trigrams(text);
    const values = slotValues(text);
    const tokens = tokenize(text).filter((token) => token.length >= 3);
    if (tokens.length === 0) return undefined;
    let match: string | undefined;
    try {
      for (const row of this.db
        .prepare(
          `SELECT f.item_id FROM fts_trigram f JOIN memory m ON m.id = f.item_id
           WHERE fts_trigram MATCH ? AND m.state = 'active' AND m.scope = ? ORDER BY bm25(fts_trigram) LIMIT 20`,
        )
        .all(tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" OR "), scope)) {
        const other = str(
          this.db.prepare("SELECT text FROM memory WHERE id = ?").get(String(row.item_id))?.text,
        );
        if (
          other !== null &&
          jaccard(grams, trigrams(other)) >= NOVELTY_JACCARD &&
          slotValues(other) === values
        ) {
          match = String(row.item_id);
          break;
        }
      }
    } catch {
      return undefined;
    }
    return match;
  }

  #validateText(text: string): string {
    const trimmed = text.replace(/\s+/g, " ").trim();
    if (trimmed === "") throw new MemoryInputError("empty", "A memory needs a statement.");
    if (trimmed.length > MAX_MEMORY_TEXT) {
      throw new MemoryInputError(
        "too_long",
        `Keep one memory to one fact under ${MAX_MEMORY_TEXT} characters (this one is ${trimmed.length}). Split it.`,
      );
    }
    if (containsSecret(trimmed)) {
      throw new MemoryInputError(
        "secret",
        "That looks like a credential. Memory never stores secrets.",
      );
    }
    return trimmed;
  }

  remember(input: RememberInput, context: ScopeContext, provenance?: Provenance): RememberResult {
    const text = this.#validateText(input.statement);
    const chain = scopeChain(context);
    const kind =
      input.kind ??
      (input.subject !== undefined && input.predicate !== undefined && input.object !== undefined
        ? "relation"
        : inferKind(text));
    const scope = resolveScope(
      input.scope,
      chain,
      kind === "preference" || isFirstPerson(text) ? "personal" : "repo",
    );
    const quality = this.#quality(input.origin);
    const episode = this.#episode(provenance, text);

    const duplicate = this.#nearDuplicate(text, scope);
    if (duplicate !== undefined) {
      this.#emit([
        { type: "reinforce", payload: { id: duplicate, q: quality, episode } },
        ...(input.pin === true
          ? [{ type: "pin" as const, payload: { id: duplicate, pinned: true } }]
          : []),
      ]);
      return {
        status: "reinforced",
        memory: loadMemory(this.db, duplicate, this.now())!,
        superseded: [],
      };
    }

    const ops: Array<OpPayload> = [];
    // Entities created in this batch are not in the table yet, so later names must find them here.
    const created = new Map<string, string>();
    const entity = (name: string, etype: string) => {
      const pending = created.get(normName(name));
      if (pending !== undefined) return pending;
      const found = this.#entityOps(
        name,
        etype,
        scope.startsWith("repo:") ? scope : PERSONAL_SCOPE,
      );
      ops.push(...found.ops);
      created.set(normName(name), found.id);
      return found.id;
    };
    const about = new Set<string>();
    const selfName = kind === "relation" ? undefined : selfNameIn(text);
    const named =
      input.about?.map((name) => ({ name, etype: "topic" as const })) ??
      (kind === "relation" ? [] : spotEntities(text));
    for (const { name, etype } of named) {
      if (name.trim() === "") continue;
      if (selfName !== undefined && normName(name) === normName(selfName)) continue;
      about.add(entity(name, etype));
    }
    if (selfName !== undefined) {
      about.add(SELF_ENTITY_ID);
      const rename = this.#selfNameOp(selfName);
      if (rename !== undefined) ops.push(rename);
    }
    const repoEntity = scope === chain.repo ? this.#repoEntityOps(chain) : undefined;
    if (repoEntity !== undefined) {
      ops.push(...repoEntity.ops);
      about.add(repoEntity.id);
    }
    let subjectId: string | undefined;
    let objectId: string | undefined;
    if (kind === "relation" && input.subject !== undefined && input.object !== undefined) {
      subjectId = entity(input.subject, "topic");
      objectId = entity(input.object, "topic");
    } else if (kind === "preference" || scope === PERSONAL_SCOPE) {
      subjectId = SELF_ENTITY_ID;
    }
    const slot =
      input.slot ??
      (kind === "relation" && input.predicate !== undefined
        ? `relation.${input.predicate.toUpperCase().replace(/[^A-Z0-9_]+/g, "_")}`
        : (this.#resolveSlot(kind, text) ??
          (selfName !== undefined && kind === "fact" ? "identity.name" : undefined)));
    const id = ulid(this.now());
    const before = slot === undefined ? [] : this.#activeInSlot(slot, subjectId, scope);
    const importance =
      input.importance ?? (input.origin === "user" ? IMPORTANCE.user : IMPORTANCE.agent);
    ops.push({
      type: "memory.assert",
      payload: {
        id,
        kind,
        text,
        scope,
        origin: input.origin,
        importance,
        sensitivity: Math.max(0, Math.min(3, Math.round(input.sensitivity ?? 0))),
        subjectId,
        predicate: input.predicate,
        objectId,
        slot,
        about: [...about],
        pinned: input.pin === true ? true : undefined,
        episode,
      },
    });
    this.#emit(ops);
    const superseded = before.flatMap((oldId) => {
      const view = loadMemory(this.db, oldId, this.now());
      return view !== undefined && view.state === "superseded" ? [view] : [];
    });
    return {
      status: superseded.length > 0 ? "superseded" : "created",
      memory: loadMemory(this.db, id, this.now())!,
      superseded,
    };
  }

  #activeInSlot(slot: string, subjectId: string | undefined, scope: string): ReadonlyArray<string> {
    return this.db
      .prepare(
        "SELECT id FROM memory WHERE state = 'active' AND slot = ? AND IFNULL(subject_id, '') = ? AND scope = ?",
      )
      .all(slot, subjectId ?? "", scope)
      .map((row) => String(row.id));
  }

  /** An id, or the best text match among memories visible from this context. */
  resolveTarget(
    target: string,
    context: ScopeContext,
    states: ReadonlyArray<MemoryState> = ["active"],
  ): MemoryView {
    const now = this.now();
    const byId = loadMemory(this.db, target.trim(), now);
    if (byId !== undefined) return byId;
    const chain = scopeChain(context);
    const result = recall(this.db, {
      query: target,
      chain,
      now,
      budget: 10_000,
      maxSensitivity: 3,
    });
    const match = result.candidates.find(
      (candidate) =>
        states.includes(candidate.memory.state) &&
        candidate.scores.scope > 0 &&
        (candidate.scores.bm25Rank !== null || candidate.scores.trigramRank !== null),
    );
    if (match === undefined) {
      throw new MemoryInputError(
        "not_found",
        `No memory matches "${target}". Recall first to get its id.`,
      );
    }
    return match.memory;
  }

  correct(
    target: string,
    replacement: string,
    context: ScopeContext,
    origin: MemoryOrigin,
    provenance?: Provenance,
  ): RememberResult {
    const old = this.resolveTarget(target, context);
    const text = this.#validateText(replacement);
    const id = ulid(this.now());
    this.#emit([
      {
        type: "memory.assert",
        payload: {
          id,
          kind: old.kind,
          text,
          scope: old.scope,
          origin,
          importance: Math.max(
            old.importance,
            origin === "user" ? IMPORTANCE.user : IMPORTANCE.agent,
          ),
          sensitivity: old.sensitivity,
          subjectId: old.subject?.id,
          predicate: old.predicate ?? undefined,
          objectId: old.object?.id,
          slot: old.slot ?? undefined,
          ctxKey: old.ctxKey,
          about: old.entities
            .filter((entity) => entity.role === "about")
            .map((entity) => entity.id),
          pinned: old.pinned ? true : undefined,
          supersedes: old.id,
          episode: this.#episode(provenance, text),
        },
      },
    ]);
    return {
      status: "superseded",
      memory: loadMemory(this.db, id, this.now())!,
      superseded: [loadMemory(this.db, old.id, this.now())!],
    };
  }

  forget(target: string, mode: "archive" | "erase", context: ScopeContext): MemoryView {
    const memory = this.resolveTarget(target, context, ["active", "archived", "superseded"]);
    if (mode === "archive") this.archive(memory.id);
    else this.erase(memory.id);
    return memory;
  }

  #requireMemory(id: string): MemoryView {
    const memory = loadMemory(this.db, id, this.now());
    if (memory === undefined) throw new MemoryInputError("not_found", `No memory ${id}.`);
    return memory;
  }

  pin(id: string, pinned: boolean) {
    this.#requireMemory(id);
    this.#emit([{ type: "pin", payload: { id, pinned } }]);
    return this.#requireMemory(id);
  }

  /** A user's explicit "this matters": a full-quality reinforcement. */
  boost(id: string, provenance?: Provenance) {
    this.#requireMemory(id);
    this.#emit([
      {
        type: "reinforce",
        payload: { id, q: QUALITY.userStatement, episode: this.#episode(provenance) },
      },
    ]);
    return this.#requireMemory(id);
  }

  decay(id: string, factor = 0.5) {
    this.#requireMemory(id);
    this.#emit([{ type: "decay", payload: { id, factor } }]);
    return this.#requireMemory(id);
  }

  archive(id: string) {
    this.#requireMemory(id);
    this.#emit([{ type: "memory.retract", payload: { id, mode: "archive" } }]);
    return this.#requireMemory(id);
  }

  restore(id: string) {
    this.#requireMemory(id);
    this.#emit([{ type: "memory.retract", payload: { id, mode: "restore" } }]);
    return this.#requireMemory(id);
  }

  /** Deletes the memory and scrubs its text from this device's op log. */
  erase(id: string) {
    this.#requireMemory(id);
    const orphans = this.#entitiesOnlyNamedBy(id);
    const selfName = transaction(this.db, () => {
      const name = this.#scrubSelfNameOf(id);
      for (const item of [id, ...orphans]) redactOpsFor(this.db, item);
      return name;
    });
    const forgets: Array<OpPayload> = [...orphans, id].map((item) => ({
      type: "forget" as const,
      payload: { id: item },
    }));
    if (selfName !== undefined) forgets.push(this.#selfWithoutName(selfName));
    this.#emit(forgets);
  }

  #selfWithoutName(name: string): OpPayload {
    const current = this.#selfAliases();
    const norm = normName(name);
    return {
      type: "entity.upsert",
      payload: {
        id: SELF_ENTITY_ID,
        name: normName(current.name) === norm ? SELF_DEFAULT_NAME : current.name,
        etype: "person",
        scope: PERSONAL_SCOPE,
        domainId: "identity",
        aliases: current.aliases.filter((alias) => normName(alias) !== norm),
      },
    };
  }

  /** Entities whose name came from this memory alone; erasing it must not leave them behind. */
  #entitiesOnlyNamedBy(id: string): ReadonlyArray<string> {
    return this.db
      .prepare(
        `SELECT DISTINCT e.id FROM memory_entity me JOIN entity e ON e.id = me.entity_id
         WHERE me.memory_id = ? AND e.id != ? AND e.etype != 'repo' AND e.pinned = 0
           AND NOT EXISTS (SELECT 1 FROM memory_entity o WHERE o.entity_id = e.id AND o.memory_id != ?)
           AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.id != ? AND (m.subject_id = e.id OR m.object_id = e.id))
           AND NOT EXISTS (SELECT 1 FROM link l WHERE l.type = 'REL' AND (l.src = e.id OR l.dst = e.id))`,
      )
      .all(id, SELF_ENTITY_ID, id, id)
      .map((row) => String(row.id));
  }

  list(filter: ListFilter = {}): {
    readonly items: ReadonlyArray<MemoryView>;
    readonly total: number;
  } {
    const now = this.now();
    const states = filter.states ?? ["active"];
    const clauses = [`m.state IN (${states.map(() => "?").join(", ")})`];
    const params: Array<string | number> = [...states];
    if (filter.scope !== undefined) {
      clauses.push("m.scope = ?");
      params.push(filter.scope);
    }
    if (filter.kinds !== undefined && filter.kinds.length > 0) {
      clauses.push(`m.kind IN (${filter.kinds.map(() => "?").join(", ")})`);
      params.push(...filter.kinds);
    }
    let matchOrder: Map<string, number> | undefined;
    const query = filter.query?.trim() ?? "";
    if (query !== "") {
      const tokens = tokenize(query);
      const ids = new Set<string>();
      for (const table of ["fts", "fts_trigram"] as const) {
        const usable = table === "fts" ? tokens : tokens.filter((token) => token.length >= 3);
        if (usable.length === 0) continue;
        try {
          for (const row of this.db
            .prepare(
              `SELECT item_id FROM ${table} WHERE ${table} MATCH ? ORDER BY bm25(${table}) LIMIT 500`,
            )
            .all(
              usable
                .map((token) => `"${token.replaceAll('"', '""')}"`)
                .join(table === "fts" ? " OR " : " AND "),
            )) {
            ids.add(String(row.item_id));
          }
        } catch {}
      }
      matchOrder = new Map([...ids].map((id, index) => [id, index]));
      if (ids.size === 0) return { items: [], total: 0 };
      clauses.push(`m.id IN (${[...ids].map(() => "?").join(", ")})`);
      params.push(...ids);
    }
    let items = this.db
      .prepare(`SELECT ${MEMORY_COLUMNS} FROM ${MEMORY_FROM} WHERE ${clauses.join(" AND ")}`)
      .all(...params)
      .map((row) => toMemoryView(this.db, row, now));
    if (filter.tiers !== undefined && filter.tiers.length > 0) {
      const tiers = new Set(filter.tiers);
      items = items.filter((item) => tiers.has(item.tier));
    }
    items.sort((a, b) =>
      matchOrder !== undefined
        ? (matchOrder.get(a.id) ?? 0) - (matchOrder.get(b.id) ?? 0)
        : Number(b.pinned) - Number(a.pinned) || b.weight - a.weight || (a.id < b.id ? 1 : -1),
    );
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 200;
    return { items: items.slice(offset, offset + limit), total: items.length };
  }

  get(id: string): MemoryDetail | undefined {
    const now = this.now();
    const memory = loadMemory(this.db, id, now);
    if (memory === undefined) return undefined;
    const history: Array<MemoryView> = [];
    const seen = new Set([id]);
    const walkBack = (current: string) => {
      for (const row of this.db
        .prepare("SELECT id FROM memory WHERE superseded_by = ? ORDER BY valid_from DESC")
        .all(current)) {
        const older = String(row.id);
        if (seen.has(older)) continue;
        seen.add(older);
        const view = loadMemory(this.db, older, now);
        if (view !== undefined) history.push(view);
        walkBack(older);
      }
    };
    walkBack(id);
    let next = memory.supersededBy;
    while (next !== null && !seen.has(next)) {
      seen.add(next);
      const view = loadMemory(this.db, next, now);
      if (view === undefined) break;
      history.unshift(view);
      next = view.supersededBy;
    }
    const episodes = this.db
      .prepare(
        `SELECT e.id, ev.role, e.source_kind, e.thread_id, e.turn_id, e.provider, e.at, e.quote
         FROM evidence ev JOIN episode e ON e.id = ev.episode_id WHERE ev.item_id = ? ORDER BY e.at DESC LIMIT 50`,
      )
      .all(id)
      .map((row) => ({
        id: String(row.id),
        role: String(row.role),
        sourceKind: String(row.source_kind),
        threadId: str(row.thread_id),
        turnId: str(row.turn_id),
        provider: str(row.provider),
        at: num(row.at) ?? 0,
        quote: str(row.quote),
      }));
    const ops = this.#itemOps(id);
    return {
      memory,
      history,
      episodes,
      activity: ops
        .map((op) => ({
          hlc: op.hlc,
          at: hlcWall(op.hlc),
          type: op.type,
          deviceId: op.deviceId,
          detail: describeOp(op),
        }))
        .reverse(),
      weightSeries: weightSeries(memory, ops, now),
    };
  }

  #itemOps(id: string): ReadonlyArray<Op> {
    return this.db
      .prepare(
        "SELECT hlc, device_id, seq, type, payload FROM op WHERE json_extract(payload, '$.id') = ? OR json_extract(payload, '$.supersedes') = ? ORDER BY hlc",
      )
      .all(id, id)
      .map(rowToOp);
  }

  #stickyEntities(chain: ScopeChain): ReadonlyArray<string> {
    if (chain.repo === undefined) return [];
    return this.db
      .prepare("SELECT id FROM entity WHERE etype = 'repo' AND scope = ? AND state = 'active'")
      .all(chain.repo)
      .map((row) => String(row.id));
  }

  /** Read-only. Never emits an op or changes a weight. */
  recall(request: RecallRequest): RecallResult {
    const chain = scopeChain(request.context);
    return recall(this.db, {
      query: request.query,
      chain,
      now: this.now(),
      budget: request.budget ?? 250,
      maxSensitivity: request.maxSensitivity ?? 2,
      stickyEntityIds: this.#stickyEntities(chain),
      aroundEntityId: request.aroundEntityId,
      exclude: request.exclude,
      whyNot: request.whyNot,
      queryVector:
        request.queryVector === undefined || request.embModel === undefined
          ? undefined
          : quantize(request.queryVector),
      embModel: request.embModel,
    });
  }

  /** `recall` with every intermediate kept. A dry run by construction. */
  explain(
    request: RecallRequest,
  ): RecallResult & { readonly dryRun: true; readonly chain: ScopeChain } {
    return { ...this.recall(request), dryRun: true, chain: scopeChain(request.context) };
  }

  primer(context: ScopeContext): Primer {
    return buildPrimer(this.db, scopeChain(context), this.now());
  }

  stats(): MemoryStats {
    const now = this.now();
    const byState: Record<MemoryState, number> = { active: 0, superseded: 0, archived: 0 };
    const byTier: Record<WeightTier, number> = { core: 0, hot: 0, warm: 0, cool: 0, dormant: 0 };
    for (const row of this.db.prepare(`SELECT ${MEMORY_COLUMNS} FROM ${MEMORY_FROM}`).all()) {
      const state = String(row.state) as MemoryState;
      byState[state] = (byState[state] ?? 0) + 1;
      if (state !== "active") continue;
      const pinned = num(row.pinned) === 1;
      const w = weight(
        {
          pinned,
          origin: String(row.origin),
          importance: num(row.importance) ?? 0.5,
          stab: num(row.stab),
          lastAt: num(row.last_at),
        },
        now,
      );
      const tier: WeightTier = pinned
        ? "core"
        : w >= 0.6
          ? "hot"
          : w >= 0.3
            ? "warm"
            : w >= 0.1
              ? "cool"
              : "dormant";
      byTier[tier] += 1;
    }
    return {
      deviceId: this.deviceId,
      ops: this.opCount(),
      entities:
        num(this.db.prepare("SELECT COUNT(*) AS n FROM entity WHERE state = 'active'").get()?.n) ??
        0,
      byState,
      byTier,
    };
  }

  graph(options?: GraphSnapshotOptions): GraphSnapshot {
    return graphSnapshot(this.db, this.now(), this.opCount(), options);
  }

  activity(limit: number, beforeHlc?: string): ReadonlyArray<MemoryActivityEntry> {
    return activityLog(this.db, limit, beforeHlc);
  }

  /** Persists map layout positions as one `entity.place` op. */
  placeEntities(positions: ReadonlyArray<EntityPosition>): void {
    const latest = new Map<string, EntityPosition>();
    for (const position of positions) {
      if (position.id === "" || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
        continue;
      }
      latest.set(position.id, {
        id: position.id,
        x: Math.round(position.x * 100) / 100,
        y: Math.round(position.y * 100) / 100,
      });
    }
    if (latest.size === 0) return;
    this.#emit([{ type: "entity.place", payload: { positions: [...latest.values()] } }]);
  }

  #requireEntity(id: string): string {
    const resolved = resolveEntity(this.db, id);
    const row = this.db
      .prepare("SELECT 1 FROM entity WHERE id = ? AND state = 'active'")
      .get(resolved);
    if (row === undefined) throw new MemoryInputError("not_found", `No entity ${id}.`);
    return resolved;
  }

  /** A `REL` link between two entities. Connecting the same pair and predicate again strengthens it. */
  connect(
    input: { readonly from: string; readonly to: string; readonly predicate: string },
    provenance?: Provenance,
  ): GraphLink {
    const predicate = normalizePredicate(input.predicate);
    if (predicate === "") throw new MemoryInputError("empty", "A link needs a predicate.");
    if (containsSecret(predicate)) {
      throw new MemoryInputError(
        "secret",
        "That looks like a credential. Memory never stores secrets.",
      );
    }
    const from = this.#requireEntity(input.from);
    const to = this.#requireEntity(input.to);
    if (from === to) throw new MemoryInputError("invalid", "A link needs two different entities.");
    const id = `rel:${from}|${to}|${predicate}`;
    this.#emit([
      {
        type: "link.upsert",
        payload: {
          id,
          src: from,
          dst: to,
          type: "REL",
          origin: provenance?.sourceKind === "mcp" ? "agent" : "user",
          predicate,
          episode: this.#episode(provenance),
        },
      },
    ]);
    return loadLink(this.db, id)!;
  }

  /** Removes a link (the way back from `connect`). */
  disconnect(id: string): void {
    if (loadLink(this.db, id) === undefined) {
      throw new MemoryInputError("not_found", `No link ${id}.`);
    }
    this.#emit([{ type: "link.remove", payload: { ids: [id] } }]);
  }

  /**
   * Recall strengthening for items an agent actually used: a light reinforcement at most once per
   * item per device per UTC day, and Hebbian `ASSOC` links between memories used together (also
   * once per pair per day). The fold keeps every node's ASSOC fan-out within HEBBIAN_FAN_OUT.
   */
  markUsed(ids: ReadonlyArray<string>): {
    readonly reinforced: number;
    readonly associated: number;
  } {
    const unique = [...new Set(ids)].sort();
    let reinforced = 0;
    let associated = 0;
    this.#emitIn(() => {
      const dayStart = encodeHlc(
        { wall: Math.floor(this.now() / DAY_MS) * DAY_MS, counter: 0 },
        "",
      );
      const recalledToday = this.db.prepare(
        `SELECT 1 FROM op WHERE hlc >= ? AND device_id = ? AND type = 'reinforce'
           AND json_extract(payload, '$.id') = ? AND json_extract(payload, '$.q') = ? LIMIT 1`,
      );
      const linkedToday = this.db.prepare(
        `SELECT 1 FROM op WHERE hlc >= ? AND device_id = ? AND type = 'link.upsert'
           AND json_extract(payload, '$.id') = ? LIMIT 1`,
      );
      const payloads: Array<OpPayload> = [];
      const memories: Array<string> = [];
      for (const id of unique) {
        const memory = str(this.db.prepare("SELECT state FROM memory WHERE id = ?").get(id)?.state);
        const entity =
          memory === null &&
          this.db.prepare("SELECT 1 FROM entity WHERE id = ? AND state = 'active'").get(id) !==
            undefined;
        if (memory !== "active" && !entity) continue;
        if (memory === "active") memories.push(id);
        if (recalledToday.get(dayStart, this.deviceId, id, QUALITY.recalledUsed) !== undefined) {
          continue;
        }
        payloads.push({ type: "reinforce", payload: { id, q: QUALITY.recalledUsed } });
        reinforced += 1;
      }
      const together = memories.slice(0, HEBBIAN_MAX_IDS);
      for (let i = 0; i < together.length; i += 1) {
        for (let j = i + 1; j < together.length; j += 1) {
          const [src, dst] = [together[i]!, together[j]!];
          const id = `assoc:${src}|${dst}`;
          if (linkedToday.get(dayStart, this.deviceId, id) !== undefined) continue;
          payloads.push({
            type: "link.upsert",
            payload: { id, src, dst, type: "ASSOC", origin: "recall", coactivation: 1 },
          });
          associated += 1;
        }
      }
      return payloads;
    });
    return { reinforced, associated };
  }

  /** Emits a consolidation plan; `plan` runs inside the write transaction, so it sees fresh state. */
  applyPlan(plan: () => ConsolidationPlan): number {
    let count = 0;
    this.#emitIn(() => {
      const planned = plan();
      count = planned.count;
      return planned.ops;
    });
    return count;
  }

  /** Takes or renews the consolidation lease; false while another owner holds an unexpired one. */
  claimConsolidation(owner: string, leaseMs = CONSOLIDATE_LEASE_MS): boolean {
    return transaction(this.db, () => {
      const held = this.#meta(CONSOLIDATE_LEASE_KEY);
      if (held !== null) {
        const split = held.lastIndexOf("|");
        const holder = held.slice(0, split);
        const expiresAt = Number(held.slice(split + 1));
        if (holder !== owner && expiresAt > this.now()) return false;
      }
      this.#setMeta(CONSOLIDATE_LEASE_KEY, `${owner}|${this.now() + leaseMs}`);
      return true;
    });
  }

  releaseConsolidation(owner: string): void {
    transaction(this.db, () => {
      if (this.#meta(CONSOLIDATE_LEASE_KEY)?.startsWith(`${owner}|`) === true) {
        this.db.prepare("DELETE FROM kv_meta WHERE key = ?").run(CONSOLIDATE_LEASE_KEY);
      }
    });
  }

  defaultConsolidationOwner(): string {
    return `${this.deviceId}:${process.pid}`;
  }

  /** Heuristic steps that settle structure: entity merges, slot contradictions, distillation. */
  consolidateStructure(): Pick<ConsolidationReport, "merged" | "contradictions" | "distilled"> {
    return {
      merged: this.applyPlan(() => planEntityMerges(this.db)),
      contradictions: this.applyPlan(() => planContradictions(this.db)),
      distilled: this.applyPlan(() =>
        planDistillation(this.db, this.now(), () => ulid(this.now())),
      ),
    };
  }

  /** Closing steps: archive dormant memories, prune ASSOC fan-out, restage the primer. */
  consolidateUpkeep(): Pick<ConsolidationReport, "archived" | "assocPruned" | "primerRebuilt"> {
    const archived = this.applyPlan(() => planArchive(this.db, this.now()));
    const assocPruned = this.applyPlan(() => planAssocPrune(this.db));
    const primer = buildPrimer(this.db, scopeChain({}), this.now());
    transaction(this.db, () =>
      this.#setMeta(PRIMER_STAGED_KEY, JSON.stringify({ ...primer, builtAt: this.now() })),
    );
    return { archived, assocPruned, primerRebuilt: true };
  }

  /**
   * The "sleep" pass: merge duplicate entities, settle contradictions, distill episodes, archive
   * dormant memories, prune ASSOC fan-out, then restage the primer. Returns null while another
   * owner holds an unexpired lease. `runConsolidation` adds the optional LLM steps.
   */
  consolidate(
    options: { readonly owner?: string | undefined; readonly leaseMs?: number | undefined } = {},
  ): ConsolidationReport | null {
    const owner = options.owner ?? this.defaultConsolidationOwner();
    if (!this.claimConsolidation(owner, options.leaseMs)) return null;
    try {
      return { ...this.consolidateStructure(), ...this.consolidateUpkeep() };
    } finally {
      this.releaseConsolidation(owner);
    }
  }

  /** The personal primer staged by the last consolidation, if any. */
  stagedPrimer(): Primer | null {
    const raw = this.#meta(PRIMER_STAGED_KEY);
    if (raw === null) return null;
    try {
      const { text, ids, rev, tokens } = JSON.parse(raw) as Primer;
      return { text, ids, rev, tokens };
    } catch {
      return null;
    }
  }

  /** Active memories with no vector from `model` yet. */
  missingEmbeddings(
    model: string,
    limit: number,
  ): ReadonlyArray<{ readonly id: string; readonly text: string }> {
    return this.db
      .prepare(
        `SELECT m.id, m.text FROM memory m LEFT JOIN emb e ON e.item_id = m.id AND e.model = ?
         WHERE m.state = 'active' AND e.item_id IS NULL ORDER BY m.id LIMIT ?`,
      )
      .all(model, Math.max(0, Math.floor(limit)))
      .map((row) => ({ id: String(row.id), text: String(row.text) }));
  }

  /** Stores int8-quantized vectors. A local cache: not in the op log, rebuilt per device. */
  putEmbeddings(
    model: string,
    rows: ReadonlyArray<{ readonly id: string; readonly vector: Float32Array }>,
  ): void {
    if (rows.length === 0) return;
    transaction(this.db, () => {
      const exists = this.db.prepare("SELECT 1 FROM memory WHERE id = ?");
      const upsert = this.db.prepare(
        "INSERT OR REPLACE INTO emb (item_id, model, dim, scale, vec) VALUES (?, ?, ?, ?, ?)",
      );
      const mark = this.db.prepare("UPDATE memory SET emb_model = ? WHERE id = ?");
      for (const row of rows) {
        if (exists.get(row.id) === undefined) continue;
        const quantized = quantize(row.vector);
        upsert.run(row.id, model, row.vector.length, quantized.scale, toBlob(quantized));
        mark.run(model, row.id);
      }
    });
  }

  /** Scope factor of an item for a context; exposed for callers that filter their own lists. */
  visibleFrom(memory: Pick<MemoryView, "scope">, context: ScopeContext): boolean {
    return scopeFactor(memory.scope, scopeChain(context)) > 0;
  }
}

/** Trimmed, lowercased, single-spaced, at most MAX_PREDICATE_LENGTH characters. */
export const normalizePredicate = (predicate: string): string =>
  predicate.replace(/\s+/g, " ").trim().toLowerCase().slice(0, MAX_PREDICATE_LENGTH).trim();

export const isMemoryKind = (value: string): value is MemoryKind =>
  (MEMORY_KINDS as ReadonlyArray<string>).includes(value);

const describeOp = (op: Op): string => {
  switch (op.type) {
    case "memory.assert":
      return op.payload.text === ERASED_TEXT
        ? "Asserted (erased)"
        : `Asserted by ${op.payload.origin}`;
    case "memory.retract":
      return op.payload.mode === "archive" ? "Archived" : "Restored";
    case "reinforce":
      return `Reinforced (q=${op.payload.q})`;
    case "pin":
      return op.payload.pinned ? "Pinned" : "Unpinned";
    case "decay":
      return `Stability ×${op.payload.factor}`;
    case "forget":
      return "Erased";
    case "merge":
      return "Merged";
    case "link.upsert":
      return `Linked ${op.payload.predicate ?? op.payload.type}`;
    case "link.remove":
      return "Unlinked";
    case "memory.supersede":
      return "Superseded";
    case "entity.place":
      return "Placed";
    case "entity.upsert":
      return "Entity updated";
    case "use":
      return "Recalled";
    case "feedback":
      return `Feedback: ${op.payload.verdict} by ${op.payload.by}`;
    case "memory.compress":
      return "Compressed";
    case "scope.hibernate":
      return "Scope hibernated";
    case "scope.wake":
      return "Scope woke";
  }
};

const SERIES_POINTS = 24;

/** Replays an item's own ops to chart its true weight over time. */
const weightSeries = (memory: MemoryView, ops: ReadonlyArray<Op>, now: number) => {
  const start = memory.validFrom;
  const end = Math.max(now, start + DAY_MS);
  const samples = Array.from(
    { length: SERIES_POINTS },
    (_, index) => start + ((end - start) * index) / (SERIES_POINTS - 1),
  );
  const events = ops.filter((op) => op.type !== "memory.assert" || op.payload.id === memory.id);
  let stab = initialStability(memory.importance);
  let lastAt = start;
  let pinned = false;
  let cursor = 0;
  return samples.map((at) => {
    while (cursor < events.length && hlcWall(events[cursor]!.hlc) <= at) {
      const op = events[cursor]!;
      const opAt = hlcWall(op.hlc);
      if (op.type === "memory.assert") {
        pinned = op.payload.pinned === true;
      } else if (op.type === "reinforce") {
        stab = reinforceStability(
          stab,
          retrievability((opAt - lastAt) / DAY_MS, stab),
          op.payload.q,
        );
        lastAt = Math.max(lastAt, opAt);
      } else if (op.type === "pin") {
        pinned = op.payload.pinned;
      } else if (op.type === "decay") {
        stab = Math.max(0.05, stab * op.payload.factor);
      } else if (op.type === "memory.retract" && op.payload.mode === "restore") {
        lastAt = opAt;
      }
      cursor += 1;
    }
    return {
      at: Math.round(at),
      weight: weight(
        { pinned, origin: memory.origin, importance: memory.importance, stab, lastAt },
        at,
      ),
    };
  });
};
