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
  /** Truth in [0, 1], which only evidence renews. Being recalled does not. */
  truth: Schema.optional(Schema.Number),
  disputed: Schema.optional(Schema.Boolean),
  confirmedAt: Schema.optional(Schema.NullOr(Schema.Number)),
  evidenceAt: Schema.optional(Schema.Number),
  expiresAt: Schema.optional(Schema.NullOr(Schema.Number)),
  reviewAt: Schema.optional(Schema.NullOr(Schema.Number)),
  gen: Schema.optional(Schema.Number),
  compressedInto: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MemoryItem = typeof MemoryItem.Type;

/** Graph snapshots carry no domains since memory schema v3; decoded so the wire shape stays put. */
export const MemoryDomainId = Schema.Literals([
  "identity",
  "work",
  "people",
  "tools",
  "life",
  "knowledge",
]);
export const MemoryOpType = Schema.Literals([
  "entity.upsert",
  "entity.place",
  "memory.assert",
  "memory.retract",
  "memory.supersede",
  "reinforce",
  "pin",
  "decay",
  "merge",
  "link.upsert",
  "link.remove",
  "forget",
]);

const MemoryExclusionReason = Schema.Literals([
  "inactive",
  "scope",
  "sensitive",
  "excluded",
  "low_relevance",
  "budget",
  "redundant",
  "entity_cap",
]);

export const MemoryStats = Schema.Struct({
  deviceId: Schema.String,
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
      type: MemoryOpType,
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
      reason: Schema.NullOr(MemoryExclusionReason),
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
      reason: Schema.Literals([
        "not_found",
        "inactive",
        "scope",
        "sensitive",
        "not_reached",
        "budget",
        "redundant",
        "entity_cap",
        "excluded",
        "included",
      ]),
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
  /** The user asked for this to be remembered: only the secret check applies. */
  explicit: Schema.optional(Schema.Boolean),
});
export type MemoryRememberInput = typeof MemoryRememberInput.Type;

/** Why a statement is not worth keeping for years. */
export const MemoryAdmissionReason = Schema.Literals([
  "transient_task",
  "code_trivia",
  "repo_docs",
  "uninformative",
]);

export const MemoryRememberResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["created", "reinforced", "superseded"]),
    memory: MemoryItem,
    superseded: Schema.Array(MemoryItem),
  }),
  /** Not saved. The user's own statements never end up here. */
  Schema.Struct({
    status: Schema.Literal("rejected"),
    reason: MemoryAdmissionReason,
    memory: Schema.Null,
    superseded: Schema.Tuple([]),
  }),
]);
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

export const MemoryGraphInput = Schema.Struct({
  /** Also include superseded, archived and compressed memories, as time-lapse replay needs. */
  history: Schema.optional(Schema.Boolean),
});
export type MemoryGraphInput = typeof MemoryGraphInput.Type;

/** `ASSOC` (Hebbian), `REL` (predicate), `PART_OF`, ... between entity or memory ids. */
export const MemoryGraphLink = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  type: Schema.String,
  predicate: Schema.NullOr(Schema.String),
  weight: Schema.Number,
});
export type MemoryGraphLink = typeof MemoryGraphLink.Type;

export const MemoryGraphEntity = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  etype: Schema.String,
  domainId: Schema.NullOr(MemoryDomainId),
  parentId: Schema.NullOr(Schema.String),
  x: Schema.NullOr(Schema.Number),
  y: Schema.NullOr(Schema.Number),
  mass: Schema.Number,
  createdAt: Schema.Number,
});
export type MemoryGraphEntity = typeof MemoryGraphEntity.Type;

export const MemoryGraphMemory = Schema.Struct({
  id: Schema.String,
  kind: MemoryKind,
  text: Schema.String,
  state: MemoryState,
  scope: Schema.String,
  weight: Schema.Number,
  tier: MemoryTier,
  pinned: Schema.Boolean,
  validFrom: Schema.Number,
  validTo: Schema.NullOr(Schema.Number),
  retractedAt: Schema.NullOr(Schema.Number),
  /** The insight that absorbed it. */
  compressedInto: Schema.NullOr(Schema.String),
  disputed: Schema.Boolean,
  expiresAt: Schema.NullOr(Schema.Number),
  reviewAt: Schema.NullOr(Schema.Number),
  /** 0 as stated, 1 for an insight distilled from other memories. */
  gen: Schema.Number,
  truth: Schema.Number,
  entityIds: Schema.Array(Schema.String),
});
export type MemoryGraphMemory = typeof MemoryGraphMemory.Type;

/** Mirrors `GraphSnapshot` in `@vixi/memory`'s `core/graph.ts`. Fetched on demand, never pushed. */
export const MemoryGraphSnapshot = Schema.Struct({
  revision: Schema.Number,
  domains: Schema.Array(
    Schema.Struct({
      id: MemoryDomainId,
      name: Schema.String,
      angle: Schema.Number,
      colorToken: Schema.String,
    }),
  ),
  entities: Schema.Array(MemoryGraphEntity),
  links: Schema.Array(MemoryGraphLink),
  memories: Schema.Array(MemoryGraphMemory),
});
export type MemoryGraphSnapshot = typeof MemoryGraphSnapshot.Type;

export const MemoryActivityInput = Schema.Struct({
  limit: Schema.optional(Schema.Number),
  /** Page back from this op. */
  beforeHlc: Schema.optional(Schema.String),
});
export type MemoryActivityInput = typeof MemoryActivityInput.Type;

export const MemoryActivityEntry = Schema.Struct({
  hlc: Schema.String,
  at: Schema.Number,
  type: Schema.String,
  deviceId: Schema.String,
  memoryId: Schema.NullOr(Schema.String),
  summary: Schema.String,
});
export type MemoryActivityEntry = typeof MemoryActivityEntry.Type;

/** Where entities sit on the map: synced for a user's drag, per device for automatic layout. */
export const MemoryPlaceEntitiesInput = Schema.Struct({
  positions: Schema.Array(Schema.Struct({ id: Schema.String, x: Schema.Number, y: Schema.Number })),
});
export type MemoryPlaceEntitiesInput = typeof MemoryPlaceEntitiesInput.Type;

export const MemoryConnectInput = Schema.Struct({
  from: TrimmedNonEmptyString,
  to: TrimmedNonEmptyString,
  predicate: TrimmedNonEmptyString,
});
export type MemoryConnectInput = typeof MemoryConnectInput.Type;

/** Mirrors `MemorySyncStatus` in `@vixi/memory`'s `sync/types.ts`. */
export const MemorySyncStatus = Schema.Struct({
  enabled: Schema.Boolean,
  transport: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Schema.String),
  deviceId: Schema.String,
  devices: Schema.Array(
    Schema.Struct({
      deviceId: Schema.String,
      name: Schema.NullOr(Schema.String),
      lastSeenAt: Schema.NullOr(Schema.Number),
    }),
  ),
  lastSyncedAt: Schema.NullOr(Schema.Number),
  lastError: Schema.NullOr(Schema.String),
  pendingOps: Schema.Number,
  syncing: Schema.Boolean,
});
export type MemorySyncStatus = typeof MemorySyncStatus.Type;

/** Null when another process held the consolidation lease. */
export const MemoryConsolidateResult = Schema.NullOr(
  Schema.Struct({
    merged: Schema.Number,
    contradictions: Schema.Number,
    distilled: Schema.Number,
    archived: Schema.Number,
    assocPruned: Schema.Number,
    primerRebuilt: Schema.Boolean,
  }),
);
export type MemoryConsolidateResult = typeof MemoryConsolidateResult.Type;

export const MemoryCaptureItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  status: Schema.Literals(["added", "superseded", "reinforced"]),
  /** Memories this one replaced; undo brings their text back. */
  supersededIds: Schema.Array(Schema.String),
});
export type MemoryCaptureItem = typeof MemoryCaptureItem.Type;

/** Passive capture wrote memory from a user message in this thread. */
export const MemoryCaptureEvent = Schema.Struct({
  threadId: ThreadId,
  items: Schema.Array(MemoryCaptureItem),
  at: Schema.Number,
});
export type MemoryCaptureEvent = typeof MemoryCaptureEvent.Type;

/** Hand back a capture event's items: added ones are erased, replaced ones come back. */
export const MemoryUndoCaptureInput = Schema.Struct({
  items: Schema.Array(MemoryCaptureItem),
});
export type MemoryUndoCaptureInput = typeof MemoryUndoCaptureInput.Type;

/** A statement found in past chats. Not memory until the user keeps it. */
export const MemoryInboxCandidate = Schema.Struct({
  hash: Schema.String,
  statement: Schema.String,
  kind: MemoryKind,
  scope: Schema.String,
  /** The scanner that found it, such as `claude-code` or `codex`. */
  source: Schema.String,
  quote: Schema.NullOr(Schema.String),
  /** Distinct chats that said it. */
  sessions: Schema.Number,
  score: Schema.Number,
  at: Schema.Number,
});
export type MemoryInboxCandidate = typeof MemoryInboxCandidate.Type;

/** One decision only the user can make. Mirrors `CheckupCard` in `@vixi/memory`'s `core/inbox.ts`. */
export const MemoryCheckupCard = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("memory"),
    id: Schema.String,
    reason: Schema.Literals([
      "disputed",
      "dismissed",
      "stale",
      "fading",
      "pin_due",
      "pin_overflow",
    ]),
    memory: MemoryItem,
  }),
  Schema.Struct({
    type: Schema.Literal("candidate"),
    id: Schema.String,
    item: Schema.Struct({
      ...MemoryInboxCandidate.fields,
      id: Schema.String,
      state: Schema.Literals(["pending", "snoozed", "kept", "forgotten"]),
    }),
  }),
]);
export type MemoryCheckupCard = typeof MemoryCheckupCard.Type;

export const MemoryCheckupAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["keep", "forget", "snooze"]),
    id: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("edit"),
    id: TrimmedNonEmptyString,
    statement: TrimmedNonEmptyString,
  }),
  Schema.Struct({ type: Schema.Literal("undo"), undoToken: TrimmedNonEmptyString }),
]);
export type MemoryCheckupAction = typeof MemoryCheckupAction.Type;

export const MemoryCheckupResult = Schema.Struct({
  /** The queue after the action. */
  cards: Schema.Array(MemoryCheckupCard),
  memory: Schema.NullOr(MemoryItem),
  /** Pass to `undo`; null when there is nothing to take back. */
  undoToken: Schema.NullOr(Schema.String),
});
export type MemoryCheckupResult = typeof MemoryCheckupResult.Type;

export const MemoryBootstrapInput = Schema.Struct({
  /** Queues what was found for Checkup. Without it the scan is a preview and writes nothing. */
  apply: Schema.optional(Schema.Boolean),
  /** Scanner names; every available source when omitted. */
  sources: Schema.optional(Schema.Array(Schema.String)),
});
export type MemoryBootstrapInput = typeof MemoryBootstrapInput.Type;

export const MemoryBootstrapResult = Schema.Struct({
  applied: Schema.Boolean,
  sources: Schema.Array(
    Schema.Struct({
      source: Schema.String,
      sessions: Schema.Number,
      candidates: Schema.Number,
    }),
  ),
  candidates: Schema.Array(MemoryInboxCandidate),
  /** Items new to the queue; 0 for a preview. */
  added: Schema.Number,
});
export type MemoryBootstrapResult = typeof MemoryBootstrapResult.Type;
