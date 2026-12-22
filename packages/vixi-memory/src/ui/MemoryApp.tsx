import { msg, part, plural, type Msg } from "gt-i18n";
import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

import type { EntityPosition, GraphSnapshot } from "../core/graph.ts";
import type { MemoryState } from "../core/views.ts";
import type { MemoryClient } from "./client.ts";
import { errorMessage, scopeLabel } from "./format.ts";
import {
  AppContext,
  useChangeRevision,
  useDebounced,
  useLoader,
  type AppContextValue,
} from "./hooks.ts";
import { EntityCard, LinkCard } from "./inspector/GraphCards.tsx";
import { MemoryInspector } from "./inspector/MemoryInspector.tsx";
import { Overview } from "./inspector/Overview.tsx";
import { STATE_OPTIONS, type Translate } from "./labels.ts";
import { MapEmptyState } from "./map/MapEmptyState.tsx";
import { MemoryMap } from "./map/index.ts";
import { buildTimeline } from "./map/replay.ts";
import { EMPTY_TOPOLOGY, visibleGraph } from "./map/topology.ts";
import type {
  MemoryMapFilters,
  MemoryMapLabels,
  MemoryMapRecall,
  MemoryMapSelection,
  MemoryMapSession,
} from "./map/types.ts";
import { RecallDock, type RecallRun } from "./recall/RecallDock.tsx";
import { SyncPill } from "./SyncPill.tsx";
import { useMapPalette } from "./theme.ts";
import { ActivityView } from "./views/ActivityView.tsx";
import { CheckupView, useCheckup } from "./views/CheckupView.tsx";
import { ListView } from "./views/ListView.tsx";
import { TimelineView } from "./views/TimelineView.tsx";

export interface MemoryAppProps {
  readonly client: MemoryClient;
  readonly theme: "light" | "dark";
  /** Resolves a `msg(...)` message from gt-i18n to the active locale. Standalone passes a resolver returning source English. */
  readonly t: Translate;
  readonly className?: string;
  /** Rendered at the right of the header, e.g. a host modal's close button. */
  readonly headerEnd?: ReactNode;
  /** Opens the agent thread a memory came from; the source link is hidden when absent. */
  readonly onOpenThread?: (threadId: string) => void;
}

type View = "map" | "list" | "timeline" | "activity" | "checkup";

const VIEWS: ReadonlyArray<{ readonly value: View; readonly label: string | Msg }> = [
  { value: "map", label: msg({ context: "memory view tab" })`Map` },
  { value: "list", label: msg({ context: "memory view tab" })`List` },
  { value: "timeline", label: msg({ context: "memory view tab" })`Timeline` },
  { value: "activity", label: msg({ context: "memory view tab" })`Activity` },
  { value: "checkup", label: msg({ context: "memory view tab: review memories" })`Checkup` },
];

const isEmptyGraph = (graph: GraphSnapshot) =>
  visibleGraph(graph).entities.length === 0 && graph.memories.length === 0;

export function MemoryApp(props: MemoryAppProps): ReactElement {
  const { client, t, theme } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [revision, refresh] = useChangeRevision(client);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((cause: unknown) => setError(errorMessage(cause)), []);
  const context = useMemo<AppContextValue>(
    () => ({ client, t, revision, refresh, report, onOpenThread: props.onOpenThread }),
    [client, t, revision, refresh, report, props.onOpenThread],
  );

  const [view, setView] = useState<View>("map");
  const [query, setQuery] = useState("");
  const [state, setState] = useState<MemoryState>("active");
  const [scope, setScope] = useState<string | null>(null);
  const [minWeight, setMinWeight] = useState(0);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [selection, setSelection] = useState<MemoryMapSelection>(null);
  const [editMode, setEditMode] = useState(false);
  const [timelapse, setTimelapse] = useState(false);
  const [session] = useState<MemoryMapSession>(() => ({
    positions: new Map(),
    stored: new Map(),
    topology: EMPTY_TOPOLOGY,
  }));
  const rememberRef = useRef<HTMLTextAreaElement>(null);
  const [recall, setRecall] = useState<RecallRun | null>(null);
  const debouncedQuery = useDebounced(query.trim(), 200);

  const graph = useLoader(() => client.graph({ history: false }), [client, revision]);
  const selectedId = selection?.kind === "memory" ? selection.id : null;
  const selectedRow = graph.data?.memories.find((memory) => memory.id === selectedId);
  // Retired memories are only loaded for the views that show them.
  const wantsHistory =
    timelapse ||
    view === "timeline" ||
    asOf !== null ||
    (graph.data !== undefined && selectedId !== null && selectedRow === undefined);
  const history = useLoader(
    async () =>
      wantsHistory
        ? { graph: await client.graph({ history: true }), loadedAt: Date.now() }
        : undefined,
    [client, revision, wantsHistory],
  );
  const loadedHistory = wantsHistory ? history.data : undefined;
  const past = loadedHistory?.graph;
  const timeline = useMemo(
    () =>
      timelapse && loadedHistory
        ? buildTimeline(loadedHistory.graph, loadedHistory.loadedAt)
        : null,
    [timelapse, loadedHistory],
  );
  const mapGraph = (timeline !== null || asOf !== null ? past : undefined) ?? graph.data;
  const empty = graph.data !== undefined && isEmptyGraph(graph.data);
  const stats = useLoader(() => client.list({ limit: 1 }), [client, revision]);
  const palette = useMapPalette(rootRef, theme === "dark");

  const filters = useMemo<MemoryMapFilters>(
    () => ({
      scopes: scope === null ? null : new Set([scope]),
      minWeight,
      asOf,
    }),
    [scope, minWeight, asOf],
  );
  const scopes = useMemo(
    () => [...new Set(graph.data?.memories.map((memory) => memory.scope) ?? [])].sort(),
    [graph.data],
  );
  // The WebGL map is the heaviest child: keep its props referentially stable across unrelated renders.
  const labels = useMemo<MemoryMapLabels>(
    () => ({
      connectTitle: t(msg("Connect entities")),
      connectStart: t(
        msg({ context: "map button: link the selected entity to another" })`Connect…`,
      ),
      connectHint: t(msg("Now select the entity to connect it to")),
      predicatePlaceholder: t(msg("Relationship, e.g. uses")),
      connect: t(msg("Connect")),
      cancel: t(msg("Cancel")),
      zoomIn: t(msg("Zoom in")),
      zoomOut: t(msg("Zoom out")),
      fit: t(msg("Fit to view")),
      tidy: t(msg({ context: "map button: lay the whole map out again" })`Tidy map`),
      undoTidy: t(msg({ context: "map button: take back the last tidy" })`Undo tidy`),
      unsupported: t(msg("This browser can't draw the map. Use the List view instead.")),
      play: t(msg({ context: "time-lapse control" })`Play`),
      pause: t(msg({ context: "time-lapse control" })`Pause`),
      speed: t(msg("Playback speed")),
      scrubber: t(msg("Point in time")),
      activeMemories: (count) =>
        t(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} active memory`,
              other: part`${{ count }} active memories`,
            },
          )}`,
        ),
    }),
    [t],
  );
  const recallOverlay = useMemo<MemoryMapRecall | null>(
    () => (recall === null ? null : { result: recall.result, iteration: recall.iteration }),
    [recall],
  );
  const onMoveEntity = useCallback(
    (position: EntityPosition) => {
      client.moveEntity(position.id, position.x, position.y).catch(report);
    },
    [client, report],
  );
  const onPlaceEntities = useCallback(
    (positions: ReadonlyArray<EntityPosition>) => {
      // Without device-local storage the layout is only kept while open: `placeEntities` would sync
      // every automatic nudge to the user's other devices.
      client.saveLocalLayout?.(positions).catch(report);
    },
    [client, report],
  );
  const onConnect = useCallback(
    (input: { readonly from: string; readonly to: string; readonly predicate: string }) => {
      client.connect(input).then(refresh, report);
    },
    [client, refresh, report],
  );
  const checkup = useCheckup(client, revision, report);
  const tabs = VIEWS.filter((option) => option.value !== "checkup" || client.checkup !== undefined);
  const selectMemory = (id: string) => setSelection({ kind: "memory", id });

  return (
    <AppContext value={context}>
      <div
        ref={rootRef}
        className={props.className ? `vm-app ${props.className}` : "vm-app"}
        data-theme={theme}
      >
        <header className="vm-header">
          <h1 className="vm-title">{t(msg("Memory"))}</h1>
          <input
            className="vm-input vm-search"
            type="search"
            value={query}
            placeholder={t(msg("Search memories"))}
            aria-label={t(msg("Search memories"))}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              if (view !== "list") setView("list");
            }}
          />
          <div className="vm-tabs" role="tablist" aria-label={t(msg("Memory views"))}>
            {tabs.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                className="vm-tab"
                aria-selected={view === option.value}
                onClick={() => setView(option.value)}
              >
                {t(option.label)}
                {option.value === "checkup" && checkup.cards?.length ? (
                  <span className="vm-tab-count">{checkup.cards.length}</span>
                ) : null}
              </button>
            ))}
          </div>
          <span className="vm-spacer" />
          <SyncPill />
          {props.headerEnd}
        </header>

        <div className="vm-filters" role="group" aria-label={t(msg("Filters"))}>
          <label className="vm-inline-field">
            <span>{t(msg("Scope"))}</span>
            <select
              className="vm-select"
              value={scope ?? ""}
              onChange={(event) => setScope(event.currentTarget.value || null)}
            >
              <option value="">{t(msg("All scopes"))}</option>
              {scopes.map((value) => (
                <option key={value} value={value}>
                  {scopeLabel(value)}
                </option>
              ))}
            </select>
          </label>
          <label className="vm-inline-field">
            <span>{t(msg("Min. strength"))}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={minWeight}
              aria-valuetext={`${Math.round(minWeight * 100)}%`}
              onChange={(event) => setMinWeight(Number(event.currentTarget.value))}
            />
            <span className="vm-tabular vm-muted">{Math.round(minWeight * 100)}%</span>
          </label>
          {view === "list" && asOf === null ? (
            <div className="vm-segmented" role="group" aria-label={t(msg("Memory state"))}>
              {STATE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={state === option.value}
                  onClick={() => setState(option.value)}
                >
                  {t(option.label)}
                </button>
              ))}
            </div>
          ) : null}
          {asOf !== null ? (
            <button type="button" className="vm-chip" onClick={() => setAsOf(null)}>
              {t(
                msg`As of ${{ when: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(asOf) }}`,
              )}
              <span aria-hidden> ×</span>
            </button>
          ) : null}
          {view === "map" && !empty ? (
            <>
              <button
                type="button"
                className="vm-button vm-button-sm"
                aria-pressed={editMode}
                disabled={timelapse}
                onClick={() => setEditMode((value) => !value)}
              >
                {editMode ? t(msg("Done editing")) : t(msg("Edit layout"))}
              </button>
              <button
                type="button"
                className="vm-button vm-button-sm"
                aria-pressed={timelapse}
                onClick={() => {
                  setTimelapse((value) => !value);
                  setEditMode(false);
                  setAsOf(null);
                }}
              >
                {t(msg({ context: "map button: replay how memory grew" })`Time-lapse`)}
              </button>
            </>
          ) : null}
          <span className="vm-spacer" />
          {stats.data ? (
            <span className="vm-hint vm-tabular">
              {t(
                msg`${{ entities: stats.data.stats.entities }} entities · ${{ ops: stats.data.stats.ops }} ops`,
              )}
            </span>
          ) : null}
        </div>

        {error !== null ? (
          <div className="vm-banner" role="alert">
            <span>{error}</span>
            <button type="button" className="vm-button vm-button-sm" onClick={() => setError(null)}>
              {t(msg("Dismiss"))}
            </button>
          </div>
        ) : null}

        <div className="vm-body">
          <main className="vm-main">
            <div className="vm-view">
              {view === "map" ? (
                graph.error !== null ? (
                  <p className="vm-error vm-empty">{graph.error}</p>
                ) : empty ? (
                  <MapEmptyState
                    onAdd={() => rememberRef.current?.focus()}
                    onReview={() => setView("checkup")}
                  />
                ) : mapGraph === undefined || palette === null ? (
                  <p className="vm-empty">{t(msg("Loading…"))}</p>
                ) : (
                  <MemoryMap
                    graph={mapGraph}
                    session={session}
                    palette={palette}
                    filters={filters}
                    selection={selection}
                    recall={recallOverlay}
                    editMode={editMode}
                    timeline={timeline}
                    onSelect={setSelection}
                    onMoveEntity={onMoveEntity}
                    onPlaceEntities={onPlaceEntities}
                    onConnect={onConnect}
                    labels={labels}
                  />
                )
              ) : view === "list" ? (
                <ListView
                  key={`${debouncedQuery}\u0000${state}\u0000${asOf === null}`}
                  query={debouncedQuery}
                  state={state}
                  filters={filters}
                  selectedId={selectedId}
                  onSelect={selectMemory}
                />
              ) : view === "timeline" ? (
                <TimelineView
                  graph={past}
                  filters={filters}
                  selectedId={selectedId}
                  onAsOf={setAsOf}
                  onSelect={selectMemory}
                />
              ) : view === "checkup" ? (
                <CheckupView checkup={checkup} onSelect={selectMemory} />
              ) : (
                <ActivityView
                  deviceId={stats.data?.stats.deviceId ?? null}
                  onSelect={selectMemory}
                />
              )}
            </div>
            <RecallDock
              run={recall}
              graph={graph.data}
              onRun={setRecall}
              onSelectMemory={selectMemory}
            />
          </main>
          <aside className="vm-inspector" aria-label={t(msg("Inspector"))}>
            {selection !== null ? (
              <button type="button" className="vm-link vm-back" onClick={() => setSelection(null)}>
                {t(msg("← Overview"))}
              </button>
            ) : null}
            {selection === null ? (
              <Overview rememberRef={rememberRef} />
            ) : selection.kind === "memory" ? (
              <MemoryInspector
                key={selection.id}
                id={selection.id}
                row={selectedRow ?? past?.memories.find((memory) => memory.id === selection.id)}
                onSelect={setSelection}
              />
            ) : graph.data === undefined ? null : selection.kind === "entity" ? (
              <EntityCard
                key={selection.id}
                graph={graph.data}
                id={selection.id}
                onSelect={setSelection}
              />
            ) : (
              <LinkCard graph={graph.data} id={selection.id} onSelect={setSelection} />
            )}
          </aside>
        </div>
      </div>
    </AppContext>
  );
}
