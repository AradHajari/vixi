import { createEdgeCurveProgram } from "@sigma/edge-curve";
import { createNodeBorderProgram } from "@sigma/node-border";
import Flatbush from "flatbush";
import { MultiGraph, UndirectedGraph } from "graphology";
import forceAtlas2Module from "graphology-layout-forceatlas2";
import fa2WorkerModule from "graphology-layout-forceatlas2/worker.js";
import Sigma from "sigma";
import type { NodeHoverDrawingFunction, NodeLabelDrawingFunction } from "sigma/rendering";
import type { EdgeDisplayData, MouseCoords, NodeDisplayData } from "sigma/types";

import type {
  EntityPosition,
  GraphEntity,
  GraphLink,
  GraphMemory,
  GraphSnapshot,
} from "../../core/graph.ts";
import {
  aggregateHighways,
  clamp,
  clearOfHub,
  domainHubPositions,
  domainIndex,
  entitySize,
  HUB_CLEARANCE,
  HUB_RING_RADIUS,
  HUB_SIZE,
  LEVEL_THRESHOLDS,
  levelFor,
  Lru,
  type MapLevel,
  MEMORY_SPACING,
  memorySize,
  mixHex,
  phyllotaxis,
  placeMemories,
  type Point,
  validAt,
  glColor,
  withAlpha,
  zoomBlend,
} from "./layout.ts";
import type {
  MemoryMapFilters,
  MemoryMapPalette,
  MemoryMapRecall,
  MemoryMapSelection,
} from "./types.ts";

export const MAX_MEMORY_NODES = 2000;
const LAYOUT_CAP_MS = 2000;
const LAYOUT_CALM = 0.5;
const SPOKE_WEIGHT = 8;
const VIEWPORT_DEBOUNCE_MS = 140;
const MIN_CAMERA_RATIO = 0.02;
/** Deepest zoom, in pixels per graph unit; well past Micro so individual memories are legible. */
const MAX_ZOOM_PX = LEVEL_THRESHOLDS.micro * 6;
const FALLBACK_DOMAIN_COLORS = ["#6e8efb", "#36b39a", "#e0a43a", "#d9667a", "#9b7be0", "#4fa3d1"];
const NO_DOMAIN_HUB = "hub:";

type NodeAttrs = {
  x: number;
  y: number;
  kind: "hub" | "entity" | "memory";
  ref: string;
  label: string;
};

type EdgeAttrs = {
  kind: "link" | "highway";
  ref: string;
  weight: number;
  curvature: number;
  from: string;
  to: string;
};

type NodeOutput = Partial<NodeDisplayData> & { borderSize: number; borderColor: string };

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
  readonly domains: Map<string, string>;
  readonly domainColorTokens: Map<string, { token: string; order: number }>;
  readonly incidence: Map<string, string[]>;
  readonly neighbors: Map<string, Set<string>>;
  readonly pinnedEntities: Set<string>;
  readonly maxHighway: number;
}

interface RecallView {
  readonly inResult: Set<string>;
  readonly activation: Map<string, number>;
  readonly seeds: Set<string>;
  readonly included: Set<string>;
}

interface LayoutRun {
  readonly graph: UndirectedGraph;
  readonly supervisor: InstanceType<typeof FA2Layout> | null;
  readonly free: Set<string>;
  readonly startedAt: number;
  readonly timer: ReturnType<typeof setTimeout>;
  calm: number;
}

// These CJS packages type `exports.default`, but at runtime they are `module.exports = fn`.
const interop = <T>(module: { readonly default: T }): T =>
  (module as { readonly default?: T }).default ?? (module as unknown as T);
const forceAtlas2 = interop(forceAtlas2Module);
const FA2Layout = interop(fa2WorkerModule);

const hubKey = (domainId: string) => `hub:${domainId}`;

const curvatureFor = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return (hash & 1 ? 1 : -1) * (0.18 + ((hash >>> 1) % 10) / 100);
};

const truncate = (text: string, max = 48) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

const buildIndex = (graph: GraphSnapshot): Index => {
  const entities = new Map(graph.entities.map((entity) => [entity.id, entity]));
  const memories = new Map(graph.memories.map((memory) => [memory.id, memory]));
  const links = new Map<string, GraphLink>();
  const incidence = new Map<string, string[]>();
  const neighbors = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    let set = neighbors.get(a);
    if (!set) neighbors.set(a, (set = new Set()));
    set.add(b);
  };
  for (const link of graph.links) {
    if (link.from === link.to) continue;
    links.set(link.id, link);
    for (const end of [link.from, link.to]) {
      const list = incidence.get(end);
      if (list) list.push(link.id);
      else incidence.set(end, [link.id]);
    }
    connect(link.from, link.to);
    connect(link.to, link.from);
  }
  const pinnedEntities = new Set<string>();
  for (const memory of graph.memories) {
    for (const entityId of memory.entityIds) {
      connect(memory.id, entityId);
      connect(entityId, memory.id);
      if (memory.pinned) pinnedEntities.add(entityId);
    }
  }
  return {
    entities,
    memories,
    links,
    domains: domainIndex(graph),
    domainColorTokens: new Map(
      graph.domains.map((domain, order) => [domain.id, { token: domain.colorToken, order }]),
    ),
    incidence,
    neighbors,
    pinnedEntities,
    maxHighway: 0,
  };
};

const hasMoved = (a: Point | undefined, b: Point) => !a || a.x !== b.x || a.y !== b.y;

/** Imperative owner of the sigma renderer, its graphology graph and the FA2 worker. */
export class MapScene {
  readonly #container: HTMLElement;
  readonly #callbacks: MapSceneCallbacks;
  readonly #graph = new MultiGraph<NodeAttrs, EdgeAttrs>({ allowSelfLoops: false });
  readonly #sigma: Sigma<NodeAttrs, EdgeAttrs>;
  readonly #haloCanvas: HTMLCanvasElement;
  readonly #lru = new Lru<string>(MAX_MEMORY_NODES);

  #snapshot: GraphSnapshot | null = null;
  #index: Index = buildIndex({ revision: -1, domains: [], entities: [], links: [], memories: [] });
  #palette: MemoryMapPalette;
  #filters: MemoryMapFilters;
  #selection: MemoryMapSelection = null;
  #recall: MemoryMapRecall | null = null;
  #editMode = false;
  #pendingConnect: string | null = null;
  #now = Date.now();

  #hubs = new Map<string, Point>();
  #halos = new Map<string, number>();
  readonly #positions = new Map<string, Point>();
  readonly #settled = new Set<string>();
  readonly #pendingMoves = new Map<string, Point>();
  #memoryPositions = new Map<string, Point>();
  #memoryIds: string[] = [];
  #spatial: Flatbush | null = null;
  #forced = new Set<string>();
  #recallView: RecallView | null = null;
  #focus: Set<string> | null = null;
  #extent = 0;

  #view: { px: number; level: MapLevel; meso: number; micro: number } = {
    px: 0,
    level: "macro",
    meso: 0,
    micro: 0,
  };
  #viewKey = "";
  #layout: LayoutRun | null = null;
  #viewportTimer: ReturnType<typeof setTimeout> | null = null;
  #refreshPending = false;
  #drag: { node: string; moved: boolean } | null = null;
  #connectFrom: string | null = null;
  #suppressClick = false;
  #killed = false;

  constructor(container: HTMLElement, state: MapSceneState, callbacks: MapSceneCallbacks) {
    this.#container = container;
    this.#callbacks = callbacks;
    this.#palette = state.palette;
    this.#filters = state.filters;
    this.#editMode = state.editMode;
    this.#pendingConnect = state.pendingConnect;
    this.#sigma = new Sigma(this.#graph, container, {
      allowInvalidContainer: true,
      itemSizesReference: "positions",
      zoomToSizeRatioFunction: (ratio) => ratio,
      zIndex: true,
      stagePadding: 24,
      minCameraRatio: MIN_CAMERA_RATIO,
      maxCameraRatio: 4,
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
      edgeProgramClasses: { curve: createEdgeCurveProgram<NodeAttrs, EdgeAttrs>() },
      labelFont: "ui-sans-serif, system-ui, sans-serif",
      labelSize: 12,
      labelWeight: "500",
      labelColor: { color: state.palette.foreground },
      labelDensity: 0.6,
      labelRenderedSizeThreshold: 7,
      minEdgeThickness: 0.5,
      enableEdgeEvents: false,
      defaultDrawNodeLabel: this.#drawLabel,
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

  kill() {
    if (this.#killed) return;
    this.#killed = true;
    this.#stopLayout();
    if (this.#viewportTimer) clearTimeout(this.#viewportTimer);
    this.#sigma.kill();
    this.#graph.clear();
  }

  resize() {
    this.#sigma.resize();
    this.#onCamera();
    this.#sigma.refresh({ schedule: true });
  }

  zoomIn() {
    void this.#sigma.getCamera().animatedZoom({ factor: 1.6, duration: 220 });
  }

  zoomOut() {
    void this.#sigma.getCamera().animatedUnzoom({ factor: 1.6, duration: 220 });
  }

  fit() {
    void this.#sigma.getCamera().animatedReset({ duration: 320 });
  }

  setPalette(palette: MemoryMapPalette) {
    if (palette === this.#palette) return;
    this.#palette = palette;
    this.#sigma.setSetting("labelColor", { color: palette.foreground });
    this.#requestRefresh();
  }

  setFilters(filters: MemoryMapFilters) {
    const current = this.#filters;
    if (
      filters.domains === current.domains &&
      filters.scopes === current.scopes &&
      filters.minWeight === current.minWeight &&
      filters.asOf === current.asOf
    ) {
      return;
    }
    this.#filters = filters;
    this.#now = Date.now();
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
    this.#requestRefresh();
  }

  setRecall(recall: MemoryMapRecall | null) {
    const current = this.#recall;
    if (recall?.result === current?.result && recall?.iteration === current?.iteration) return;
    this.#recall = recall;
    this.#recallView = recall ? this.#computeRecall(recall) : null;
    this.#syncForced();
    this.#requestRefresh();
  }

  setGraph(snapshot: GraphSnapshot) {
    if (this.#snapshot && this.#snapshot.revision === snapshot.revision) return;
    this.#snapshot = snapshot;
    const index = buildIndex(snapshot);
    const highways = aggregateHighways(snapshot, index.domains);
    this.#index = { ...index, maxHighway: Math.max(0, ...highways.map((h) => h.weight)) };
    this.#hubs = domainHubPositions(snapshot.domains);
    const unsettled = this.#resolvePositions(snapshot);

    const graph = this.#graph;
    for (const node of graph.nodes()) {
      const attrs = graph.getNodeAttributes(node);
      const gone =
        attrs.kind === "hub"
          ? !this.#hubs.has(attrs.ref)
          : attrs.kind === "entity"
            ? !index.entities.has(attrs.ref)
            : !index.memories.has(attrs.ref);
      if (gone) {
        graph.dropNode(node);
        this.#lru.delete(node);
      }
    }
    for (const domain of snapshot.domains) {
      this.#upsertNode(hubKey(domain.id), {
        ...this.#hubs.get(domain.id)!,
        kind: "hub",
        ref: domain.id,
        label: domain.name,
      });
    }
    for (const entity of snapshot.entities) {
      this.#upsertNode(entity.id, {
        ...this.#positions.get(entity.id)!,
        kind: "entity",
        ref: entity.id,
        label: entity.name,
      });
    }

    graph.forEachNode((node, attrs) => {
      const memory = attrs.kind === "memory" ? index.memories.get(node) : undefined;
      if (memory && attrs.label !== truncate(memory.text)) {
        graph.setNodeAttribute(node, "label", truncate(memory.text));
      }
    });

    for (const edge of graph.edges()) {
      const attrs = graph.getEdgeAttributes(edge);
      if (attrs.kind === "link" && !index.links.has(attrs.ref)) graph.dropEdge(edge);
      if (attrs.kind === "highway" && !highways.some((h) => h.id === attrs.ref))
        graph.dropEdge(edge);
    }
    for (const highway of highways) {
      const attrs = {
        kind: "highway" as const,
        ref: highway.id,
        weight: highway.weight,
        curvature: 0.12,
        from: highway.from,
        to: highway.to,
      };
      if (graph.hasEdge(highway.id)) graph.replaceEdgeAttributes(highway.id, attrs);
      else if (graph.hasNode(hubKey(highway.from)) && graph.hasNode(hubKey(highway.to))) {
        graph.addEdgeWithKey(highway.id, hubKey(highway.from), hubKey(highway.to), attrs);
      }
    }
    for (const node of graph.nodes()) this.#syncEdges(node);

    this.#afterPositionsChanged();
    this.#focus = this.#computeFocus();
    if (this.#recall) this.#recallView = this.#computeRecall(this.#recall);
    this.#syncForced();
    const running = this.#layout?.free;
    const sameRun = running?.size === unsettled.length && unsettled.every((id) => running.has(id));
    if (unsettled.length > 0 && !sameRun) this.#startLayout(unsettled);
    this.#scheduleViewportQuery(0);
    this.#requestRefresh();
  }

  #resolvePositions(snapshot: GraphSnapshot): string[] {
    const unsettled: string[] = [];
    const perDomain = new Map<string, number>();
    const ids = new Set<string>();
    for (const entity of snapshot.entities) {
      const id = entity.id;
      ids.add(id);
      const pending = this.#pendingMoves.get(id);
      if (pending) {
        if (entity.x === pending.x && entity.y === pending.y) this.#pendingMoves.delete(id);
        this.#positions.set(id, pending);
        this.#settled.add(id);
        continue;
      }
      if (this.#drag?.node === id) continue;
      if (entity.x !== null && entity.y !== null) {
        this.#positions.set(id, this.#clearHub(id, { x: entity.x, y: entity.y }));
        this.#settled.add(id);
        continue;
      }
      if (this.#settled.has(id) && this.#positions.has(id)) continue;
      this.#settled.delete(id);
      if (!this.#positions.has(id)) {
        const domain = entity.domainId ?? "";
        const k = perDomain.get(domain) ?? 0;
        perDomain.set(domain, k + 1);
        const hub = this.#hubs.get(domain) ?? { x: 0, y: 0 };
        const offset = phyllotaxis(k + Math.ceil((HUB_CLEARANCE / 20) ** 2), 20);
        this.#positions.set(id, { x: hub.x + offset.x, y: hub.y + offset.y });
      }
      unsettled.push(id);
    }
    for (const id of this.#positions.keys()) {
      if (!ids.has(id)) {
        this.#positions.delete(id);
        this.#settled.delete(id);
        this.#pendingMoves.delete(id);
      }
    }
    return unsettled;
  }

  #upsertNode(key: string, attrs: NodeAttrs) {
    const graph = this.#graph;
    if (!graph.hasNode(key)) {
      graph.addNode(key, attrs);
      return;
    }
    const current = graph.getNodeAttributes(key);
    if (current.x !== attrs.x || current.y !== attrs.y || current.label !== attrs.label) {
      graph.replaceNodeAttributes(key, attrs);
    }
  }

  /** Adds every snapshot link touching `node` whose other end is in the sigma graph. */
  #syncEdges(node: string) {
    const graph = this.#graph;
    for (const linkId of this.#index.incidence.get(node) ?? []) {
      const link = this.#index.links.get(linkId);
      if (!link) continue;
      const attrs = {
        kind: "link" as const,
        ref: link.id,
        weight: link.weight,
        curvature: curvatureFor(link.id),
        from: link.from,
        to: link.to,
      };
      if (graph.hasEdge(link.id)) {
        if (graph.getEdgeAttribute(link.id, "weight") !== link.weight) {
          graph.replaceEdgeAttributes(link.id, attrs);
        }
      } else if (graph.hasNode(link.from) && graph.hasNode(link.to)) {
        graph.addEdgeWithKey(link.id, link.from, link.to, attrs);
      }
    }
  }

  #afterPositionsChanged() {
    const snapshot = this.#snapshot;
    if (!snapshot) return;
    this.#memoryPositions = placeMemories(snapshot, this.#positions, MEMORY_SPACING);
    this.#memoryIds = [...this.#memoryPositions.keys()];
    if (this.#memoryIds.length > 0) {
      const spatial = new Flatbush(this.#memoryIds.length);
      for (const id of this.#memoryIds) {
        const point = this.#memoryPositions.get(id)!;
        spatial.add(point.x, point.y, point.x, point.y);
      }
      spatial.finish();
      this.#spatial = spatial;
    } else {
      this.#spatial = null;
    }
    this.#graph.forEachNode((node, attrs) => {
      if (attrs.kind !== "memory") return;
      const point = this.#memoryPositions.get(node);
      if (point && hasMoved(attrs, point)) this.#graph.mergeNodeAttributes(node, point);
    });

    this.#halos = new Map();
    let extent = HUB_RING_RADIUS + HUB_SIZE * 2;
    for (const [id, point] of this.#positions) {
      extent = Math.max(extent, Math.abs(point.x) + 80, Math.abs(point.y) + 80);
      const domain = this.#index.entities.get(id)?.domainId;
      const hub = domain ? this.#hubs.get(domain) : undefined;
      if (!domain || !hub) continue;
      const reach = Math.hypot(point.x - hub.x, point.y - hub.y) + 90;
      this.#halos.set(domain, Math.max(this.#halos.get(domain) ?? 200, reach));
    }
    // Grow-only: a shrinking frame would make the whole map jump while the user is looking at it.
    if (extent > this.#extent) {
      this.#extent = extent * 1.1;
      this.#sigma.setCustomBBox({
        x: [-this.#extent, this.#extent],
        y: [-this.#extent, this.#extent],
      });
    }
  }

  #startLayout(unsettled: ReadonlyArray<string>) {
    this.#stopLayout();
    const layout = new UndirectedGraph();
    for (const [domain, hub] of this.#hubs) layout.addNode(hubKey(domain), { ...hub, fixed: true });
    layout.addNode(NO_DOMAIN_HUB, { x: 0, y: 0, fixed: true });
    const free = new Set(unsettled);
    for (const [id, entity] of this.#index.entities) {
      layout.addNode(id, { ...this.#positions.get(id)!, fixed: !free.has(id) });
      const hub = entity.domainId ? hubKey(entity.domainId) : NO_DOMAIN_HUB;
      layout.mergeEdge(id, layout.hasNode(hub) ? hub : NO_DOMAIN_HUB, { weight: SPOKE_WEIGHT });
    }
    for (const link of this.#index.links.values()) {
      if (!this.#index.entities.has(link.from) || !this.#index.entities.has(link.to)) continue;
      layout.mergeEdge(link.from, link.to, { weight: clamp(link.weight, 0.05, 1) });
    }
    const settings = {
      scalingRatio: 10,
      gravity: 0,
      slowDown: 1 + Math.log(layout.order),
      barnesHutOptimize: layout.order > 1000,
    };
    let supervisor: InstanceType<typeof FA2Layout> | null = null;
    try {
      if (typeof Worker !== "undefined") supervisor = new FA2Layout(layout, { settings });
    } catch {
      supervisor = null;
    }
    if (!supervisor) forceAtlas2.assign(layout, { iterations: 150, settings });
    this.#layout = {
      graph: layout,
      supervisor,
      free,
      startedAt: performance.now(),
      timer: setTimeout(() => this.#finishLayout(), supervisor ? LAYOUT_CAP_MS : 0),
      calm: 0,
    };
    if (!supervisor) return;
    layout.on("eachNodeAttributesUpdated", () => this.#onLayoutTick());
    supervisor.start();
  }

  #onLayoutTick() {
    const run = this.#layout;
    if (!run) return;
    let moved = 0;
    for (const id of run.free) {
      const { x, y } = this.#clearHub(id, run.graph.getNodeAttributes(id) as Point);
      const previous = this.#positions.get(id);
      if (previous) moved += Math.hypot(x - previous.x, y - previous.y);
      this.#positions.set(id, { x, y });
      if (this.#graph.hasNode(id)) this.#graph.mergeNodeAttributes(id, { x, y });
    }
    run.calm = moved / Math.max(1, run.free.size) < LAYOUT_CALM ? run.calm + 1 : 0;
    // Ticks fire inside the FA2 supervisor's message handler, which writes to its matrices after
    // we return; killing it synchronously here nulls them first and throws.
    if (run.calm >= 5 || performance.now() - run.startedAt > LAYOUT_CAP_MS) {
      queueMicrotask(() => this.#finishLayout());
    }
  }

  #finishLayout() {
    const run = this.#layout;
    if (!run) return;
    this.#stopLayout();
    const placed: EntityPosition[] = [];
    for (const id of run.free) {
      if (!this.#index.entities.has(id) || this.#settled.has(id)) continue;
      const { x, y } = this.#clearHub(id, run.graph.getNodeAttributes(id) as Point);
      const point = { x: Math.round(x), y: Math.round(y) };
      this.#positions.set(id, point);
      this.#settled.add(id);
      if (this.#graph.hasNode(id)) this.#graph.mergeNodeAttributes(id, point);
      placed.push({ id, ...point });
    }
    this.#afterPositionsChanged();
    this.#scheduleViewportQuery(0);
    if (placed.length > 0) this.#callbacks.onPlaceEntities(placed);
  }

  #clearHub(id: string, point: Point): Point {
    const domain = this.#index.entities.get(id)?.domainId;
    const hub = domain ? this.#hubs.get(domain) : undefined;
    return hub ? clearOfHub(point, hub, HUB_CLEARANCE, this.#settled.size + point.x) : point;
  }

  #stopLayout() {
    const run = this.#layout;
    if (!run) return;
    this.#layout = null;
    clearTimeout(run.timer);
    run.supervisor?.kill();
    run.graph.removeAllListeners();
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
    this.#graph.addNode(id, { ...point, kind: "memory", ref: id, label: truncate(memory.text) });
    this.#syncEdges(id);
  }

  #dropMemoryNode(id: string) {
    if (this.#forced.has(id) || this.#lru.has(id) || !this.#graph.hasNode(id)) return;
    this.#graph.dropNode(id);
  }

  #memoryPasses(memory: GraphMemory) {
    const filters = this.#filters;
    if (memory.weight < filters.minWeight) return false;
    if (filters.scopes && !filters.scopes.has(memory.scope)) return false;
    if (!validAt(memory, filters.asOf, this.#now)) return false;
    if (filters.domains) {
      const domain = this.#index.domains.get(memory.id);
      if (domain && !filters.domains.has(domain)) return false;
    }
    return true;
  }

  #domainAllowed(domain: string | null | undefined) {
    return !this.#filters.domains || !domain || this.#filters.domains.has(domain);
  }

  #domainColor(domain: string | null | undefined) {
    if (!domain) return this.#palette.muted;
    const entry = this.#index.domainColorTokens.get(domain);
    if (!entry) return this.#palette.muted;
    return (
      this.#palette.domains[entry.token] ??
      FALLBACK_DOMAIN_COLORS[entry.order % FALLBACK_DOMAIN_COLORS.length]!
    );
  }

  #scheduleViewportQuery(delay: number) {
    if (this.#viewportTimer) clearTimeout(this.#viewportTimer);
    this.#viewportTimer = setTimeout(() => {
      this.#viewportTimer = null;
      this.#queryViewport();
    }, delay);
  }

  #queryViewport() {
    if (this.#killed || this.#view.micro <= 0 || !this.#spatial) return;
    const { width, height } = this.#sigma.getDimensions();
    const corners = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: 0, y: height },
      { x: width, y: height },
    ].map((corner) => this.#sigma.viewportToGraph(corner));
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const marginX = (Math.max(...xs) - Math.min(...xs)) * 0.25;
    const marginY = (Math.max(...ys) - Math.min(...ys)) * 0.25;
    let visible = this.#spatial
      .search(
        Math.min(...xs) - marginX,
        Math.min(...ys) - marginY,
        Math.max(...xs) + marginX,
        Math.max(...ys) + marginY,
      )
      .map((i) => this.#index.memories.get(this.#memoryIds[i]!)!)
      .filter((memory) => this.#memoryPasses(memory));
    visible.sort((a, b) => a.weight - b.weight);
    if (visible.length > MAX_MEMORY_NODES) visible = visible.slice(-MAX_MEMORY_NODES);
    for (const memory of visible) {
      for (const evicted of this.#lru.touch(memory.id)) this.#dropMemoryNode(evicted);
      this.#ensureMemoryNode(memory.id);
    }
  }

  #onCamera() {
    const px = this.#sigma.getGraphToViewportRatio();
    const level = levelFor(px, this.#view.level);
    const blend = zoomBlend(px);
    const levelChanged = level !== this.#view.level;
    this.#view = { px, level, ...blend };
    const key = `${level}|${Math.round(blend.meso * 40)}|${Math.round(blend.micro * 40)}`;
    if (key !== this.#viewKey) {
      this.#viewKey = key;
      this.#requestRefresh();
    }
    if (levelChanged) this.#applyEdgeEvents();
    // Memories start fading in below the Micro boundary, so they must already be in the graph there.
    if (blend.micro > 0) this.#scheduleViewportQuery(VIEWPORT_DEBOUNCE_MS);
    this.#syncZoomBounds(px);
  }

  /** The graph frame grows with the map, so a fixed min ratio could leave Micro out of reach. */
  #syncZoomBounds(px: number) {
    const pxAtUnitRatio = px * this.#sigma.getCamera().ratio;
    if (!(pxAtUnitRatio > 0)) return;
    const min = Math.min(MIN_CAMERA_RATIO, pxAtUnitRatio / MAX_ZOOM_PX);
    const current = this.#sigma.getSetting("minCameraRatio") ?? MIN_CAMERA_RATIO;
    if (Math.abs(min - current) > current * 0.05) this.#sigma.setSetting("minCameraRatio", min);
  }

  #applyEdgeEvents() {
    const enabled = this.#view.level === "micro" || this.#editMode;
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
    const { meso, micro } = this.#view;
    const palette = this.#palette;
    let size: number;
    let alpha: number;
    let color: string;
    let label: string | null = null;
    let hidden = false;
    let forceLabel = false;
    let zIndex = 0;
    let borderSize = 0;
    let borderColor = palette.foreground;

    if (data.kind === "hub") {
      hidden = !this.#domainAllowed(data.ref);
      size = HUB_SIZE * (1 - 0.6 * meso);
      alpha = (0.9 - 0.6 * micro) * (this.#recallView || this.#focus ? 0.5 : 1);
      color = this.#domainColor(data.ref);
      label = micro < 0.6 ? data.label : null;
      forceLabel = micro < 0.6;
    } else if (data.kind === "entity") {
      const entity = this.#index.entities.get(data.ref);
      hidden = !entity || !this.#domainAllowed(entity.domainId);
      size = entitySize(entity?.mass ?? 0) * (0.35 + 0.65 * meso);
      alpha = 0.35 + 0.65 * meso;
      color = this.#domainColor(entity?.domainId);
      label = meso > 0.5 ? data.label : null;
      zIndex = 2;
      if (this.#index.pinnedEntities.has(data.ref)) borderSize = 0.14;
    } else {
      const memory = this.#index.memories.get(data.ref);
      const visibility = Math.max(micro, this.#forced.has(data.ref) ? 0.7 * meso : 0);
      hidden = !memory || visibility < 0.02 || !this.#memoryPasses(memory);
      const weight = memory?.weight ?? 0;
      size = memorySize(weight) * (0.4 + 0.6 * visibility);
      alpha =
        (0.35 + 0.6 * clamp(weight, 0, 1)) *
        (memory?.state === "active" ? 1 : 0.35) *
        Math.min(1, visibility * 1.4);
      color = this.#domainColor(this.#index.domains.get(data.ref));
      label = micro > 0.6 ? data.label : null;
      zIndex = 1;
      if (memory?.pinned) borderSize = 0.14;
    }

    const recall = this.#recallView;
    if (recall && data.kind !== "hub") {
      if (!recall.inResult.has(node)) {
        alpha *= 0.08;
        label = null;
      } else {
        const activation = recall.activation.get(node) ?? 0;
        size *= 1 + 1.2 * activation;
        alpha = Math.max(alpha, 0.45 + 0.55 * activation);
        if (recall.included.has(node)) {
          size *= 1.25;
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
    if (focus && data.kind !== "hub") {
      if (this.#selection?.id === node) {
        borderSize = 0.28;
        borderColor = palette.accent;
        alpha = Math.max(alpha, 0.95);
        label = data.label;
        forceLabel = true;
        zIndex = 5;
      } else if (focus.has(node)) {
        alpha = Math.max(alpha, 0.85);
      } else {
        alpha *= 0.2;
        if (!forceLabel) label = null;
      }
    }

    const output: NodeOutput = {
      ...data,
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
    const { meso } = this.#view;
    const palette = this.#palette;
    if (data.kind === "highway") {
      const share = this.#index.maxHighway > 0 ? data.weight / this.#index.maxHighway : 0;
      const dim = this.#recallView || this.#focus ? 0.3 : 1;
      return {
        ...data,
        hidden: meso > 0.97 || !this.#domainAllowed(data.from) || !this.#domainAllowed(data.to),
        size: 3 + 14 * share,
        color: glColor(
          mixHex(this.#domainColor(data.from), this.#domainColor(data.to), 0.5),
          (0.25 + 0.5 * share) * (1 - meso) * dim,
        ),
        zIndex: 0,
      };
    }
    const link = this.#index.links.get(data.ref);
    const weight = clamp(link?.weight ?? 0, 0, 1);
    let alpha = (0.12 + 0.45 * weight) * meso;
    let size = 0.6 + 2.4 * weight;
    let color = link?.type === "ASSOC" ? palette.muted : palette.foreground;
    let zIndex = 1;
    const selection = this.#selection;
    if (selection?.kind === "link" && selection.id === data.ref) {
      color = palette.accent;
      alpha = 1;
      size *= 2;
      zIndex = 3;
    } else if (selection) {
      alpha =
        data.from === selection.id || data.to === selection.id
          ? Math.max(alpha, 0.7)
          : alpha * 0.15;
    }
    const recall = this.#recallView;
    if (recall) {
      alpha =
        recall.inResult.has(data.from) && recall.inResult.has(data.to)
          ? Math.max(alpha, 0.5)
          : alpha * 0.08;
    }
    return {
      ...data,
      hidden: meso < 0.05 || !link,
      size,
      color: glColor(color, alpha),
      zIndex,
    };
  }

  #drawLabel: NodeLabelDrawingFunction<NodeAttrs, EdgeAttrs> = (context, data, settings) => {
    if (!data.label) return;
    const size = settings.labelSize;
    context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
    const x = data.x + data.size + 4;
    const y = data.y + size / 3;
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = withAlpha(this.#palette.background, 0.85);
    context.strokeText(data.label, x, y);
    context.fillStyle = this.#palette.foreground;
    context.fillText(data.label, x, y);
  };

  #drawHover: NodeHoverDrawingFunction<NodeAttrs, EdgeAttrs> = (context, data, settings) => {
    if (!data.label) return;
    const size = settings.labelSize;
    context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
    const width = context.measureText(data.label).width;
    const x = data.x + data.size + 2;
    const y = data.y - size / 2 - 4;
    context.beginPath();
    context.roundRect(x, y, width + 12, size + 8, 4);
    context.fillStyle = this.#palette.background;
    context.fill();
    context.strokeStyle = this.#palette.border;
    context.lineWidth = 1;
    context.stroke();
    context.fillStyle = this.#palette.foreground;
    context.fillText(data.label, x + 6, data.y + size / 3);
  };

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
    const strength =
      this.#view.meso * (1 - 0.55 * this.#view.micro) * (this.#recallView || this.#focus ? 0.4 : 1);
    if (strength < 0.01) return;
    const px = this.#sigma.getGraphToViewportRatio();
    for (const [domain, radius] of this.#halos) {
      const hub = this.#hubs.get(domain);
      if (!hub || !this.#domainAllowed(domain)) continue;
      const center = this.#sigma.graphToViewport(hub);
      const r = radius * px;
      if (center.x + r < 0 || center.y + r < 0 || center.x - r > width || center.y - r > height) {
        continue;
      }
      const color = this.#domainColor(domain);
      const gradient = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, r);
      gradient.addColorStop(0, withAlpha(color, 0.16 * strength));
      gradient.addColorStop(0.65, withAlpha(color, 0.08 * strength));
      gradient.addColorStop(1, withAlpha(color, 0));
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(center.x, center.y, r, 0, Math.PI * 2);
      context.fill();
    }
  }

  #kindOf(node: string) {
    return this.#graph.hasNode(node) ? this.#graph.getNodeAttribute(node, "kind") : null;
  }

  #bindEvents() {
    const sigma = this.#sigma;
    sigma.getCamera().on("updated", () => this.#onCamera());
    sigma.on("afterRender", () => this.#drawHalos());
    // Graph-to-viewport scale only settles once sigma has normalized the graph extent.
    sigma.on("afterProcess", () => this.#onCamera());

    sigma.on("clickNode", ({ node, event }) => {
      if (this.#consumeSuppressedClick()) return;
      const kind = this.#kindOf(node);
      const from = this.#editMode ? this.#pendingConnect : null;
      if (from && kind === "entity" && node !== from) {
        this.#callbacks.onConnectDrop({ from, to: node, x: event.x, y: event.y });
      } else if (kind === "hub") this.#zoomToHub(node);
      else if (kind === "entity" || kind === "memory") this.#callbacks.onSelect({ kind, id: node });
    });
    sigma.on("clickStage", () => {
      if (this.#consumeSuppressedClick()) return;
      this.#callbacks.onSelect(null);
    });
    sigma.on("clickEdge", ({ edge }) => {
      if (this.#consumeSuppressedClick()) return;
      const attrs = this.#graph.getEdgeAttributes(edge);
      this.#callbacks.onSelect(attrs.kind === "link" ? { kind: "link", id: attrs.ref } : null);
    });

    sigma.on("enterNode", ({ node }) => {
      const kind = this.#kindOf(node);
      this.#container.style.cursor = this.#editMode && kind === "entity" ? "grab" : "pointer";
    });
    sigma.on("leaveNode", () => {
      this.#container.style.cursor = "";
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
    this.#drag = null;
    this.#connectFrom = null;
    if (drag) this.#container.style.cursor = "";
    if (drag?.moved) {
      const current = this.#positions.get(drag.node)!;
      const point = { x: Math.round(current.x), y: Math.round(current.y) };
      this.#positions.set(drag.node, point);
      this.#settled.add(drag.node);
      this.#pendingMoves.set(drag.node, point);
      this.#graph.mergeNodeAttributes(drag.node, point);
      this.#afterPositionsChanged();
      this.#scheduleViewportQuery(0);
      this.#suppressNextClick();
      this.#callbacks.onMoveEntity({ id: drag.node, ...point });
    }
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

  #zoomToHub(node: string) {
    const display = this.#sigma.getNodeDisplayData(node);
    if (!display) return;
    const camera = this.#sigma.getCamera();
    const pxAtUnitRatio = this.#sigma.getGraphToViewportRatio() * camera.ratio;
    void camera.animate(
      {
        x: display.x,
        y: display.y,
        ratio: camera.getBoundedRatio(pxAtUnitRatio / (LEVEL_THRESHOLDS.meso * 2)),
      },
      { duration: 420 },
    );
  }
}
