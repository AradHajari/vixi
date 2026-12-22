import { createEdgeCurveProgram } from "@sigma/edge-curve";
import { createNodeBorderProgram } from "@sigma/node-border";
import Flatbush from "flatbush";
import { MultiGraph } from "graphology";
import Sigma from "sigma";
import {
  type EdgeProgramType,
  EdgeRectangleProgram,
  type NodeHoverDrawingFunction,
  type NodeLabelDrawingFunction,
} from "sigma/rendering";
import type { EdgeDisplayData, MouseCoords, NodeDisplayData } from "sigma/types";

import type {
  EntityPosition,
  GraphEntity,
  GraphLink,
  GraphMemory,
  GraphSnapshot,
} from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";
import { arrange } from "./arrange.ts";
import { HaloTexture } from "./halos.ts";
import {
  boundsOf,
  clamp,
  entityAppearance,
  entityFootprints,
  FORCED_VISIBILITY,
  frameOf,
  glColor,
  haloAlpha,
  LEVEL_THRESHOLDS,
  levelFor,
  Lru,
  type MapLevel,
  memoryAppearance,
  mixHex,
  placeMemories,
  type Point,
  REPLAY_VISIBILITY,
  validAt,
  withAlpha,
  type Zoom,
  zoomAt,
} from "./layout.ts";
import { poseAt, type Replay, type ReplayPose } from "./replay.ts";
import {
  buildTopology,
  type Community,
  hashId,
  projectEntities,
  type Tie,
  tiedEntities,
  tieId,
  visibleGraph,
} from "./topology.ts";
import { tween } from "./tween.ts";
import type {
  MemoryMapFilters,
  MemoryMapPalette,
  MemoryMapRecall,
  MemoryMapSelection,
  MemoryMapSession,
} from "./types.ts";

export const MAX_MEMORY_NODES = 2000;
/** Main-thread time a layout may take per frame, and before the first frame. */
const LAYOUT_SLICE_MS = 10;
const LAYOUT_FIRST_SLICE_MS = 40;
const TIDY_MS = 600;
const CAMERA_MS = 420;
const RECALL_PADDING = 0.15;
const RECALL_SEEDS = 5;
const VIEWPORT_DEBOUNCE_MS = 140;
const MIN_CAMERA_RATIO = 0.02;
/** Deepest zoom, in pixels per graph unit; well past Micro so individual memories are legible. */
const MAX_ZOOM_PX = LEVEL_THRESHOLDS.micro * 6;
/** Height of the controls floating over the top of the map. */
const TOP_CONTROLS_PX = 56;
/** Keeps the framed map clear of the controls floating over its top and bottom. */
const STAGE_PADDING = 64;
/** Halos glow stronger on a dark canvas, where the same alpha reads as fainter. */
const DARK_HALO_GAIN = 1.7;
const LABEL_CELL_PX = 120;
/** Candidates sigma proposes per cell; `#flushLabels` then drops the ones that collide. */
const LABELS_PER_CELL: Record<MapLevel, number> = { macro: 1, meso: 6, micro: 12 };
const LABEL_FONT =
  '"Inter", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
/** A press that moves less than this is a click, not a pan. */
const PAN_TOLERANCE_PX = 4;

type NodeAttrs = {
  x: number;
  y: number;
  kind: "entity" | "memory";
  label: string;
};

type EdgeAttrs = {
  /** `tie` joins two entities; `filament` joins a memory (`from`) to an entity it mentions. */
  kind: "tie" | "filament";
  type: "curve" | "line";
  weight: number;
  forest: boolean;
  curvature: number;
  from: string;
  to: string;
};

type NodeOutput = Partial<NodeDisplayData> & { borderSize: number; borderColor: string };

interface LabelRequest {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly height: number;
  readonly color: string;
  readonly centered: boolean;
  readonly priority: number;
  /** Always drawn: on the node's other side, ending here, when its usual place is taken. */
  readonly flipX?: number;
}

export interface ConnectLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface MapSceneCallbacks {
  readonly onSelect: (selection: MemoryMapSelection) => void;
  readonly onMoveEntity: (position: EntityPosition) => void;
  readonly onPlaceEntities: (positions: ReadonlyArray<EntityPosition>) => void;
  readonly onConnectDrag: (line: ConnectLine | null) => void;
  readonly onConnectDrop: (request: { from: string; to: string; x: number; y: number }) => void;
  /** Whether the last Tidy can still be undone. */
  readonly onUndoTidy: (available: boolean) => void;
}

export interface MapSceneState {
  readonly graph: GraphSnapshot;
  readonly palette: MemoryMapPalette;
  readonly filters: MemoryMapFilters;
  readonly selection: MemoryMapSelection;
  readonly recall: MemoryMapRecall | null;
  readonly editMode: boolean;
  /** Entity awaiting a connect target: the next click on another entity requests a connection. */
  readonly pendingConnect: string | null;
}

interface Index {
  readonly entities: Map<string, GraphEntity>;
  readonly memories: Map<string, GraphMemory>;
  readonly links: Map<string, GraphLink>;
  /** Strongest explicit link per entity pair, by `tieId`. */
  readonly linkByTie: Map<string, GraphLink>;
  readonly ties: Map<string, Tie>;
  readonly neighbors: Map<string, Set<string>>;
  readonly pinnedEntities: Set<string>;
}

interface RecallView {
  readonly inResult: Set<string>;
  readonly activation: Map<string, number>;
  readonly seeds: Set<string>;
  readonly included: Set<string>;
}

interface WorldView {
  readonly center: Point;
  /** Graph units across the viewport's framed square. */
  readonly span: number;
}

const LINK_RANK: Readonly<Record<string, number>> = { REL: 2, PART_OF: 1 };

const curvatureFor = (id: string) => {
  const hash = hashId(id);
  return (hash & 1 ? 1 : -1) * (0.08 + ((hash >>> 1) % 10) / 100);
};

const truncate = (text: string, max = 48) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const buildIndex = (graph: GraphSnapshot, ties: ReadonlyArray<Tie>): Index => {
  const neighbors = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const set = neighbors.get(from);
      if (set) set.add(to);
      else neighbors.set(from, new Set([to]));
    }
  };
  for (const tie of ties) connect(tie.a, tie.b);
  const linkByTie = new Map<string, GraphLink>();
  for (const link of graph.links) {
    const id = tieId(link.from, link.to);
    const rank = (candidate: GraphLink) => (LINK_RANK[candidate.type] ?? 0) + candidate.weight;
    const current = linkByTie.get(id);
    if (!current || rank(link) > rank(current)) linkByTie.set(id, link);
  }
  const pinnedEntities = new Set<string>();
  for (const memory of graph.memories) {
    for (const entityId of memory.entityIds) {
      connect(memory.id, entityId);
      if (memory.pinned) pinnedEntities.add(entityId);
    }
  }
  return {
    entities: new Map(graph.entities.map((entity) => [entity.id, entity])),
    memories: new Map(graph.memories.map((memory) => [memory.id, memory])),
    links: new Map(graph.links.map((link) => [link.id, link])),
    linkByTie,
    ties: new Map(ties.map((tie) => [tie.id, tie])),
    neighbors,
    pinnedEntities,
  };
};

const EMPTY_GRAPH: GraphSnapshot = {
  revision: -1,
  domains: [],
  entities: [],
  links: [],
  memories: [],
};

const storedKey = (point: Point) => `${point.x},${point.y}`;
const roundPoint = (point: Point): Point => ({ x: Math.round(point.x), y: Math.round(point.y) });

/** Imperative owner of the sigma renderer, its graphology graph and the layout. */
export class MapScene {
  readonly #container: HTMLElement;
  readonly #callbacks: MapSceneCallbacks;
  readonly #session: MemoryMapSession;
  readonly #graph = new MultiGraph<NodeAttrs, EdgeAttrs>({ allowSelfLoops: false });
  readonly #sigma: Sigma<NodeAttrs, EdgeAttrs>;
  readonly #haloCanvas: HTMLCanvasElement;
  readonly #halos = new HaloTexture();
  readonly #lru = new Lru<string>(MAX_MEMORY_NODES);
  readonly #textWidths = new Map<string, number>();
  /** Palette slot per cluster id. */
  readonly #clusterSlots = new Map<string, number>();

  #input: GraphSnapshot | null = null;
  #snapshot = EMPTY_GRAPH;
  #index = buildIndex(EMPTY_GRAPH, []);
  #palette: MemoryMapPalette;
  #filters: MemoryMapFilters;
  #selection: MemoryMapSelection = null;
  #recall: MemoryMapRecall | null = null;
  #editMode = false;
  #pendingConnect: string | null = null;
  #now = Date.now();
  #replay: Replay | null = null;

  readonly #positions: MemoryMapSession["positions"];
  /** Drags sent to the store but not yet seen in a snapshot. */
  readonly #pendingMoves = new Map<string, string>();
  #memoryPositions = new Map<string, Point>();
  #memoryIds: string[] = [];
  #spatial: Flatbush | null = null;
  #forced = new Set<string>();
  #recallView: RecallView | null = null;
  #focus: Set<string> | null = null;
  /** Entities with a memory that passes the filters; null while nothing is filtered. */
  #matching: Set<string> | null = null;

  /** The graph-space square sigma normalizes to the viewport. */
  #frame: { center: Point; span: number } | null = null;
  #level: MapLevel = "macro";
  #zoom: Zoom = { px: 0, meso: 0, micro: 0 };
  #viewKey = "";
  #cameraKey = "";
  /** Set once the user pans or zooms; until then the map keeps itself framed as it grows. */
  #userCamera = false;
  #recallKey: string | null = null;
  #framingRecall = false;
  #beforeRecall: WorldView | null = null;

  #haloKey = "";
  #haloVersion = 0;
  #labels: LabelRequest[] = [];
  #hovered: string | null = null;
  #renderCount = 0;

  #cancelLayout: (() => void) | null = null;
  #cancelCamera: (() => void) | null = null;
  #cancelMotion: (() => void) | null = null;
  #beforeTidy: Map<string, Point> | null = null;
  #viewportTimer: ReturnType<typeof setTimeout> | null = null;
  #refreshPending = false;
  #drag: { node: string; moved: boolean } | null = null;
  #connectFrom: string | null = null;
  #press: Point | null = null;
  #suppressClick = false;
  #killed = false;

  constructor(
    container: HTMLElement,
    session: MemoryMapSession,
    state: MapSceneState,
    callbacks: MapSceneCallbacks,
  ) {
    this.#container = container;
    this.#callbacks = callbacks;
    this.#session = session;
    this.#positions = session.positions;
    this.#palette = state.palette;
    this.#filters = state.filters;
    this.#editMode = state.editMode;
    this.#pendingConnect = state.pendingConnect;
    this.#sigma = new Sigma(this.#graph, container, {
      allowInvalidContainer: true,
      itemSizesReference: "positions",
      zoomToSizeRatioFunction: (ratio) => ratio,
      zIndex: true,
      stagePadding: STAGE_PADDING,
      minCameraRatio: MIN_CAMERA_RATIO,
      maxCameraRatio: 4,
      enableCameraRotation: false,
      defaultNodeType: "bordered",
      defaultEdgeType: "curve",
      nodeProgramClasses: {
        bordered: createNodeBorderProgram<NodeAttrs, EdgeAttrs>({
          borders: [
            {
              size: { attribute: "borderSize", defaultValue: 0 },
              color: { attribute: "borderColor" },
            },
            { size: { fill: true }, color: { attribute: "color" } },
          ],
        }),
      },
      edgeProgramClasses: {
        curve: createEdgeCurveProgram<NodeAttrs, EdgeAttrs>(),
        line: EdgeRectangleProgram as EdgeProgramType<NodeAttrs, EdgeAttrs>,
      },
      labelFont: LABEL_FONT,
      labelSize: 12,
      labelWeight: "500",
      labelDensity: LABELS_PER_CELL.macro,
      labelGridCellSize: LABEL_CELL_PX,
      labelRenderedSizeThreshold: 0,
      minEdgeThickness: 0.5,
      enableEdgeEvents: false,
      defaultDrawNodeLabel: this.#queueLabel,
      defaultDrawNodeHover: this.#drawHover,
      nodeReducer: (node, data) => this.#reduceNode(node, data),
      edgeReducer: (_edge, data) => this.#reduceEdge(data),
    });
    this.#haloCanvas = this.#sigma.createCanvas("vmHalos", {
      beforeLayer: "edges",
      style: { pointerEvents: "none", inset: "0", width: "100%", height: "100%" },
    });
    this.#bindEvents();
    this.setGraph(state.graph);
    this.setSelection(state.selection);
    this.setRecall(state.recall);
    this.#onCamera();
  }

  /** Frames drawn since the scene was created. It must not move while nothing happens. */
  get renderCount() {
    return this.#renderCount;
  }

  /** Times the halo texture was repainted; panning and zooming must not move it. */
  get haloBuilds() {
    return this.#halos.builds;
  }

  /**
   * Pixels per graph unit. Computed from the frame rather than read back from sigma, which only
   * learns about a new frame on its next render.
   */
  get pxPerUnit() {
    const { width, height } = this.#sigma.getDimensions();
    return (Math.min(width, height) - 2 * STAGE_PADDING) / this.#worldView().span;
  }

  kill() {
    if (this.#killed) return;
    this.#killed = true;
    this.#cancelLayout?.();
    this.#cancelCamera?.();
    this.#cancelMotion?.();
    if (this.#viewportTimer) clearTimeout(this.#viewportTimer);
    const container = this.#container;
    container.removeEventListener("wheel", this.#onWheel, true);
    container.removeEventListener("pointermove", this.#onPan, true);
    container.removeEventListener("pointerdown", this.#onPress, true);
    this.#sigma.kill();
    this.#graph.clear();
  }

  resize() {
    this.#sigma.resize();
    this.#onCamera();
    // The recall panel opens over the bottom of the map, so its framing has to follow the new size.
    if (this.#framingRecall) this.#frameRecall();
    this.#requestRefresh();
  }

  zoomIn() {
    this.#zoomBy(1 / 1.6);
  }

  zoomOut() {
    this.#zoomBy(1.6);
  }

  fit() {
    this.#releaseCamera();
    this.#userCamera = false;
    this.#reframe(true);
    this.#fitCamera();
  }

  /** Lays the whole map out again from scratch. */
  tidy() {
    if (this.#positions.size === 0) return;
    this.#cancelLayout?.();
    const before = new Map(this.#positions);
    this.#arrange(new Map(), (target) => {
      this.#beforeTidy = before;
      this.#callbacks.onUndoTidy(true);
      this.#moveTo(target);
    });
  }

  undoTidy() {
    const before = this.#beforeTidy;
    if (!before) return;
    this.#forgetTidy();
    // Entities that arrived after the tidy stay where they are.
    this.#moveTo(new Map([...this.#positions, ...before]));
  }

  setReplay(replay: Replay | null) {
    const current = this.#replay;
    if (replay?.timeline === current?.timeline && replay?.position === current?.position) return;
    this.#replay = replay;
    if (!replay || !current) this.#scheduleViewportQuery(0);
    if (replay && !current) this.fit();
    this.#requestRefresh();
  }

  setPalette(palette: MemoryMapPalette) {
    if (palette === this.#palette) return;
    this.#palette = palette;
    this.#haloVersion += 1;
    this.#requestRefresh();
  }

  setFilters(filters: MemoryMapFilters) {
    const current = this.#filters;
    if (
      filters.scopes === current.scopes &&
      filters.minWeight === current.minWeight &&
      filters.asOf === current.asOf
    ) {
      return;
    }
    this.#filters = filters;
    this.#now = Date.now();
    this.#matching = this.#computeMatching();
    this.#haloVersion += 1;
    this.#requestRefresh();
    this.#scheduleViewportQuery(0);
  }

  setEditMode(editMode: boolean) {
    if (editMode === this.#editMode) return;
    this.#editMode = editMode;
    if (!editMode) {
      this.#drag = null;
      this.#connectFrom = null;
      this.#callbacks.onConnectDrag(null);
    }
    this.#applyEdgeEvents();
  }

  update(state: MapSceneState) {
    this.setGraph(state.graph);
    this.setPalette(state.palette);
    this.setFilters(state.filters);
    this.setSelection(state.selection);
    this.setRecall(state.recall);
    this.setEditMode(state.editMode);
    this.#pendingConnect = state.pendingConnect;
  }

  setSelection(selection: MemoryMapSelection) {
    const current = this.#selection;
    if (selection?.kind === current?.kind && selection?.id === current?.id) return;
    this.#selection = selection;
    this.#focus = this.#computeFocus();
    this.#syncForced();
    this.#syncTies();
    this.#requestRefresh();
  }

  setRecall(recall: MemoryMapRecall | null) {
    const current = this.#recall;
    if (recall?.result === current?.result && recall?.iteration === current?.iteration) return;
    this.#recall = recall;
    this.#recallView = recall ? this.#computeRecall(recall) : null;
    this.#syncForced();
    this.#requestRefresh();

    // Stepping through iterations keeps the result, and asking "why not" repeats it: neither moves
    // the camera.
    const key = recall
      ? [...this.#recallTargets(recall)].sort().join("|") + `\u0000${recall.result.query}`
      : null;
    if (key === this.#recallKey) return;
    this.#recallKey = key;
    if (key !== null) {
      this.#beforeRecall ??= this.#worldView();
      this.#framingRecall = true;
      this.#frameRecall();
    } else {
      const previous = this.#beforeRecall;
      this.#beforeRecall = null;
      this.#framingRecall = false;
      if (previous) this.#animateCamera(() => previous);
    }
  }

  setGraph(input: GraphSnapshot) {
    const shown = this.#input;
    if (
      shown === input ||
      (shown?.revision === input.revision &&
        shown.memories.length === input.memories.length &&
        shown.entities.length === input.entities.length)
    ) {
      return;
    }
    this.#input = input;
    this.#cancelMotion?.();
    this.#cancelLayout?.();
    const snapshot = visibleGraph(input);
    this.#snapshot = snapshot;
    this.#session.topology = buildTopology(snapshot, this.#session.topology);
    this.#assignClusterSlots();
    const index = buildIndex(snapshot, this.#session.topology.ties);
    this.#index = index;
    this.#now = Date.now();
    this.#adoptStoredPositions(snapshot);

    for (const node of this.#graph.nodes()) {
      const { kind } = this.#graph.getNodeAttributes(node);
      if (kind === "entity" ? index.entities.has(node) : index.memories.has(node)) continue;
      this.#graph.dropNode(node);
      this.#lru.delete(node);
    }
    this.#syncEntities();
    this.#graph.forEachNode((node, attrs) => {
      const memory = attrs.kind === "memory" ? index.memories.get(node) : undefined;
      if (memory && attrs.label !== truncate(memory.text)) {
        this.#graph.setNodeAttribute(node, "label", truncate(memory.text));
      }
      if (memory) this.#syncFilaments(memory);
    });

    this.#afterPositionsChanged();
    this.#matching = this.#computeMatching();
    this.#focus = this.#computeFocus();
    if (this.#recall) this.#recallView = this.#computeRecall(this.#recall);
    this.#syncForced();
    this.#syncTies();
    this.#requestRefresh();
    this.#placeArrivals();
  }

  /** A stored position wins only when it changed since we last saw it, i.e. was moved elsewhere. */
  #adoptStoredPositions(snapshot: GraphSnapshot) {
    const { stored } = this.#session;
    const ids = new Set<string>();
    for (const { id, x, y } of snapshot.entities) {
      ids.add(id);
      if (x === null || y === null) continue;
      const key = storedKey({ x, y });
      const pending = this.#pendingMoves.get(id);
      if (pending === key) this.#pendingMoves.delete(id);
      if (stored.get(id) !== key && (pending === undefined || !this.#positions.has(id))) {
        if (this.#drag?.node !== id) this.#positions.set(id, { x, y });
      }
      stored.set(id, key);
    }
    for (const id of this.#positions.keys()) {
      if (ids.has(id)) continue;
      this.#positions.delete(id);
      this.#pendingMoves.delete(id);
      stored.delete(id);
    }
  }

  /** Puts entities without a position on the map; everything already there holds still. */
  #placeArrivals() {
    const arrivals = this.#snapshot.entities.filter((entity) => !this.#positions.has(entity.id));
    if (arrivals.length === 0) return;
    // Replay also shows entities only retired memories mention; their spots are not worth storing.
    const active = new Set(
      this.#snapshot.memories.flatMap((memory) =>
        memory.state === "active" ? memory.entityIds : [],
      ),
    );
    const linked = new Set(this.#snapshot.links.flatMap((link) => [link.from, link.to]));
    this.#arrange(this.#positions, (placed) => {
      const first = this.#positions.size === 0;
      const saved: EntityPosition[] = [];
      for (const { id } of arrivals) {
        const point = roundPoint(placed.get(id)!);
        this.#positions.set(id, point);
        if (!active.has(id) && !linked.has(id)) continue;
        saved.push({ id, ...point });
      }
      this.#syncEntities();
      this.#syncTies();
      for (const id of this.#graph.filterNodes((_, attrs) => attrs.kind === "memory")) {
        this.#syncFilaments(this.#index.memories.get(id)!);
      }
      this.#afterPositionsChanged(first);
      this.#syncForced();
      this.#requestRefresh();
      if (saved.length > 0) this.#callbacks.onPlaceEntities(saved);
    });
  }

  /** Runs the layout in slices, on frames only while it is running. */
  #arrange(placed: ReadonlyMap<string, Point>, onDone: (positions: Map<string, Point>) => void) {
    const footprints = entityFootprints(this.#snapshot);
    const run = arrange({
      nodes: this.#snapshot.entities.map((entity) => ({
        id: entity.id,
        mass: entity.mass,
        radius: footprints.get(entity.id) ?? 0,
      })),
      edges: projectEntities(this.#snapshot, true),
      placed,
    });
    let frame = 0;
    const slice = (budget: number) => {
      const deadline = performance.now() + budget;
      for (;;) {
        const step = run.next();
        if (step.done) {
          this.#cancelLayout = null;
          onDone(step.value);
          return;
        }
        if (performance.now() >= deadline) break;
      }
      frame = requestAnimationFrame(() => slice(LAYOUT_SLICE_MS));
    };
    this.#cancelLayout = () => {
      cancelAnimationFrame(frame);
      this.#cancelLayout = null;
    };
    slice(LAYOUT_FIRST_SLICE_MS);
  }

  /** Slides every entity, and the memories around it, to `target` while the camera refits. */
  #moveTo(target: ReadonlyMap<string, Point>) {
    this.#cancelMotion?.();
    const graph = this.#graph;
    const from = new Map(
      graph.mapNodes((node, attrs) => [node, { x: attrs.x, y: attrs.y }] as const),
    );
    const saved: EntityPosition[] = [];
    for (const [id, point] of target) {
      if (!this.#index.entities.has(id)) continue;
      const rounded = roundPoint(point);
      this.#positions.set(id, rounded);
      saved.push({ id, ...rounded });
    }
    this.#indexMemories();
    const to = new Map([...this.#memoryPositions, ...this.#positions]);
    this.#releaseCamera();
    this.#userCamera = false;
    this.#reframe(true);
    this.#fitCamera(TIDY_MS);
    this.#cancelMotion = tween(
      TIDY_MS,
      (progress) => {
        this.#haloVersion += 1;
        graph.updateEachNodeAttributes(
          (node, attrs) => {
            const a = from.get(node);
            const b = to.get(node);
            if (!a || !b) return attrs;
            return { ...attrs, x: lerp(a.x, b.x, progress), y: lerp(a.y, b.y, progress) };
          },
          { attributes: ["x", "y"] },
        );
      },
      () => {
        this.#cancelMotion = null;
        this.#scheduleViewportQuery(0);
      },
    );
    this.#callbacks.onPlaceEntities(saved);
  }

  #forgetTidy() {
    if (!this.#beforeTidy) return;
    this.#beforeTidy = null;
    this.#callbacks.onUndoTidy(false);
  }

  #syncEntities() {
    const graph = this.#graph;
    for (const entity of this.#snapshot.entities) {
      const point = this.#positions.get(entity.id);
      if (!point) continue;
      if (!graph.hasNode(entity.id)) {
        graph.addNode(entity.id, { ...point, kind: "entity", label: entity.name });
        continue;
      }
      const { x, y, label } = graph.getNodeAttributes(entity.id);
      if (x !== point.x || y !== point.y || label !== entity.name) {
        graph.mergeNodeAttributes(entity.id, { ...point, label: entity.name });
      }
    }
  }

  /** Keeps the drawn ties, plus every tie of the selected entity or link, in the sigma graph. */
  #syncTies() {
    const graph = this.#graph;
    const selection = this.#selection;
    const link = selection?.kind === "link" ? this.#index.links.get(selection.id) : undefined;
    const selectedTie = link ? tieId(link.from, link.to) : null;
    const wanted = new Set<string>();
    const add = (id: string, a: string, b: string, weight: number, forest: boolean) => {
      if (!graph.hasNode(a) || !graph.hasNode(b)) return;
      wanted.add(id);
      const attrs: EdgeAttrs = {
        kind: "tie",
        type: "curve",
        weight,
        forest,
        curvature: curvatureFor(id),
        from: a,
        to: b,
      };
      if (!graph.hasEdge(id)) graph.addEdgeWithKey(id, a, b, attrs);
      else if (
        graph.getEdgeAttribute(id, "weight") !== weight ||
        graph.getEdgeAttribute(id, "forest") !== forest
      ) {
        graph.mergeEdgeAttributes(id, attrs);
      }
    };
    for (const tie of this.#index.ties.values()) {
      const selected = tie.id === selectedTie || tie.a === selection?.id || tie.b === selection?.id;
      if (tie.drawn || selected) add(tie.id, tie.a, tie.b, tie.weight, tie.forest);
    }
    // A learned association has no tie of its own, but it can still be selected from a card.
    if (link && selectedTie !== null && !wanted.has(selectedTie)) {
      add(selectedTie, link.from, link.to, link.weight, false);
    }
    for (const edge of graph.edges()) {
      if (graph.getEdgeAttribute(edge, "kind") === "tie" && !wanted.has(edge)) graph.dropEdge(edge);
    }
  }

  #syncFilaments(memory: GraphMemory) {
    const graph = this.#graph;
    const tied = tiedEntities(memory);
    const targets = new Set(tied.length > 0 ? tied : memory.entityIds);
    for (const id of targets) {
      const key = `${memory.id}>${id}`;
      if (!graph.hasNode(id) || graph.hasEdge(key)) continue;
      graph.addEdgeWithKey(key, memory.id, id, {
        kind: "filament",
        type: "line",
        weight: memory.weight,
        forest: false,
        curvature: 0,
        from: memory.id,
        to: id,
      });
    }
    for (const edge of graph.edges(memory.id)) {
      if (!targets.has(graph.getEdgeAttribute(edge, "to"))) graph.dropEdge(edge);
    }
  }

  #indexMemories() {
    this.#memoryPositions = placeMemories(this.#snapshot, this.#positions);
    this.#memoryIds = [...this.#memoryPositions.keys()];
    this.#spatial = null;
    if (this.#memoryIds.length === 0) return;
    const spatial = new Flatbush(this.#memoryIds.length);
    for (const id of this.#memoryIds) {
      const point = this.#memoryPositions.get(id)!;
      spatial.add(point.x, point.y, point.x, point.y);
    }
    spatial.finish();
    this.#spatial = spatial;
  }

  #afterPositionsChanged(first = false) {
    this.#indexMemories();
    this.#graph.forEachNode((node, attrs) => {
      if (attrs.kind !== "memory") return;
      const point = this.#memoryPositions.get(node);
      if (point && (point.x !== attrs.x || point.y !== attrs.y)) {
        this.#graph.mergeNodeAttributes(node, point);
      }
    });
    this.#haloVersion += 1;
    const grew = this.#reframe(first);
    if (first) this.#setCamera(this.#frame!);
    else if (grew && !this.#userCamera && !this.#drag && !this.#framingRecall) this.#fitCamera();
    this.#scheduleViewportQuery(0);
  }

  /**
   * Fits sigma's reference square to the content while the picture on screen stays put. Without
   * `exact` it only ever grows, so small edits do not rescale the zoom limits.
   */
  #reframe(exact = false): boolean {
    const content = boundsOf([...this.#positions.values(), ...this.#memoryPositions.values()]);
    const next = frameOf(content);
    const current = this.#frame;
    if (current && !exact && content) {
      const half = current.span / 2;
      const inside =
        content.x[0] >= current.center.x - half &&
        content.x[1] <= current.center.x + half &&
        content.y[0] >= current.center.y - half &&
        content.y[1] <= current.center.y + half;
      if (inside) return false;
    }
    if (current && !content) return false;
    const view = current ? this.#worldView() : null;
    this.#frame = next;
    const half = next.span / 2;
    this.#sigma.setCustomBBox({
      x: [next.center.x - half, next.center.x + half],
      y: [next.center.y - half, next.center.y + half],
    });
    if (view) this.#setCamera(view);
    this.#requestRefresh();
    return current !== null;
  }

  #worldView(): WorldView {
    const { x, y, ratio } = this.#sigma.getCamera().getState();
    const { center, span } = this.#frame ?? frameOf(null);
    return {
      center: { x: center.x + (x - 0.5) * span, y: center.y + (y - 0.5) * span },
      span: span * ratio,
    };
  }

  #setCamera(view: WorldView) {
    const { center, span } = this.#frame ?? frameOf(null);
    this.#sigma.getCamera().setState({
      x: 0.5 + (view.center.x - center.x) / span,
      y: 0.5 + (view.center.y - center.y) / span,
      ratio: view.span / span,
    });
  }

  #animateCamera(target: () => WorldView, duration = CAMERA_MS) {
    this.#cancelCamera?.();
    const from = this.#worldView();
    this.#cancelCamera = tween(
      duration,
      (progress) => {
        const to = target();
        this.#setCamera({
          center: {
            x: lerp(from.center.x, to.center.x, progress),
            y: lerp(from.center.y, to.center.y, progress),
          },
          // Interpolating the exponent zooms at an even pace.
          span: from.span * (to.span / from.span) ** progress,
        });
      },
      () => {
        this.#cancelCamera = null;
      },
    );
  }

  #fitCamera(duration = CAMERA_MS) {
    this.#animateCamera(() => this.#frame ?? frameOf(null), duration);
  }

  #zoomBy(factor: number) {
    this.#releaseCamera();
    const view = this.#worldView();
    const camera = this.#sigma.getCamera();
    const span = this.#frame?.span ?? view.span;
    const ratio = camera.getBoundedRatio((view.span * factor) / span);
    this.#animateCamera(() => ({ center: view.center, span: ratio * span }), 220);
  }

  /** The user took over: stop moving the camera for them, and do not put it back later. */
  #releaseCamera() {
    this.#cancelCamera?.();
    this.#cancelCamera = null;
    this.#userCamera = true;
    this.#framingRecall = false;
    this.#beforeRecall = null;
  }

  readonly #onWheel = () => this.#releaseCamera();

  readonly #onPress = (event: PointerEvent) => {
    this.#press = { x: event.clientX, y: event.clientY };
  };
  readonly #onPan = (event: PointerEvent) => {
    if (event.buttons === 0 || !this.#press || this.#drag || this.#connectFrom) return;
    const { x, y } = this.#press;
    if (Math.hypot(event.clientX - x, event.clientY - y) < PAN_TOLERANCE_PX) return;
    this.#press = null;
    this.#releaseCamera();
  };

  #recallTargets({ result }: MemoryMapRecall): Set<string> {
    return new Set([
      ...result.included.map((candidate) => candidate.memory.id),
      ...result.seeds.slice(0, RECALL_SEEDS).map((seed) => seed.id),
    ]);
  }

  #frameRecall() {
    const recall = this.#recall;
    if (!recall) return;
    const points = [...this.#recallTargets(recall)].flatMap(
      (id) => this.#memoryPositions.get(id) ?? this.#positions.get(id) ?? [],
    );
    const bounds = boundsOf(points);
    if (!bounds) return;
    const { width, height } = this.#sigma.getDimensions();
    if (Math.min(width, height) <= 2 * STAGE_PADDING) return;
    const view = this.#worldView();
    const px = this.pxPerUnit;
    const before = this.#beforeRecall ?? view;
    const spanX = Math.max(1, bounds.x[1] - bounds.x[0]) * (1 + 2 * RECALL_PADDING);
    const spanY = Math.max(1, bounds.y[1] - bounds.y[0]) * (1 + 2 * RECALL_PADDING);
    // Never closer than Micro, unless the user already was.
    const target = Math.min(
      width / spanX,
      (height - TOP_CONTROLS_PX) / spanY,
      Math.max(LEVEL_THRESHOLDS.micro, (px * view.span) / before.span),
    );
    const to = {
      center: {
        x: (bounds.x[0] + bounds.x[1]) / 2,
        y: (bounds.y[0] + bounds.y[1]) / 2 + TOP_CONTROLS_PX / 2 / target,
      },
      span: (view.span * px) / target,
    };
    this.#animateCamera(() => to);
  }

  #computeFocus(): Set<string> | null {
    const selection = this.#selection;
    if (!selection) return null;
    if (selection.kind === "link") {
      const link = this.#index.links.get(selection.id);
      return link ? new Set([link.from, link.to]) : null;
    }
    return new Set([selection.id, ...(this.#index.neighbors.get(selection.id) ?? [])]);
  }

  #computeRecall(recall: MemoryMapRecall): RecallView {
    const { result } = recall;
    const inResult = new Set<string>();
    for (const seed of result.seeds) inResult.add(seed.id);
    for (const step of result.iterations) for (const item of step) inResult.add(item.id);
    for (const candidate of result.candidates) inResult.add(candidate.memory.id);
    const step =
      result.iterations[clamp(recall.iteration, 0, Math.max(0, result.iterations.length - 1))] ??
      [];
    let max = 0;
    for (const item of step) max = Math.max(max, item.a);
    return {
      inResult,
      activation: new Map(step.map((item) => [item.id, max > 0 ? item.a / max : 0])),
      seeds: new Set(result.seeds.map((seed) => seed.id)),
      included: new Set(result.included.map((candidate) => candidate.memory.id)),
    };
  }

  #computeMatching(): Set<string> | null {
    const { scopes, minWeight, asOf } = this.#filters;
    if (scopes === null && minWeight === 0 && asOf === null) return null;
    const matching = new Set<string>();
    for (const memory of this.#index.memories.values()) {
      if (this.#memoryPasses(memory)) for (const id of memory.entityIds) matching.add(id);
    }
    return matching;
  }

  /** Selected and recalled memories stay in the graph even outside the viewport or the LRU. */
  #syncForced() {
    const forced = new Set<string>();
    const selection = this.#selection;
    if (selection?.kind === "memory") forced.add(selection.id);
    for (const id of this.#recallView?.inResult ?? []) {
      if (this.#index.memories.has(id)) forced.add(id);
    }
    const previous = this.#forced;
    this.#forced = forced;
    for (const id of forced) this.#ensureMemoryNode(id);
    for (const id of previous) this.#dropMemoryNode(id);
  }

  #ensureMemoryNode(id: string) {
    if (this.#graph.hasNode(id)) return;
    const memory = this.#index.memories.get(id);
    const point = this.#memoryPositions.get(id);
    if (!memory || !point) return;
    this.#graph.addNode(id, { ...point, kind: "memory", label: truncate(memory.text) });
    this.#syncFilaments(memory);
  }

  #dropMemoryNode(id: string) {
    if (this.#forced.has(id) || this.#lru.has(id) || !this.#graph.hasNode(id)) return;
    this.#graph.dropNode(id);
  }

  #memoryPasses(memory: GraphMemory) {
    const filters = this.#filters;
    if (memory.weight < filters.minWeight) return false;
    if (filters.scopes && !filters.scopes.has(memory.scope)) return false;
    return this.#replay !== null || validAt(memory, filters.asOf, this.#now);
  }

  #poseOf(node: string): ReplayPose | null | undefined {
    const replay = this.#replay;
    if (!replay) return undefined;
    const span = replay.timeline.memories.get(node) ?? replay.timeline.entities.get(node);
    return span ? poseAt(span, replay.position) : undefined;
  }

  #entityShown(id: string) {
    return this.#matching === null || this.#replay !== null || this.#matching.has(id);
  }

  /**
   * Each cluster hashes to a hue and takes the next free one when a neighbor already has it. A
   * cluster keeps its hue while the map is open.
   */
  #assignClusterSlots() {
    const slots = this.#clusterSlots;
    const { communities } = this.#session.topology;
    const ids = new Set(communities.map((community) => community.id));
    for (const id of slots.keys()) if (!ids.has(id)) slots.delete(id);
    const count = this.#palette.clusters.length;
    for (const { id } of communities) {
      if (slots.has(id)) continue;
      const taken = new Set(slots.values());
      let slot = hashId(id) % count;
      while (taken.has(slot) && taken.size < count) slot = (slot + 1) % count;
      slots.set(id, slot);
    }
  }

  #clusterColor(community: Community) {
    const { clusters, accent } = this.#palette;
    return clusters[this.#clusterSlots.get(community.id) ?? 0] ?? accent;
  }

  #entityColor(id: string) {
    const community = this.#session.topology.communityOf.get(id);
    return community
      ? this.#clusterColor(community)
      : mixHex(this.#palette.muted, this.#palette.foreground, 0.35);
  }

  #memoryColor(memory: GraphMemory) {
    const tied = tiedEntities(memory);
    const clustered = tied.find((id) => this.#session.topology.communityOf.has(id));
    return this.#entityColor(clustered ?? tied[0] ?? "");
  }

  #scheduleViewportQuery(delay: number) {
    if (this.#viewportTimer) clearTimeout(this.#viewportTimer);
    this.#viewportTimer = setTimeout(() => {
      this.#viewportTimer = null;
      this.#queryViewport();
    }, delay);
  }

  #queryViewport() {
    if (this.#killed || !this.#spatial) return;
    if (this.#zoom.meso <= 0 && !this.#replay) return;
    const { width, height } = this.#sigma.getDimensions();
    const a = this.#sigma.viewportToGraph({ x: 0, y: 0 });
    const b = this.#sigma.viewportToGraph({ x: width, y: height });
    const marginX = Math.abs(b.x - a.x) * 0.25;
    const marginY = Math.abs(b.y - a.y) * 0.25;
    let visible = this.#spatial
      .search(
        Math.min(a.x, b.x) - marginX,
        Math.min(a.y, b.y) - marginY,
        Math.max(a.x, b.x) + marginX,
        Math.max(a.y, b.y) + marginY,
      )
      .map((i) => this.#index.memories.get(this.#memoryIds[i]!)!)
      .filter((memory) => this.#memoryPasses(memory));
    visible.sort((x, y) => x.weight - y.weight);
    if (visible.length > MAX_MEMORY_NODES) visible = visible.slice(-MAX_MEMORY_NODES);
    for (const memory of visible) {
      for (const evicted of this.#lru.touch(memory.id)) this.#dropMemoryNode(evicted);
      this.#ensureMemoryNode(memory.id);
    }
  }

  #onCamera() {
    const px = this.pxPerUnit;
    if (!(px > 0) || !Number.isFinite(px)) return;
    const level = levelFor(px, this.#level);
    const levelChanged = level !== this.#level;
    this.#level = level;
    this.#zoom = zoomAt(px);
    const { meso, micro } = this.#zoom;
    // Sizes with a pixel floor depend on the scale itself, so refresh every ~9% of zoom too.
    const key = [
      Math.round(meso * 40),
      Math.round(micro * 40),
      Math.round(Math.log2(px) * 8),
    ].join();
    if (key !== this.#viewKey) {
      this.#viewKey = key;
      this.#requestRefresh();
    }
    if (levelChanged) {
      this.#applyEdgeEvents();
      this.#sigma.setSetting("labelDensity", LABELS_PER_CELL[level]);
    }
    // Renders end up here too; only a camera that moved can bring new memories into view.
    const { center, span } = this.#worldView();
    const cameraKey = [center.x, center.y, span, px].join();
    if (cameraKey !== this.#cameraKey) {
      this.#cameraKey = cameraKey;
      if (meso > 0 || this.#replay) this.#scheduleViewportQuery(VIEWPORT_DEBOUNCE_MS);
    }
    this.#syncZoomBounds(px);
  }

  /** The frame grows with the map, so a fixed min ratio could leave Micro out of reach. */
  #syncZoomBounds(px: number) {
    const pxAtUnitRatio = px * this.#sigma.getCamera().ratio;
    if (!(pxAtUnitRatio > 0)) return;
    const min = Math.min(1, pxAtUnitRatio / MAX_ZOOM_PX);
    const current = this.#sigma.getSetting("minCameraRatio") ?? MIN_CAMERA_RATIO;
    if (Math.abs(min - current) > current * 0.05) this.#sigma.setSetting("minCameraRatio", min);
  }

  #applyEdgeEvents() {
    const enabled = this.#level === "micro" || this.#editMode;
    if (this.#sigma.getSetting("enableEdgeEvents") !== enabled) {
      this.#sigma.setSetting("enableEdgeEvents", enabled);
    }
  }

  #requestRefresh() {
    if (this.#refreshPending) return;
    this.#refreshPending = true;
    queueMicrotask(() => {
      this.#refreshPending = false;
      if (!this.#killed) this.#sigma.refresh({ schedule: true });
    });
  }

  #reduceNode(node: string, data: NodeAttrs): Partial<NodeDisplayData> {
    const palette = this.#palette;
    const zoom = this.#zoom;
    const pose = this.#poseOf(node);
    let { x, y } = data;
    let size: number;
    let alpha: number;
    let color: string;
    let label: string | null;
    let hidden = pose === null;
    let forceLabel = false;
    let zIndex: number;
    let borderSize = 0;
    let borderColor = palette.foreground;

    if (data.kind === "entity") {
      const entity = this.#index.entities.get(node);
      ({ size, alpha } = entityAppearance(entity?.mass ?? 0, zoom));
      hidden ||= !entity || !this.#entityShown(node);
      color = this.#entityColor(node);
      label = data.label;
      zIndex = 2;
      if (this.#index.pinnedEntities.has(node)) borderSize = 0.14;
      if (node === SELF_ENTITY_ID) forceLabel = true;
    } else {
      const memory = this.#index.memories.get(node);
      const forced = this.#forced.has(node);
      const floor = forced ? FORCED_VISIBILITY : this.#replay ? REPLAY_VISIBILITY : 0;
      ({ size, alpha } = memoryAppearance(memory?.weight ?? 0, zoom, floor));
      hidden ||= !memory || alpha < 0.02 || !(forced || this.#memoryPasses(memory));
      if (memory && memory.state !== "active" && !this.#replay) alpha *= 0.35;
      color = memory ? this.#memoryColor(memory) : palette.muted;
      label = zoom.micro > 0.6 ? data.label : null;
      zIndex = 1;
      if (memory?.pinned) borderSize = 0.14;
    }

    if (pose) {
      size *= Math.max(pose.scale, 0.01);
      alpha *= pose.alpha;
      if (pose.alpha < 1 || pose.scale < 0.5) label = null;
      const into = pose.slide > 0 ? this.#replay?.timeline.memories.get(node)?.into : null;
      const target = into ? this.#memoryPositions.get(into) : undefined;
      if (target) {
        x = lerp(x, target.x, pose.slide);
        y = lerp(y, target.y, pose.slide);
      }
    }

    const recall = this.#recallView;
    if (recall) {
      if (!recall.inResult.has(node)) {
        alpha *= 0.12;
        label = null;
      } else {
        const activation = recall.activation.get(node) ?? 0;
        size *= 1 + 0.8 * activation;
        alpha = Math.max(alpha, 0.45 + 0.55 * activation);
        if (recall.included.has(node)) {
          size *= 1.25;
          alpha = Math.max(alpha, 0.9);
          forceLabel = true;
          label = data.label;
          zIndex = 3;
        }
        if (recall.seeds.has(node)) {
          borderSize = 0.3;
          borderColor = palette.accent;
          zIndex = 4;
        }
      }
    }

    const focus = this.#focus;
    if (focus) {
      if (this.#selection?.id === node) {
        borderSize = 0.28;
        borderColor = palette.accent;
        alpha = Math.max(alpha, 0.95);
        label = data.label;
        forceLabel = true;
        zIndex = 5;
      } else if (focus.has(node)) {
        if (alpha > 0.02) alpha = Math.max(alpha, 0.85);
      } else {
        alpha *= 0.2;
        if (!forceLabel) label = null;
      }
    }

    const output: NodeOutput = {
      ...data,
      x,
      y,
      size,
      color: glColor(color, alpha),
      label,
      hidden,
      forceLabel: forceLabel && !hidden,
      zIndex,
      borderSize,
      borderColor: glColor(borderColor, alpha),
    };
    return output;
  }

  #reduceEdge(data: EdgeAttrs): Partial<EdgeDisplayData> {
    const { px, meso, micro } = this.#zoom;
    const palette = this.#palette;
    const selection = this.#selection;
    const recall = this.#recallView;
    const from = this.#poseOf(data.from);
    const to = this.#poseOf(data.to);
    let hidden = from === null || to === null;
    let alpha: number;
    let size: number;
    let color: string;
    let zIndex = 0;

    if (data.kind === "filament") {
      const memory = this.#index.memories.get(data.from);
      const forced = this.#forced.has(data.from);
      alpha = Math.max(0.3 * micro, forced ? 0.35 : 0);
      size = 1 / px;
      color = memory ? this.#memoryColor(memory) : palette.muted;
      hidden ||= !memory || !(forced || this.#memoryPasses(memory)) || !this.#entityShown(data.to);
    } else {
      const strength = data.weight / (data.weight + 1);
      alpha = (data.forest ? 0.12 : 0) + (0.13 + 0.45 * strength) * meso;
      alpha *= 1 - 0.4 * micro;
      size = Math.max(0.6 + 1.8 * strength, 1 / px);
      color = palette.foreground;
      zIndex = 1;
      hidden ||= !this.#entityShown(data.from) || !this.#entityShown(data.to);
      const link = selection?.kind === "link" ? this.#index.links.get(selection.id) : undefined;
      if (link && tieId(link.from, link.to) === tieId(data.from, data.to)) {
        color = palette.accent;
        alpha = 1;
        size = Math.max(size * 1.5, 2 / px);
        zIndex = 3;
      }
    }

    if (selection && selection.kind !== "link") {
      const incident = data.from === selection.id || data.to === selection.id;
      alpha = incident ? Math.max(alpha, 0.6) : alpha * 0.15;
    }
    if (recall) {
      const lit = recall.inResult.has(data.from) && recall.inResult.has(data.to);
      alpha = lit ? Math.max(alpha, 0.4) : alpha * 0.1;
    }
    alpha *= Math.min(from?.alpha ?? 1, to?.alpha ?? 1, from?.scale ?? 1, to?.scale ?? 1);
    return {
      ...data,
      hidden: hidden || alpha < 0.01,
      size,
      color: glColor(color, alpha),
      zIndex,
    };
  }

  /** Sigma proposes labels one node at a time; they are drawn together once their order is known. */
  readonly #queueLabel: NodeLabelDrawingFunction<NodeAttrs, EdgeAttrs> = (
    _context,
    data,
    settings,
  ) => {
    if (!data.label) return;
    const node = (data as typeof data & { readonly key: string }).key;
    const forced = this.#selection?.id === node || this.#recallView?.included.has(node) === true;
    const entity = this.#index.entities.get(node);
    if (entity && !forced && this.#clusterLabelNames(node)) return;
    this.#labels.push({
      text: data.label,
      x: data.x + data.size + 4,
      y: data.y,
      font: `${settings.labelWeight} ${settings.labelSize}px ${LABEL_FONT}`,
      height: settings.labelSize,
      color: entity
        ? this.#palette.foreground
        : mixHex(this.#palette.foreground, this.#palette.muted, 0.4),
      centered: false,
      priority: (forced ? 4 : entity ? 2 : 0) + data.size / 10_000,
      ...(node === SELF_ENTITY_ID ? { flipX: data.x - data.size - 4 } : {}),
    });
  };

  #clusterLabelsShown() {
    return this.#zoom.micro < 0.5 && !this.#recallView && !this.#focus;
  }

  /** At Overview the cluster label already names its heaviest entity. */
  #clusterLabelNames(node: string) {
    if (this.#zoom.meso > 0.5 || !this.#clusterLabelsShown()) return false;
    return this.#session.topology.communityOf.get(node)?.members[0] === node;
  }

  #queueClusterLabels() {
    if (!this.#clusterLabelsShown()) return;
    for (const community of this.#session.topology.communities) {
      if (community.label === null) continue;
      const points = this.#shownMembers(community);
      if (points.length < 3) continue;
      const bounds = boundsOf(points)!;
      const top = this.#sigma.graphToViewport({
        x: (bounds.x[0] + bounds.x[1]) / 2,
        y: bounds.y[1],
      });
      this.#labels.push({
        text: community.label,
        x: top.x,
        y: top.y - 18,
        font: `600 13px ${LABEL_FONT}`,
        height: 13,
        color: mixHex(this.#clusterColor(community), this.#palette.foreground, 0.35),
        centered: true,
        priority: 3 + points.length / 10_000,
      });
    }
  }

  /** Relation names along the edges of the entity under the pointer. */
  #queuePredicates() {
    const hovered = this.#hovered;
    if (hovered === null || this.#zoom.meso < 0.5 || !this.#index.entities.has(hovered)) return;
    this.#graph.forEachEdge(hovered, (edge, attrs) => {
      const link = attrs.kind === "tie" ? this.#index.linkByTie.get(edge) : undefined;
      if (!link || link.type !== "REL" || !link.predicate) return;
      const a = this.#sigma.graphToViewport(this.#graph.getNodeAttributes(attrs.from));
      const b = this.#sigma.graphToViewport(this.#graph.getNodeAttributes(attrs.to));
      // The curve bows out by half its curvature at the midpoint.
      const bow = attrs.curvature / 2;
      this.#labels.push({
        text: link.predicate,
        x: (a.x + b.x) / 2 - (b.y - a.y) * bow,
        y: (a.y + b.y) / 2 + (b.x - a.x) * bow,
        font: `500 11px ${LABEL_FONT}`,
        height: 11,
        color: this.#palette.accent,
        centered: true,
        priority: 5,
      });
    });
  }

  #textWidth(context: CanvasRenderingContext2D, text: string, font: string) {
    const key = `${font}\u0000${text}`;
    let width = this.#textWidths.get(key);
    if (width === undefined) {
      if (this.#textWidths.size > 10_000) this.#textWidths.clear();
      context.font = font;
      width = context.measureText(text).width;
      this.#textWidths.set(key, width);
    }
    return width;
  }

  /** Draws the queued labels, most important first, leaving out any that would overlap another. */
  #flushLabels() {
    this.#queueClusterLabels();
    this.#queuePredicates();
    const labels = this.#labels;
    this.#labels = [];
    const context = this.#sigma.getCanvases().labels?.getContext("2d");
    if (!context || labels.length === 0) return;
    labels.sort((a, b) => b.priority - a.priority);
    const { width, height } = this.#sigma.getDimensions();
    const drawn: Array<readonly [number, number, number, number]> = [];
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.textBaseline = "middle";
    context.strokeStyle = withAlpha(this.#palette.background, 0.85);
    for (const label of labels) {
      const textWidth = this.#textWidth(context, label.text, label.font);
      let left = label.centered ? label.x - textWidth / 2 : label.x;
      let right = left + textWidth;
      const top = label.y - label.height / 2 - 2;
      const bottom = label.y + label.height / 2 + 2;
      if (right < 0 || left > width || bottom < 0 || top > height) continue;
      if (drawn.some(([l, t, r, b]) => left < r + 4 && right > l - 4 && top < b && bottom > t)) {
        if (label.flipX === undefined) continue;
        right = label.flipX;
        left = right - textWidth;
      }
      drawn.push([left, top, right, bottom]);
      context.font = label.font;
      context.strokeText(label.text, left, label.y);
      context.fillStyle = label.color;
      context.fillText(label.text, left, label.y);
    }
    context.textBaseline = "alphabetic";
  }

  readonly #drawHover: NodeHoverDrawingFunction<NodeAttrs, EdgeAttrs> = (
    context,
    data,
    settings,
  ) => {
    const node = (data as typeof data & { readonly key: string }).key;
    const text = data.label ?? this.#graph.getNodeAttribute(node, "label");
    if (!text) return;
    const size = settings.labelSize;
    context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
    const width = context.measureText(text).width;
    const height = size + 12;
    const x = data.x + data.size + 4;
    context.beginPath();
    context.roundRect(x, data.y - height / 2, width + 20, height, height / 2);
    context.fillStyle = this.#palette.background;
    context.fill();
    context.strokeStyle = this.#palette.border;
    context.lineWidth = 1;
    context.stroke();
    context.fillStyle = this.#palette.foreground;
    context.fillText(text, x + 10, data.y + size / 3);
  };

  /** Where the cluster's visible members are drawn right now, mid-tween included. */
  #shownMembers(community: Community): Point[] {
    return community.members.flatMap((id) => {
      if (!this.#graph.hasNode(id) || !this.#entityShown(id) || this.#poseOf(id) === null)
        return [];
      const { x, y } = this.#graph.getNodeAttributes(id);
      return [{ x, y }];
    });
  }

  #drawHalos() {
    const canvas = this.#haloCanvas;
    const { width, height } = this.#sigma.getDimensions();
    const ratio = globalThis.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const groups = this.#session.topology.communities.flatMap((community) =>
      community.label === null
        ? []
        : [{ color: this.#clusterColor(community), points: this.#shownMembers(community) }],
    );
    // During replay, only an arrival or an exit changes the halos, not the passing of time.
    const key = `${this.#haloVersion}|${groups.map((group) => group.points.length).join()}`;
    if (key !== this.#haloKey) {
      this.#haloKey = key;
      this.#halos.rebuild(groups);
    }
    this.#halos.draw(
      context,
      (point) => this.#sigma.graphToViewport(point),
      this.#zoom.px,
      haloAlpha(this.#zoom) *
        (this.#palette.dark ? DARK_HALO_GAIN : 1) *
        (this.#recallView || this.#focus ? 0.4 : 1),
    );
  }

  #kindOf(node: string) {
    return this.#graph.hasNode(node) ? this.#graph.getNodeAttribute(node, "kind") : null;
  }

  #bindEvents() {
    const sigma = this.#sigma;
    const listener = { capture: true, passive: true };
    this.#container.addEventListener("wheel", this.#onWheel, listener);
    this.#container.addEventListener("pointerdown", this.#onPress, listener);
    this.#container.addEventListener("pointermove", this.#onPan, listener);
    sigma.getCamera().on("updated", () => this.#onCamera());
    sigma.on("beforeRender", () => {
      this.#labels = [];
    });
    sigma.on("afterRender", () => {
      this.#renderCount += 1;
      this.#drawHalos();
      this.#flushLabels();
    });
    // Graph-to-viewport scale only settles once sigma has normalized the graph extent.
    sigma.on("afterProcess", () => this.#onCamera());

    sigma.on("clickNode", ({ node, event }) => {
      if (this.#consumeSuppressedClick()) return;
      const kind = this.#kindOf(node);
      const from = this.#editMode ? this.#pendingConnect : null;
      if (from && kind === "entity" && node !== from) {
        this.#callbacks.onConnectDrop({ from, to: node, x: event.x, y: event.y });
      } else if (kind !== null) this.#callbacks.onSelect({ kind, id: node });
    });
    sigma.on("clickStage", () => {
      if (this.#consumeSuppressedClick()) return;
      this.#callbacks.onSelect(null);
    });
    sigma.on("clickEdge", ({ edge }) => {
      if (this.#consumeSuppressedClick()) return;
      const attrs = this.#graph.getEdgeAttributes(edge);
      const link = this.#index.linkByTie.get(edge);
      if (attrs.kind === "filament") this.#callbacks.onSelect({ kind: "memory", id: attrs.from });
      else this.#callbacks.onSelect(link ? { kind: "link", id: link.id } : null);
    });

    sigma.on("enterNode", ({ node }) => {
      const kind = this.#kindOf(node);
      this.#container.style.cursor = this.#editMode && kind === "entity" ? "grab" : "pointer";
      this.#hovered = node;
      if (kind === "entity") sigma.scheduleRender();
    });
    sigma.on("leaveNode", ({ node }) => {
      this.#container.style.cursor = "";
      this.#hovered = null;
      if (this.#kindOf(node) === "entity") sigma.scheduleRender();
    });

    // Sigma's captors hit-test at the press itself and report mouse and touch alike, so this path
    // needs no prior hover. Touch has no Alt key; it connects through the map's Connect button.
    sigma.on("downNode", ({ node, event }) => {
      if (!this.#editMode || this.#drag || this.#connectFrom) return;
      if (this.#kindOf(node) !== "entity") return;
      if (event.original.altKey) {
        this.#connectFrom = node;
      } else {
        this.#drag = { node, moved: false };
        this.#container.style.cursor = "grabbing";
      }
    });
    sigma.on("moveBody", ({ event }) => this.#onPointerMove(event));
    sigma.on("upNode", ({ node, event }) => this.#onPointerUp(node, event));
    sigma.on("upStage", ({ event }) => this.#onPointerUp(null, event));
  }

  #onPointerMove(event: MouseCoords) {
    if (this.#drag) {
      const point = this.#sigma.viewportToGraph(event);
      this.#drag.moved = true;
      this.#positions.set(this.#drag.node, point);
      this.#haloVersion += 1;
      this.#graph.mergeNodeAttributes(this.#drag.node, point);
    } else if (this.#connectFrom) {
      const from = this.#positions.get(this.#connectFrom);
      if (!from) return;
      const start = this.#sigma.graphToViewport(from);
      this.#callbacks.onConnectDrag({ x1: start.x, y1: start.y, x2: event.x, y2: event.y });
    } else {
      return;
    }
    event.preventSigmaDefault();
    event.original.preventDefault();
    event.original.stopPropagation();
  }

  #onPointerUp(node: string | null, event: MouseCoords) {
    const drag = this.#drag;
    const from = this.#connectFrom;
    if (drag) this.#container.style.cursor = "";
    if (drag?.moved) {
      const point = roundPoint(this.#positions.get(drag.node)!);
      this.#positions.set(drag.node, point);
      this.#pendingMoves.set(drag.node, storedKey(point));
      this.#graph.mergeNodeAttributes(drag.node, point);
      this.#forgetTidy();
      this.#afterPositionsChanged();
      this.#suppressNextClick();
      this.#callbacks.onMoveEntity({ id: drag.node, ...point });
    }
    this.#drag = null;
    this.#connectFrom = null;
    if (from) {
      this.#callbacks.onConnectDrag(null);
      this.#suppressNextClick();
      if (node && node !== from && this.#kindOf(node) === "entity") {
        this.#callbacks.onConnectDrop({ from, to: node, x: event.x, y: event.y });
      }
    }
  }

  /** The DOM click that follows a drag's mouseup is dispatched before a 0ms timer fires. */
  #suppressNextClick() {
    this.#suppressClick = true;
    setTimeout(() => {
      this.#suppressClick = false;
    }, 0);
  }

  #consumeSuppressedClick() {
    const suppressed = this.#suppressClick;
    this.#suppressClick = false;
    return suppressed;
  }
}
