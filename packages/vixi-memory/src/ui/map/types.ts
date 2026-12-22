import type { EntityPosition, GraphSnapshot } from "../../core/graph.ts";
import type { RecallResult } from "../../core/retrieval.ts";
import type { ReplayTimeline } from "./replay.ts";
import type { Topology } from "./topology.ts";

/** WebGL cannot read CSS variables or oklch, so the shell resolves theme tokens to hex first. */
export interface MemoryMapPalette {
  readonly background: string;
  readonly foreground: string;
  readonly muted: string;
  readonly border: string;
  readonly accent: string;
  readonly danger: string;
  /** Hues for memory clusters; a cluster picks one by hashing its id. */
  readonly clusters: ReadonlyArray<string>;
  readonly dark: boolean;
}

export interface MemoryMapFilters {
  readonly scopes: ReadonlySet<string> | null;
  readonly minWeight: number;
  /** Bi-temporal "as of" time from the Timeline scrubber; null = now. */
  readonly asOf: number | null;
}

export type MemoryMapSelection =
  | { readonly kind: "memory"; readonly id: string }
  | { readonly kind: "entity"; readonly id: string }
  | { readonly kind: "link"; readonly id: string }
  | null;

export interface MemoryMapRecall {
  readonly result: RecallResult;
  /** PPR iteration shown by the scrubber, 0..result.iterations.length-1. */
  readonly iteration: number;
}

/**
 * What the map remembers between mounts, such as switching to the List tab and back. Owned by the
 * app and mutated by the map.
 */
export interface MemoryMapSession {
  readonly positions: Map<string, { readonly x: number; readonly y: number }>;
  /** The stored position last seen per entity, to tell a move made elsewhere from our own. */
  readonly stored: Map<string, string>;
  topology: Topology;
}

export interface MemoryMapProps {
  readonly graph: GraphSnapshot;
  readonly session: MemoryMapSession;
  readonly palette: MemoryMapPalette;
  readonly filters: MemoryMapFilters;
  readonly selection: MemoryMapSelection;
  readonly recall: MemoryMapRecall | null;
  readonly editMode: boolean;
  /** Plays the history in `graph` back; null shows the present. */
  readonly timeline: ReplayTimeline | null;
  readonly onSelect: (selection: MemoryMapSelection) => void;
  /** After the user drags an entity. */
  readonly onMoveEntity: (position: EntityPosition) => void;
  /** After an automatic layout, which is worth storing on this device only. */
  readonly onPlaceEntities: (positions: ReadonlyArray<EntityPosition>) => void;
  readonly onConnect: (input: {
    readonly from: string;
    readonly to: string;
    readonly predicate: string;
  }) => void;
  /** A few words about the whole map, shown beside its layout buttons. */
  readonly caption?: string | undefined;
  /** Localized UI strings the map renders itself (predicate picker, zoom controls, replay). */
  readonly labels: MemoryMapLabels;
}

export interface MemoryMapLabels {
  readonly connectTitle: string;
  /** Starts a tap-to-connect from the selected entity in edit mode (the touch path; mouse can also Alt-drag). */
  readonly connectStart: string;
  /** Shown while waiting for the target entity of a tap-to-connect. */
  readonly connectHint: string;
  readonly predicatePlaceholder: string;
  readonly connect: string;
  readonly cancel: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly fit: string;
  readonly tidy: string;
  readonly undoTidy: string;
  /** Shown instead of the map when WebGL is unavailable. */
  readonly unsupported: string;
  readonly play: string;
  readonly pause: string;
  readonly speed: string;
  readonly scrubber: string;
  readonly activeMemories: (count: number) => string;
}
