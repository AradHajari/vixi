import { msg, type Msg } from "gt-i18n";
import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

import type { EntityPosition } from "../core/graph.ts";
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
import { MemoryMap } from "./map/index.ts";
import type {
  MemoryMapFilters,
  MemoryMapLabels,
  MemoryMapRecall,
  MemoryMapSelection,
} from "./map/types.ts";
import { RecallDock, type RecallRun } from "./recall/RecallDock.tsx";
import { SyncPill } from "./SyncPill.tsx";
import { useMapPalette } from "./theme.ts";
import { ActivityView } from "./views/ActivityView.tsx";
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

type View = "map" | "list" | "timeline" | "activity";

const VIEWS: ReadonlyArray<{ readonly value: View; readonly label: string | Msg }> = [
  { value: "map", label: msg({ context: "memory view tab" })`Map` },
  { value: "list", label: msg({ context: "memory view tab" })`List` },
  { value: "timeline", label: msg({ context: "memory view tab" })`Timeline` },
  { value: "activity", label: msg({ context: "memory view tab" })`Activity` },
];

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
  const [domain, setDomain] = useState<string | null>(null);
  const [minWeight, setMinWeight] = useState(0);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [selection, setSelection] = useState<MemoryMapSelection>(null);
  const [editMode, setEditMode] = useState(false);
  const [recall, setRecall] = useState<RecallRun | null>(null);
  const debouncedQuery = useDebounced(query.trim(), 200);

  const graph = useLoader(() => client.graph(), [client, revision]);
  const stats = useLoader(() => client.list({ limit: 1 }), [client, revision]);
  const palette = useMapPalette(rootRef, theme === "dark");

  const filters = useMemo<MemoryMapFilters>(
    () => ({
      domains: domain === null ? null : new Set([domain]),
      scopes: scope === null ? null : new Set([scope]),
      minWeight,
      asOf,
    }),
    [domain, scope, minWeight, asOf],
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
      empty: t(msg("Nothing remembered yet. Memories and the things they mention appear here.")),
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
      client.placeEntities(positions).catch(report);
    },
    [client, report],
  );
  const onConnect = useCallback(
    (input: { readonly from: string; readonly to: string; readonly predicate: string }) => {
      client.connect(input).then(refresh, report);
    },
    [client, refresh, report],
  );
  const selectMemory = (id: string) => setSelection({ kind: "memory", id });
  const selectedMemoryId = selection?.kind === "memory" ? selection.id : null;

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
            {VIEWS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                className="vm-tab"
                aria-selected={view === option.value}
                onClick={() => setView(option.value)}
              >
                {t(option.label)}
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
            <span>{t(msg("Domain"))}</span>
            <select
              className="vm-select"
              value={domain ?? ""}
              onChange={(event) => setDomain(event.currentTarget.value || null)}
            >
              <option value="">{t(msg("All domains"))}</option>
              {graph.data?.domains.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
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
          {view === "map" ? (
            <button
              type="button"
              className="vm-button vm-button-sm"
              aria-pressed={editMode}
              onClick={() => setEditMode((value) => !value)}
            >
              {editMode ? t(msg("Done editing")) : t(msg("Edit layout"))}
            </button>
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
                ) : graph.data === undefined || palette === null ? (
                  <p className="vm-empty">{t(msg("Loading…"))}</p>
                ) : (
                  <MemoryMap
                    graph={graph.data}
                    palette={palette}
                    filters={filters}
                    selection={selection}
                    recall={recallOverlay}
                    editMode={editMode}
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
                  graph={graph.data}
                  selectedId={selectedMemoryId}
                  onSelect={selectMemory}
                />
              ) : view === "timeline" ? (
                <TimelineView
                  graph={graph.data}
                  filters={filters}
                  selectedId={selectedMemoryId}
                  onAsOf={setAsOf}
                  onSelect={selectMemory}
                />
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
              <Overview />
            ) : selection.kind === "memory" ? (
              <MemoryInspector key={selection.id} id={selection.id} onSelect={setSelection} />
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
