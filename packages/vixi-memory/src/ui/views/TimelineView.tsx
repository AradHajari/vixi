import { msg, part, plural } from "gt-i18n";
import { useMemo } from "react";

import type { GraphSnapshot } from "../../core/graph.ts";
import { useApp, useNow } from "../hooks.ts";
import type { MemoryMapFilters } from "../map/types.ts";
import { bucketTimes } from "../timeline.ts";
import { matchesFilters, MemoryRow } from "./ListView.tsx";

const BUCKETS = 60;
const MAX_ROWS = 200;
const WIDTH = 600;
const HEIGHT = 64;

/** Two SVG paths (bars up to the cursor, bars after it) so the histogram is two DOM nodes. */
const histogramPaths = (counts: ReadonlyArray<number>, max: number, cursorX: number) => {
  const barWidth = WIDTH / counts.length;
  let past = "";
  let future = "";
  counts.forEach((value, index) => {
    if (value === 0) return;
    const height = (value / max) * (HEIGHT - 4);
    const x = index * barWidth;
    const bar = `M${x + 0.5} ${HEIGHT}v${-height}h${Math.max(1, barWidth - 1)}v${height}z`;
    if (x <= cursorX) past += bar;
    else future += bar;
  });
  return { past, future };
};

export function TimelineView({
  graph,
  filters,
  selectedId,
  onAsOf,
  onSelect,
}: {
  readonly graph: GraphSnapshot | undefined;
  readonly filters: MemoryMapFilters;
  readonly selectedId: string | null;
  readonly onAsOf: (asOf: number | null) => void;
  readonly onSelect: (id: string) => void;
}) {
  const { t } = useApp();
  const now = useNow(60_000);
  const memories = graph?.memories;
  const buckets = useMemo(
    () => bucketTimes(memories?.map((memory) => memory.validFrom) ?? [], BUCKETS, now),
    [memories, now],
  );
  if (graph === undefined) return <p className="vm-empty">{t(msg("Loading…"))}</p>;
  if (buckets === null) return <p className="vm-empty">{t(msg("Nothing remembered yet."))}</p>;

  const entityDomains = new Map(graph.entities.map((entity) => [entity.id, entity.domainId]));
  const asOf = filters.asOf ?? now;
  const timeFilters = { ...filters, asOf };
  const valid = graph.memories
    .filter(
      (memory) =>
        memory.state !== "archived" &&
        matchesFilters(memory, memory.entityIds, timeFilters, entityDomains),
    )
    .toSorted((a, b) => b.validFrom - a.validFrom);
  const position = Math.min(1, Math.max(0, (asOf - buckets.start) / (buckets.end - buckets.start)));
  const bars = histogramPaths(buckets.counts, buckets.max, position * WIDTH);
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const when = dateFormat.format(asOf);
  const count = valid.length;

  return (
    <div className="vm-scroll vm-timeline-view">
      <div className="vm-timeline">
        <svg
          className="vm-histogram"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden
        >
          <path d={bars.past} data-past />
          <path d={bars.future} />
          <line
            x1={position * WIDTH}
            x2={position * WIDTH}
            y1={0}
            y2={HEIGHT}
            className="vm-histogram-cursor"
          />
        </svg>
        <input
          type="range"
          className="vm-scrubber"
          min={buckets.start}
          max={buckets.end}
          step={Math.max(1, Math.round((buckets.end - buckets.start) / 1000))}
          value={Math.min(buckets.end, Math.max(buckets.start, asOf))}
          aria-label={t(msg("Show memories as of"))}
          aria-valuetext={when}
          onChange={(event) => onAsOf(Number(event.currentTarget.value))}
        />
        <div className="vm-row vm-timeline-axis">
          <span className="vm-muted">{dateFormat.format(buckets.start)}</span>
          <span className="vm-spacer" />
          <span className="vm-muted">{dateFormat.format(buckets.end)}</span>
        </div>
      </div>
      <div className="vm-row">
        <p className="vm-hint" aria-live="polite">
          {filters.asOf === null
            ? t(msg("Showing what is true now"))
            : t(msg`Showing what was true on ${{ when }}`)}
          {" · "}
          {t(
            msg`${plural({ count }, { one: part`${{ count }} memory`, other: part`${{ count }} memories` })}`,
          )}
        </p>
        <span className="vm-spacer" />
        <button
          type="button"
          className="vm-button vm-button-sm"
          disabled={filters.asOf === null}
          onClick={() => onAsOf(null)}
        >
          {t(msg({ context: "reset the timeline to the present" })`Now`)}
        </button>
      </div>
      <ul className="vm-plain-list" aria-label={t(msg("Memories at this time"))}>
        {valid.slice(0, MAX_ROWS).map((memory) => (
          <MemoryRow
            key={memory.id}
            memory={memory}
            selected={memory.id === selectedId}
            onSelect={() => onSelect(memory.id)}
          />
        ))}
      </ul>
    </div>
  );
}
