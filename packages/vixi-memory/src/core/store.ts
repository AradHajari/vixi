import { encodeHlc, hlcWall, parseHlc, receiveHlc, tickHlc, type HlcState } from "./hlc.ts";
import { randomDeviceId, ulid } from "./ids.ts";
import {
  ERASED_TEXT,
  MEMORY_KINDS,
  applyOp,
  normName,
  redactOpsFor,
  refold,
  rowToOp,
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
import { SCHEMA_SQL, SCHEMA_VERSION, SEED_SLOTS, SELF_ENTITY_ID } from "./schema.ts";
import {
  PERSONAL_SCOPE,
  resolveScope,
  scopeChain,
  scopeFactor,
  type ScopeChain,
  type ScopeContext,
} from "./scope.ts";
import { containsSecret } from "./scrub.ts";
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
  readonly reason: "too_long" | "empty" | "secret" | "not_found" | "ambiguous";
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
      seedStatic(db);
      const stored = str(
        db.prepare("SELECT value FROM kv_meta WHERE key = 'device_id'").get()?.value,
      );
      const id = options.deviceId ?? stored ?? randomDeviceId();
      db.prepare(
        "INSERT INTO kv_meta (key, value) VALUES ('device_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(id);
      db.prepare("INSERT OR IGNORE INTO kv_meta (key, value) VALUES ('schema_version', ?)").run(
        String(SCHEMA_VERSION),
      );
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

  /** Appends local ops and applies them. HLC and seq advance inside the same transaction. */
  #emit(payloads: ReadonlyArray<OpPayload>): ReadonlyArray<Op> {
    if (payloads.length === 0) return [];
    return transaction(this.db, () => {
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
    const scope = resolveScope(input.scope, chain, kind === "preference" ? "personal" : "repo");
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
    const entity = (name: string, etype: string) => {
      const found = this.#entityOps(
        name,
        etype,
        scope.startsWith("repo:") ? scope : PERSONAL_SCOPE,
      );
      ops.push(...found.ops);
      return found.id;
    };
    const about = new Set<string>();
    for (const name of input.about ?? []) {
      if (name.trim() !== "") about.add(entity(name, "topic"));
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
        : this.#resolveSlot(kind, text));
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
    transaction(this.db, () => redactOpsFor(this.db, id));
    this.#emit([{ type: "forget", payload: { id } }]);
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

  /** Scope factor of an item for a context; exposed for callers that filter their own lists. */
  visibleFrom(memory: Pick<MemoryView, "scope">, context: ScopeContext): boolean {
    return scopeFactor(memory.scope, scopeChain(context)) > 0;
  }
}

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
      return `Linked ${op.payload.type}`;
    case "entity.upsert":
      return "Entity updated";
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
