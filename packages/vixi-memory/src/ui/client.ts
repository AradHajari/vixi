import type {
  EntityPosition,
  GraphSnapshot,
  GraphSnapshotOptions,
  MemoryActivityEntry,
} from "../core/graph.ts";
import type {
  BootstrapOptions,
  BootstrapResult,
  CheckupAction,
  CheckupCard,
  CheckupResult,
} from "../core/inbox.ts";
import type { MemoryKind } from "../core/ops.ts";
import type { RecallResult } from "../core/retrieval.ts";
import type { MemoryDetail, MemoryStats, RememberResult } from "../core/store.ts";
import type { MemoryState, MemoryView } from "../core/views.ts";
import type { WeightTier } from "../core/plasticity.ts";
import type { MemorySyncStatus } from "../sync/types.ts";

export type { MemoryActivityEntry, MemorySyncStatus };

/**
 * Everything the Memory UI needs, so one `<MemoryApp>` runs inside a host app (over its RPCs) and in
 * the standalone localhost UI (over HTTP). Implementations must keep `explain` free of writes.
 */
export interface MemoryClient {
  list(input: MemoryListQuery): Promise<{
    readonly items: ReadonlyArray<MemoryView>;
    readonly total: number;
    readonly stats: MemoryStats;
  }>;
  get(id: string): Promise<MemoryDetail | null>;
  graph(options?: GraphSnapshotOptions): Promise<GraphSnapshot>;
  explain(input: MemoryExplainQuery): Promise<RecallResult & { readonly dryRun: true }>;
  primer(): Promise<{
    readonly text: string;
    readonly ids: ReadonlyArray<string>;
    readonly tokens: number;
  }>;
  activity(limit: number): Promise<ReadonlyArray<MemoryActivityEntry>>;
  remember(input: {
    readonly statement: string;
    readonly kind?: MemoryKind;
    readonly pin?: boolean;
  }): Promise<RememberResult>;
  correct(id: string, statement: string): Promise<RememberResult>;
  action(id: string, action: MemoryAction): Promise<MemoryView | null>;
  moveEntity(id: string, x: number, y: number): Promise<void>;
  /** Persists many positions at once, after a layout run. */
  placeEntities(positions: ReadonlyArray<EntityPosition>): Promise<void>;
  // Hosts implement the optional methods as they gain support; hide a feature whose method is absent.
  /** Stores automatic layout on this device only, unlike `moveEntity`, which syncs. */
  saveLocalLayout?(positions: ReadonlyArray<EntityPosition>): Promise<void>;
  resetLocalLayout?(): Promise<void>;
  /** At most `CHECKUP_MAX_CARDS` cards, most urgent first. */
  checkup?(): Promise<ReadonlyArray<CheckupCard>>;
  resolveCheckup?(action: CheckupAction): Promise<CheckupResult>;
  /** Scans past chats into the inbox. Previews unless `apply` is set. */
  bootstrap?(options?: BootstrapOptions): Promise<BootstrapResult>;
  connect(input: {
    readonly from: string;
    readonly to: string;
    readonly predicate: string;
  }): Promise<void>;
  syncStatus(): Promise<MemorySyncStatus | null>;
  syncNow(): Promise<MemorySyncStatus | null>;
  /** Calls back whenever the store changes, from this surface or any other process. */
  subscribe(onChange: () => void): () => void;
}

export type MemoryAction = "pin" | "unpin" | "boost" | "decay" | "archive" | "restore" | "erase";

export interface MemoryListQuery {
  readonly query?: string;
  readonly states?: ReadonlyArray<MemoryState>;
  readonly kinds?: ReadonlyArray<MemoryKind>;
  readonly tiers?: ReadonlyArray<WeightTier>;
  readonly limit?: number;
  readonly offset?: number;
}

export interface MemoryExplainQuery {
  readonly query: string;
  readonly budget?: number;
  readonly whyNot?: string;
}
