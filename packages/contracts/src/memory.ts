import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Mirrors `@vixi/memory`'s core types; kept separate so contracts stay dependency-free. */
export const MemoryKind = Schema.Literals([
  "relation",
  "preference",
  "fact",
  "rule",
  "procedure",
  "decision",
  "insight",
]);
export type MemoryKind = typeof MemoryKind.Type;

export const MemoryState = Schema.Literals(["active", "superseded", "archived"]);
export type MemoryState = typeof MemoryState.Type;

export const MemoryTier = Schema.Literals(["core", "hot", "warm", "cool", "dormant"]);
export type MemoryTier = typeof MemoryTier.Type;

export const MEMORY_TEXT_MAX_LENGTH = 300;

const EntityRef = Schema.Struct({ id: Schema.String, name: Schema.String });

export const MemoryItem = Schema.Struct({
  id: Schema.String,
  kind: MemoryKind,
  text: Schema.String,
  subject: Schema.NullOr(EntityRef),
  predicate: Schema.NullOr(Schema.String),
  object: Schema.NullOr(EntityRef),
  slot: Schema.NullOr(Schema.String),
  ctxKey: Schema.String,
  scope: Schema.String,
  state: MemoryState,
  origin: Schema.String,
  pinned: Schema.Boolean,
  sensitivity: Schema.Number,
  importance: Schema.Number,
  stability: Schema.Number,
  lastAt: Schema.Number,
  validFrom: Schema.Number,
  validTo: Schema.NullOr(Schema.Number),
  supersededBy: Schema.NullOr(Schema.String),
  reinforcements: Schema.Number,
  weight: Schema.Number,
  tier: MemoryTier,
  entities: Schema.Array(Schema.Struct({ ...EntityRef.fields, role: Schema.String })),
});
export type MemoryItem = typeof MemoryItem.Type;

export const MemoryStats = Schema.Struct({
  ops: Schema.Number,
  entities: Schema.Number,
  byState: Schema.Struct({
    active: Schema.Number,
    superseded: Schema.Number,
    archived: Schema.Number,
  }),
  byTier: Schema.Struct({
    core: Schema.Number,
    hot: Schema.Number,
    warm: Schema.Number,
    cool: Schema.Number,
    dormant: Schema.Number,
  }),
});
export type MemoryStats = typeof MemoryStats.Type;

export const MemoryListInput = Schema.Struct({
  query: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  kinds: Schema.optional(Schema.Array(MemoryKind)),
  states: Schema.optional(Schema.Array(MemoryState)),
  tiers: Schema.optional(Schema.Array(MemoryTier)),
  limit: Schema.optional(Schema.Number),
  offset: Schema.optional(Schema.Number),
});
export type MemoryListInput = typeof MemoryListInput.Type;

export const MemoryListResult = Schema.Struct({
  items: Schema.Array(MemoryItem),
  total: Schema.Number,
  stats: MemoryStats,
});
export type MemoryListResult = typeof MemoryListResult.Type;

export const MemoryEpisode = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  sourceKind: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
  at: Schema.Number,
  quote: Schema.NullOr(Schema.String),
});
export type MemoryEpisode = typeof MemoryEpisode.Type;

export const MemoryDetail = Schema.Struct({
  memory: MemoryItem,
  history: Schema.Array(MemoryItem),
  episodes: Schema.Array(MemoryEpisode),
  activity: Schema.Array(
    Schema.Struct({
      hlc: Schema.String,
      at: Schema.Number,
      type: Schema.String,
      deviceId: Schema.String,
      detail: Schema.String,
    }),
  ),
  weightSeries: Schema.Array(Schema.Struct({ at: Schema.Number, weight: Schema.Number })),
});
export type MemoryDetail = typeof MemoryDetail.Type;

/** Where a recall or primer is computed from: a thread, or a project folder. */
export const MemoryScopeInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  projectId: Schema.optional(ProjectId),
  cwd: Schema.optional(Schema.String),
});
export type MemoryScopeInput = typeof MemoryScopeInput.Type;

export const MemoryScopeChain = Schema.Struct({
  thread: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
});

export const MemoryPrimer = Schema.Struct({
  text: Schema.String,
  ids: Schema.Array(Schema.String),
  rev: Schema.String,
  tokens: Schema.Number,
  chain: MemoryScopeChain,
});
export type MemoryPrimer = typeof MemoryPrimer.Type;

export const MemoryExplainInput = Schema.Struct({
  ...MemoryScopeInput.fields,
  query: Schema.String,
  budget: Schema.optional(Schema.Number),
  whyNot: Schema.optional(Schema.String),
});
export type MemoryExplainInput = typeof MemoryExplainInput.Type;

export const MemoryExplainResult = Schema.Struct({
  query: Schema.String,
  dryRun: Schema.Literal(true),
  chain: MemoryScopeChain,
  seeds: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.Literals(["memory", "entity"]),
      label: Schema.String,
      ranks: Schema.Record(Schema.String, Schema.Number),
      rrf: Schema.Number,
    }),
  ),
  iterations: Schema.Array(Schema.Array(Schema.Struct({ id: Schema.String, a: Schema.Number }))),
  candidates: Schema.Array(
    Schema.Struct({
      memory: MemoryItem,
      line: Schema.String,
      tokens: Schema.Number,
      scores: Schema.Struct({
        bm25Rank: Schema.NullOr(Schema.Number),
        trigramRank: Schema.NullOr(Schema.Number),
        vectorRank: Schema.NullOr(Schema.Number),
        rel: Schema.Number,
        relNorm: Schema.Number,
        ppr: Schema.Number,
        pprNorm: Schema.Number,
        weight: Schema.Number,
        scope: Schema.Number,
        final: Schema.Number,
      }),
      included: Schema.Boolean,
      reason: Schema.NullOr(Schema.String),
    }),
  ),
  budget: Schema.Struct({
    limit: Schema.Number,
    used: Schema.Number,
    cutoffScore: Schema.NullOr(Schema.Number),
  }),
  text: Schema.String,
  subgraphSize: Schema.Number,
  whyNot: Schema.NullOr(
    Schema.Struct({
      target: Schema.String,
      memoryId: Schema.NullOr(Schema.String),
      reason: Schema.String,
      detail: Schema.String,
    }),
  ),
});
export type MemoryExplainResult = typeof MemoryExplainResult.Type;

export const MemoryRememberInput = Schema.Struct({
  ...MemoryScopeInput.fields,
  statement: TrimmedNonEmptyString,
  kind: Schema.optional(MemoryKind),
  /** `thread | repo | project | personal | global` or a full scope id. */
  scope: Schema.optional(Schema.String),
  about: Schema.optional(Schema.Array(Schema.String)),
  pin: Schema.optional(Schema.Boolean),
  sensitivity: Schema.optional(Schema.Number),
});
export type MemoryRememberInput = typeof MemoryRememberInput.Type;

export const MemoryRememberResult = Schema.Struct({
  status: Schema.Literals(["created", "reinforced", "superseded"]),
  memory: MemoryItem,
  superseded: Schema.Array(MemoryItem),
});
export type MemoryRememberResult = typeof MemoryRememberResult.Type;

export const MemoryCorrectInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  statement: TrimmedNonEmptyString,
});
export type MemoryCorrectInput = typeof MemoryCorrectInput.Type;

/** Every weight control maps to one real op; pin/unpin and archive/restore undo each other. */
export const MemoryAction = Schema.Literals([
  "pin",
  "unpin",
  "boost",
  "decay",
  "archive",
  "restore",
  "erase",
]);
export type MemoryAction = typeof MemoryAction.Type;

export const MemoryActionInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  action: MemoryAction,
});
export type MemoryActionInput = typeof MemoryActionInput.Type;

export const MemoryActionResult = Schema.Struct({
  memory: Schema.NullOr(MemoryItem),
});
export type MemoryActionResult = typeof MemoryActionResult.Type;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  reason: Schema.Literals(["invalid", "not_found", "secret", "failed"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
