import { msg, part, plural } from "gt-i18n";
import { useState } from "react";

import type { GraphSnapshot } from "../../core/graph.ts";
import type { MemoryState, MemoryView } from "../../core/views.ts";
import { scopeLabel } from "../format.ts";
import { useApp, useLoader } from "../hooks.ts";
import { KIND_LABELS, TIER_LABELS } from "../labels.ts";
import type { MemoryMapFilters } from "../map/types.ts";
import { PinIcon, WeightBar } from "../parts.tsx";
import { isValidAt } from "../timeline.ts";

const PAGE = 100;
const AS_OF_STATES: ReadonlyArray<MemoryState> = ["active", "superseded"];

export const matchesFilters = (
  memory: {
    readonly scope: string;
    readonly weight: number;
    readonly validFrom: number;
    readonly validTo: number | null;
  },
  entityIds: ReadonlyArray<string>,
  filters: MemoryMapFilters,
  entityDomains: ReadonlyMap<string, string | null>,
): boolean =>
  (filters.scopes === null || filters.scopes.has(memory.scope)) &&
  memory.weight >= filters.minWeight &&
  (filters.asOf === null || isValidAt(memory, filters.asOf)) &&
  (filters.domains === null ||
    entityIds.some((id) => {
      const domain = entityDomains.get(id);
      return domain != null && filters.domains!.has(domain);
    }));

/** Keyed by the parent on query/state/asOf, so "Load more" resets when the question changes. */
export function ListView({
  query,
  state,
  filters,
  graph,
  selectedId,
  onSelect,
}: {
  readonly query: string;
  readonly state: MemoryState;
  readonly filters: MemoryMapFilters;
  readonly graph: GraphSnapshot | undefined;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const { client, t, revision } = useApp();
  const [limit, setLimit] = useState(PAGE);
  const states = filters.asOf === null ? [state] : AS_OF_STATES;
  const list = useLoader(
    () => client.list({ states, limit, offset: 0, ...(query === "" ? {} : { query }) }),
    [client, query, state, filters.asOf === null, limit, revision],
  );
  const entityDomains = new Map(
    graph?.entities.map((entity) => [entity.id, entity.domainId]) ?? [],
  );
  const items = (list.data?.items ?? []).filter((memory) =>
    matchesFilters(
      memory,
      memory.entities.map((entity) => entity.id),
      filters,
      entityDomains,
    ),
  );
  const total = list.data?.total ?? 0;
  const loaded = list.data?.items.length ?? 0;
  const active = list.data?.stats.byState.active ?? 0;

  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-vm-row]")];
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[event.key === "ArrowDown" ? index + 1 : Math.max(0, index - 1)];
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
    }
  };

  return (
    <div className="vm-scroll vm-list-view">
      {list.data ? (
        <p className="vm-hint vm-tabular">
          {t(
            msg`${plural(
              { count: active },
              {
                one: part`${{ count: active }} active memory`,
                other: part`${{ count: active }} active memories`,
              },
            )}`,
          )}
        </p>
      ) : null}
      {list.error !== null ? (
        <p className="vm-error">{list.error}</p>
      ) : list.data && items.length === 0 ? (
        <p className="vm-empty">
          {query !== ""
            ? t(msg("No memories match your search."))
            : state === "active" && filters.asOf === null
              ? t(
                  msg(
                    "Nothing remembered yet. Agents save lasting preferences and decisions as you work, or add one in the panel.",
                  ),
                )
              : t(msg("Nothing here."))}
        </p>
      ) : (
        <ul className="vm-plain-list" aria-label={t(msg("Memories"))} onKeyDown={onKeyDown}>
          {items.map((memory) => (
            <MemoryRow
              key={memory.id}
              memory={memory}
              selected={memory.id === selectedId}
              onSelect={() => onSelect(memory.id)}
            />
          ))}
        </ul>
      )}
      {loaded < total ? (
        <button
          type="button"
          className="vm-button vm-load-more"
          disabled={list.loading}
          onClick={() => setLimit((value) => value + PAGE)}
        >
          {t(msg("Load more"))}
        </button>
      ) : null}
    </div>
  );
}

export function MemoryRow({
  memory,
  selected,
  onSelect,
}: {
  readonly memory: Pick<
    MemoryView,
    "id" | "text" | "kind" | "pinned" | "weight" | "tier" | "scope" | "state"
  >;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const { t } = useApp();
  return (
    <li>
      <button
        type="button"
        data-vm-row
        aria-pressed={selected}
        className="vm-memory-row"
        data-inactive={memory.state !== "active" || undefined}
        onClick={onSelect}
      >
        <span className="vm-memory-text">{memory.text}</span>
        <span className="vm-meta">
          <span className="vm-badge">{t(KIND_LABELS[memory.kind])}</span>
          {memory.pinned ? <PinIcon /> : null}
          <WeightBar weight={memory.weight} />
          <span>{t(TIER_LABELS[memory.tier])}</span>
          <span className="vm-truncate">{scopeLabel(memory.scope)}</span>
        </span>
      </button>
    </li>
  );
}
