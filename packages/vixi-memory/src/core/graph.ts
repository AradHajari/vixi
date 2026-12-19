import type { WeightTier } from "./plasticity.ts";
import type { DomainId } from "./schema.ts";
import type { MemoryKind } from "./ops.ts";
import type { MemoryState } from "./views.ts";

/** One snapshot of the graph for the map: small enough to send whole (Tier 2 is culled client-side). */
export interface GraphSnapshot {
  readonly revision: number;
  readonly domains: ReadonlyArray<GraphDomain>;
  readonly entities: ReadonlyArray<GraphEntity>;
  readonly links: ReadonlyArray<GraphLink>;
  readonly memories: ReadonlyArray<GraphMemory>;
}

export interface GraphDomain {
  readonly id: DomainId;
  readonly name: string;
  readonly angle: number;
  readonly colorToken: string;
}

export interface GraphEntity {
  readonly id: string;
  readonly name: string;
  readonly etype: string;
  readonly domainId: DomainId | null;
  readonly parentId: string | null;
  /** Persisted layout position, null until the first layout run. */
  readonly x: number | null;
  readonly y: number | null;
  /** Sum of the weights of the active memories that mention it. */
  readonly mass: number;
}

export interface GraphLink {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** `ASSOC` (Hebbian), `REL` (predicate), `PART_OF`, ... */
  readonly type: string;
  readonly predicate: string | null;
  readonly weight: number;
}

export interface GraphMemory {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly state: MemoryState;
  readonly scope: string;
  readonly weight: number;
  readonly tier: WeightTier;
  readonly pinned: boolean;
  readonly validFrom: number;
  readonly validTo: number | null;
  readonly entityIds: ReadonlyArray<string>;
}

/** One op from the log, summarized for the Activity view. */
export interface MemoryActivityEntry {
  readonly hlc: string;
  readonly at: number;
  readonly type: string;
  readonly deviceId: string;
  readonly memoryId: string | null;
  readonly summary: string;
}

export interface EntityPosition {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}
