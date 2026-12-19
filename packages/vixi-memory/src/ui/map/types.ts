import type { EntityPosition, GraphSnapshot } from "../../core/graph.ts";
import type { RecallResult } from "../../core/retrieval.ts";

/** WebGL cannot read CSS variables or oklch, so the shell resolves theme tokens to hex first. */
export interface MemoryMapPalette {
  readonly background: string;
  readonly foreground: string;
  readonly muted: string;
  readonly border: string;
  readonly accent: string;
  readonly danger: string;
  /** Keyed by `GraphDomain.colorToken` (`prism.0`, `accent`, ...). */
  readonly domains: Readonly<Record<string, string>>;
  readonly dark: boolean;
}

export interface MemoryMapFilters {
  readonly domains: ReadonlySet<string> | null;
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

export interface MemoryMapProps {
  readonly graph: GraphSnapshot;
  readonly palette: MemoryMapPalette;
  readonly filters: MemoryMapFilters;
  readonly selection: MemoryMapSelection;
  readonly recall: MemoryMapRecall | null;
  readonly editMode: boolean;
  readonly onSelect: (selection: MemoryMapSelection) => void;
  readonly onMoveEntity: (position: EntityPosition) => void;
  /** After a ForceAtlas2 run converges, for entities that had no stored position. */
  readonly onPlaceEntities: (positions: ReadonlyArray<EntityPosition>) => void;
  readonly onConnect: (input: {
    readonly from: string;
    readonly to: string;
    readonly predicate: string;
  }) => void;
  /** Localized UI strings the map renders itself (predicate picker, zoom controls, empty state). */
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
  readonly empty: string;
  /** Shown instead of the map when WebGL is unavailable; falls back to `empty`. */
  readonly unsupported?: string;
}
