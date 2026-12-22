import type { WeightTier } from "./plasticity.ts";
import type { DomainId } from "./schema.ts";
import type { MemoryKind } from "./ops.ts";
import type { MemoryState } from "./views.ts";

export interface GraphSnapshotOptions {
  /** Also include superseded, archived and compressed memories, as time-lapse replay needs. */
  readonly history?: boolean | undefined;
}

/** One snapshot of the graph for the map: small enough to send whole (Tier 2 is culled client-side). */
export interface GraphSnapshot {
  readonly revision: number;
  /** Always empty since schema v3; kept so older clients still decode a snapshot. */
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
  /** Where the user placed it, else this device's automatic layout; null until either exists. */
  readonly x: number | null;
  readonly y: number | null;
  /** Sum of the weights of the active memories that mention it. */
  readonly mass: number;
  /** Epoch ms; 0 for the seeded self entity. */
  readonly createdAt: number;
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
  /** Epoch ms when it was archived. */
  readonly retractedAt: number | null;
  /** The insight that absorbed it. */
  readonly compressedInto: string | null;
  readonly disputed: boolean;
  readonly expiresAt: number | null;
  readonly reviewAt: number | null;
  /** 0 as stated, 1 for an insight distilled from other memories. */
  readonly gen: number;
  /** Truth V in [0, 1], which only evidence renews. Being recalled does not. */
  readonly truth: number;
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
