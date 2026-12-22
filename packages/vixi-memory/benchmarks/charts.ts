/**
 * Draws the four published charts from results.json and latency.json.
 *
 *   node benchmarks/charts.ts [--out benchmarks/results]
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Latency } from "./latency.ts";
import type { Results } from "./longitudinal-3yr.ts";
import type { Policy } from "./policies.ts";
import type { Summary } from "./statistics.ts";

/** Checked for color-blind separation and contrast on both surfaces; the order is part of that. */
const STYLE = `
text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:12px;fill:#666}
.title{font-size:18px;font-weight:600;fill:#191919}.sub{font-size:13px}
.panel{font-size:13px;font-weight:600;fill:#191919}.strong{fill:#191919}.bold{font-weight:600}
.num{font-variant-numeric:tabular-nums}.end{text-anchor:end}.mid{text-anchor:middle}
.halo{paint-order:stroke;stroke:#fff;stroke-width:5px;stroke-linejoin:round}
.surface{fill:#fff}.grid{stroke:#e7e7e7}.axis{stroke:#c2c2c2}.ref{stroke:#666;stroke-width:1.5;stroke-dasharray:5 4}
.leader{stroke:#c2c2c2;fill:none}.whisker{stroke:#191919;stroke-width:1.5}
.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.band{opacity:.14}.dot{stroke:#fff;stroke-width:2}
.s1{--c:#257de0}.s2{--c:#f47230}.s3{--c:#00b894}.s4{--c:#f2a600}.s0{--c:#b9bec6}
.fill{fill:var(--c)}.stroke{stroke:var(--c)}
@media (prefers-color-scheme:dark){
text{fill:#9c9c9c}.title,.panel,.strong{fill:#efefef}
.halo{stroke:#191919}.surface{fill:#191919}.grid{stroke:#303030}.axis,.leader{stroke:#474747}.ref{stroke:#9c9c9c}
.whisker{stroke:#efefef}.dot{stroke:#191919}
.s1{--c:#338ced}.s2{--c:#e76624}.s3{--c:#00a888}.s4{--c:#d28e05}.s0{--c:#5b616b}
}`;

const WIDTH = 960;
const MARGIN = 32;
const NAMES: Record<Policy, string> = {
  full: "GrowthRing V2 (full)",
  "add-only": "Add-only",
  "decay-only": "Decay-only (V1 rules)",
  "-ppr": "No graph ranking",
  "-negative": "No negative feedback",
  "-truthDecay": "No truth decay",
  "-scope": "No repo scopes",
  "-admission": "No admission gate",
};
/** A policy keeps its color in every chart. */
const COMPARED = [
  { policy: "full", tone: "s1", short: "Full" },
  { policy: "add-only", tone: "s2", short: "Add-only" },
  { policy: "decay-only", tone: "s3", short: "Decay-only" },
  { policy: "-truthDecay", tone: "s4", short: "No truth decay" },
] as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Axis {
  readonly max: number;
  readonly ticks: ReadonlyArray<number>;
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const at = (value: number) => String(Math.round(value * 10) / 10);
const text = (x: number, y: number, value: string, classes = "") =>
  `<text x="${at(x)}" y="${at(y)}" class="${classes}">${escape(value)}</text>`;
const line = (x1: number, y1: number, x2: number, y2: number, classes: string) =>
  `<line x1="${at(x1)}" y1="${at(y1)}" x2="${at(x2)}" y2="${at(y2)}" class="${classes}"/>`;
const integer = (value: number) => Math.round(value).toLocaleString("en-US");

const document = (
  height: number,
  title: string,
  subtitle: string,
  body: ReadonlyArray<string>,
  footnote: string,
) =>
  [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" role="img" aria-labelledby="t d">`,
    `<title id="t">${escape(title)}</title><desc id="d">${escape(subtitle)}</desc>`,
    `<style>${STYLE}</style>`,
    `<rect class="surface" width="${WIDTH}" height="${height}"/>`,
    text(MARGIN, 38, title, "title"),
    text(MARGIN, 60, subtitle, "sub"),
    ...body,
    text(MARGIN, height - 18, footnote),
    "</svg>",
    "",
  ].join("\n");

/** Round steps from zero, one step past the largest value when it needs the room. */
const axisFor = (largest: number, wanted = 5): Axis => {
  const raw = largest / wanted;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((size) => size >= raw)!;
  const count = Math.ceil(largest / step - 1e-9);
  return {
    max: count * step,
    ticks: Array.from({ length: count + 1 }, (_, index) => index * step),
  };
};

const legend = (x: number, y: number, items: ReadonlyArray<{ tone: string; name: string }>) => {
  let left = x;
  return items.map(({ tone, name }) => {
    const mark = `<rect x="${at(left)}" y="${y - 9}" width="12" height="10" rx="2" class="fill ${tone}"/>`;
    const label = text(left + 18, y, name, "strong");
    left += 18 + name.length * 6.6 + 22;
    return mark + label;
  });
};

const gridlines = (box: Box, axis: Axis, format: (value: number) => string) =>
  axis.ticks.map((tick) => {
    const y = box.y + box.h - (tick / axis.max) * box.h;
    return (
      line(box.x, y, box.x + box.w, y, tick === 0 ? "axis" : "grid") +
      text(box.x - 8, y + 4, format(tick), "num end")
    );
  });

/** Moves labels apart until none overlap, keeping their order. */
const spread = (wanted: ReadonlyArray<number>, gap: number, bottom: number) => {
  const order = wanted.map((_, index) => index).sort((a, b) => wanted[a]! - wanted[b]!);
  const placed = [...wanted];
  for (const [rank, index] of order.entries()) {
    if (rank > 0) placed[index] = Math.max(placed[index]!, placed[order[rank - 1]!]! + gap);
  }
  let limit = bottom;
  for (const index of order.toReversed()) {
    placed[index] = Math.min(placed[index]!, limit);
    limit = placed[index]! - gap;
  }
  return placed;
};

interface Series {
  readonly tone: string;
  readonly label: string;
  readonly points: ReadonlyArray<{ readonly x: number; readonly value: Summary }>;
}

const lineChart = (
  box: Box,
  axis: Axis,
  xMax: number,
  series: ReadonlyArray<Series>,
  options: {
    readonly format: (value: number) => string;
    readonly dots: boolean;
    /** Where there is no room for names, a swatch ties each value to the legend. */
    readonly names: boolean;
  },
) => {
  const px = (x: number) => box.x + (x / xMax) * box.w;
  const py = (value: number) => box.y + box.h - (value / axis.max) * box.h;
  const ends = spread(
    series.map(({ points }) => py(points.at(-1)!.value.mean)),
    16,
    box.y + box.h - 2,
  );
  const bands = series.map(({ tone, points }) => {
    const upper = points.map(({ x, value }) => `${at(px(x))},${at(py(value.mean + value.ci95))}`);
    const lower = points.map(
      ({ x, value }) => `${at(px(x))},${at(py(Math.max(0, value.mean - value.ci95)))}`,
    );
    return `<polygon class="fill band ${tone}" points="${[...upper, ...lower.toReversed()].join(" ")}"/>`;
  });
  const lines = series.map(({ tone, label, points }, index) => {
    const last = points.at(-1)!;
    const endY = py(last.value.mean);
    const labelY = ends[index]!;
    const right = box.x + box.w;
    return [
      `<polyline class="line stroke ${tone}" points="${points.map(({ x, value }) => `${at(px(x))},${at(py(value.mean))}`).join(" ")}"/>`,
      ...(options.dots ? points : [last]).map(
        ({ x, value }) =>
          `<circle class="fill dot ${tone}" cx="${at(px(x))}" cy="${at(py(value.mean))}" r="5"><title>${escape(`${label}, day ${x}: ${options.format(value.mean)} ± ${options.format(value.ci95)}`)}</title></circle>`,
      ),
      Math.abs(labelY - endY) > 3
        ? `<polyline class="leader" points="${at(right + 7)},${at(endY)} ${at(right + 13)},${at(labelY)} ${at(right + 16)},${at(labelY)}"/>`
        : "",
      options.names
        ? ""
        : `<rect class="fill ${tone}" x="${at(right + 19)}" y="${at(labelY - 4)}" width="8" height="8" rx="2"/>`,
      `<text x="${at(right + (options.names ? 19 : 31))}" y="${at(labelY + 4)}"><tspan class="strong bold num">${options.format(last.value.mean)}</tspan>${options.names ? ` ${escape(label)}` : ""}</text>`,
    ].join("");
  });
  // The first series is the one the chart is about, so it goes on top.
  return [...bands, ...lines.toReversed()];
};

const dayAxis = (box: Box, days: ReadonlyArray<number>, xMax: number, title: string) => [
  ...days.map((day) =>
    text(box.x + (day / xMax) * box.w, box.y + box.h + 18, integer(day), "num mid"),
  ),
  text(box.x + box.w / 2, box.y + box.h + 36, title, "mid"),
];

/** Flat at the baseline, rounded at the data end. */
const column = (x: number, base: number, width: number, height: number, classes: string) => {
  const r = Math.min(4, height);
  return `<path class="${classes}" d="M${at(x)} ${at(base)}v${at(r - height)}q0 ${-r} ${r} ${-r}h${at(width - 2 * r)}q${r} 0 ${r} ${r}v${at(height - r)}z"/>`;
};
const row = (x: number, y: number, width: number, height: number, classes: string) => {
  const r = Math.min(4, width);
  return `<path class="${classes}" d="M${at(x)} ${at(y)}h${at(width - r)}q${r} 0 ${r} ${r}v${at(height - 2 * r)}q0 ${r} ${-r} ${r}h${at(r - width)}z"/>`;
};

const seedNote = ({ config }: Results) => `${config.seeds.length} seeds, synthetic workload`;

export const activeMemoryChart = (data: Results) => {
  const box: Box = { x: 88, y: 112, w: 690, h: 330 };
  const { trajectory } = data.results;
  const { days, workingSetCap } = data.config;
  const series = COMPARED.filter(({ policy }) => policy !== "-truthDecay").map(
    ({ policy, tone, short }): Series => ({
      tone,
      label: short,
      points: trajectory[policy].map((point) => ({ x: point.day, value: point })),
    }),
  );
  const fullest = Math.max(
    ...data.results.runs
      .filter(({ policy }) => policy === "full")
      .flatMap((run) => run.trajectory.map(({ activeCount }) => activeCount)),
  );
  if (fullest >= workingSetCap) throw new Error("The subtitle no longer holds: V2 hit the bound.");
  const largest = Math.max(
    ...series.flatMap(({ points }) => points.map(({ value }) => value.mean + value.ci95)),
  );
  const axis = axisFor(largest);
  const capY = box.y + box.h - (workingSetCap / axis.max) * box.h;
  return document(
    528,
    "Active memories over three years",
    `What recall searches each day, sleeping repos left out. V2 levels off by forgetting; no run of it reached the bound.`,
    [
      ...legend(
        MARGIN,
        88,
        COMPARED.filter(({ policy }) => policy !== "-truthDecay").map(({ policy, tone }) => ({
          tone,
          name: NAMES[policy],
        })),
      ),
      ...gridlines(box, axis, integer),
      ...lineChart(box, axis, days, series, { format: integer, dots: false, names: true }),
      line(box.x, capY, box.x + box.w, capY, "ref"),
      text(box.x + 8, capY - 8, `Working-set bound: ${workingSetCap}`, "strong halo"),
      ...dayAxis(box, [0, 90, 180, 365, 730, 1_095], days, "Day"),
      `<text transform="translate(${MARGIN - 6} ${box.y + box.h / 2}) rotate(-90)" class="mid">Active memories</text>`,
    ],
    `Mean and 95% confidence band, ${seedNote(data)}.`,
  );
};

export const ablationChart = (data: Results) => {
  const { policies } = data.config;
  const rowHeight = 34;
  const top = 126;
  const height = policies.length * rowHeight;
  const labels = 172;
  const gap = 34;
  const panelWidth = (WIDTH - MARGIN * 2 - labels - gap * 2) / 3;
  const panels = [
    { metric: "mrr", title: "MRR", hint: "higher is better" },
    { metric: "precisionAt5", title: "Precision@5", hint: "higher is better" },
    { metric: "staleIntrusionRate", title: "Stale intrusion", hint: "lower is better" },
  ] as const;
  return document(
    top + height + 62,
    "What each mechanism is worth in Year 3",
    `Full system against seven variants with one part removed or replaced, day ${integer(data.config.days)}.`,
    [
      ...policies.map((policy, index) =>
        text(
          MARGIN,
          top + index * rowHeight + rowHeight / 2 + 4,
          NAMES[policy],
          policy === "full" ? "strong bold" : "strong",
        ),
      ),
      ...panels.flatMap(({ metric, title, hint }, index) => {
        const x = MARGIN + labels + index * (panelWidth + gap);
        const values = policies.map((policy) => data.results.aggregate[policy].at(-1)![metric]);
        const axis = axisFor(Math.max(...values.map(({ mean, ci95 }) => mean + ci95)), 4);
        // Room on the right for the value printed after the longest whisker.
        const scale = (panelWidth - 42) / axis.max;
        return [
          `<text x="${at(x)}" y="96"><tspan class="panel">${title}</tspan>  ${hint}</text>`,
          ...axis.ticks.map(
            (tick) =>
              line(
                x + tick * scale,
                top - 6,
                x + tick * scale,
                top + height,
                tick === 0 ? "axis" : "grid",
              ) + text(x + tick * scale, top - 12, String(Number(tick.toFixed(2))), "num mid"),
          ),
          ...policies.map((policy, order) => {
            const { mean, ci95 } = values[order]!;
            const y = top + order * rowHeight + 7;
            const middle = y + 10;
            const low = x + Math.max(0, mean - ci95) * scale;
            const high = x + (mean + ci95) * scale;
            return [
              row(x, y, mean * scale, 20, `fill ${policy === "full" ? "s1" : "s0"}`),
              line(low, middle, high, middle, "whisker"),
              line(low, middle - 4, low, middle + 4, "whisker"),
              line(high, middle - 4, high, middle + 4, "whisker"),
              text(high + 7, middle + 4, mean.toFixed(3), "strong num halo"),
            ].join("");
          }),
        ];
      }),
    ],
    `Bars are means, whiskers 95% confidence intervals; ${seedNote(data)}.`,
  );
};

export const truthClockChart = (data: Results) => {
  const { checkpoints, days } = data.config;
  const top = 128;
  const height = 270;
  const panelWidth = 196;
  const labelRoom = 105;
  const summaries = (
    pick: (point: Results["results"]["aggregate"]["full"][number]) => Summary | null,
  ) =>
    COMPARED.flatMap(({ policy, tone, short }): ReadonlyArray<Series> => {
      const points = data.results.aggregate[policy].flatMap((point) => {
        const value = pick(point);
        return value === null ? [] : [{ x: point.day, value }];
      });
      return points.length === 0 ? [] : [{ tone, label: short, points }];
    });
  const panels = [
    { title: "MRR", hint: "higher is better", series: summaries((point) => point.mrr) },
    {
      title: "Stale intrusion",
      hint: "lower is better",
      series: summaries((point) => point.staleIntrusionRate),
    },
    {
      title: "Weight of outdated facts",
      hint: "lower is better",
      series: summaries((point) => point.drift.weight),
    },
  ];
  return document(
    top + height + 88,
    "Used is not true",
    "With truth decay, an outdated fact fades even while it is still recalled. The effect on the answers is small.",
    [
      ...legend(
        MARGIN,
        88,
        COMPARED.map(({ policy, tone }) => ({ tone, name: NAMES[policy] })),
      ),
      ...panels.flatMap(({ title, hint, series }, index) => {
        const box: Box = {
          x: MARGIN + 26 + index * (panelWidth + labelRoom),
          y: top,
          w: panelWidth,
          h: height,
        };
        const axis = axisFor(
          Math.max(
            ...series.flatMap(({ points }) => points.map(({ value }) => value.mean + value.ci95)),
          ),
        );
        return [
          `<text x="${at(box.x - 26)}" y="${top - 14}"><tspan class="panel">${title}</tspan>  ${hint}</text>`,
          ...gridlines(box, axis, (value) => String(Number(value.toFixed(2)))),
          ...lineChart(box, axis, days, series, {
            format: (value) => value.toFixed(3),
            dots: true,
            names: false,
          }),
          // 90 and 180 share the space of one label at this width.
          ...dayAxis(
            box,
            checkpoints.filter((day) => day !== 90),
            days,
            "Day",
          ),
        ];
      }),
    ],
    `Mean and 95% confidence band at days ${checkpoints.join(", ")}; ${seedNote(data)}. Outdated facts: still recalled, never confirmed again.`,
  );
};

export const latencyChart = (latency: Latency) => {
  const top = 128;
  const height = 250;
  const gap = 58;
  const panelWidth = (WIDTH - MARGIN * 2 - 40 - gap * 2) / 3;
  const v1 = latency.v1.at(-1)!;
  const v2 = latency.v2.at(-1)!;
  const byYear = (pick: (year: Latency["v1"][number]) => number) =>
    latency.v1.map((year, index) => ({
      name: `Year ${year.year}`,
      v1: pick(year),
      v2: pick(latency.v2[index]!),
    }));
  const milliseconds = (value: number) => (value < 10 ? value.toFixed(1) : integer(value));
  const panels = [
    {
      title: "Recall latency, Year 3",
      unit: "ms",
      format: milliseconds,
      groups: (["p50", "p95", "p99"] as const).map((name) => ({
        name,
        v1: v1.recallMs[name],
        v2: v2.recallMs[name],
      })),
    },
    {
      title: "Operations in the log",
      unit: "thousands",
      format: (value: number) => value.toFixed(1),
      groups: byYear((year) => year.ops / 1_000),
    },
    {
      title: "Rebuild from the log",
      unit: "seconds",
      format: (value: number) => value.toFixed(value < 10 ? 2 : 1),
      groups: byYear((year) => year.refoldMs / 1_000),
    },
  ];
  return document(
    top + height + 62,
    "Recall latency and log growth, V1 against V2",
    "The same three simulated years through both engines, on disk with a write-ahead log.",
    [
      ...legend(MARGIN, 88, [
        { tone: "s3", name: "V1" },
        { tone: "s1", name: "GrowthRing V2" },
      ]),
      ...panels.flatMap(({ title, unit, format, groups }, index) => {
        const box: Box = {
          x: MARGIN + 40 + index * (panelWidth + gap),
          y: top,
          w: panelWidth,
          h: height,
        };
        const axis = axisFor(
          Math.max(...groups.flatMap((group) => [group.v1, group.v2])) * 1.06,
          4,
        );
        const slot = box.w / groups.length;
        const bar = 24;
        const separation = 10;
        return [
          `<text x="${at(box.x - 40)}" y="${top - 16}"><tspan class="panel">${title}</tspan>  ${unit}</text>`,
          ...gridlines(box, axis, (value) => String(Number(value.toFixed(2)))),
          ...groups.map((group, order) => {
            const middle = box.x + slot * (order + 0.5);
            const base = box.y + box.h;
            const drawn = [
              { value: group.v1, x: middle - bar - separation / 2, tone: "s3" },
              { value: group.v2, x: middle + separation / 2, tone: "s1" },
            ].map(({ value, x, tone }) => {
              const tall = (value / axis.max) * box.h;
              return (
                column(x, base, bar, tall, `fill ${tone}`) +
                text(x + bar / 2, base - tall - 6, format(value), "strong num mid halo")
              );
            });
            return drawn.join("") + text(middle, base + 18, group.name, "mid");
          }),
        ];
      }),
    ],
    `One seed, wall clock, no embeddings. ${integer(v2.recallMs.samples)} recalls per engine and year.`,
  );
};

const main = () => {
  const { values } = NodeUtil.parseArgs({
    options: { out: { type: "string", default: NodePath.join(import.meta.dirname, "results") } },
  });
  const read = <T>(name: string): T =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(values.out, name), "utf8")) as T;
  const results = read<Results>("results.json");
  const charts = {
    "active-memory-3yr": activeMemoryChart(results),
    "quality-ablation-yr3": ablationChart(results),
    "truth-clock-trajectory": truthClockChart(results),
    "latency-and-oplog": latencyChart(read<Latency>("latency.json")),
  };
  for (const [name, svg] of Object.entries(charts)) {
    NodeFS.writeFileSync(NodePath.join(values.out, `${name}.svg`), svg);
    console.log(`wrote ${name}.svg`);
  }
};

if (import.meta.main) main();
