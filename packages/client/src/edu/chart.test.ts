import { afterEach, describe, expect, it, vi } from "vitest";
import { looksLikeChart, type ChartSpec } from "@hermes/protocol";
import fixtures from "../../../protocol/src/fixtures/chart-normalize.json" with { type: "json" };
import { parseVisual } from "./blocks.ts";
import { buildChart, chartColor, chartHit, chartCsv, chartLegend, chartNumberFormat, chartTable, chartUnitFormat, histogramBins, normalizeChart, parseChartSpec, tooltipRows } from "./chart.ts";

const B6 = { type: "bar", title: "City Populations", items: [{ label: "Toronto", value: 2794356 }, { label: "Montreal", value: 1762949 }] };
const spec = (s: object): ChartSpec => {
  const r = normalizeChart(s);
  if (!r?.ok) throw new Error(JSON.stringify(r));
  return r.spec;
};

describe("normalizeChart (shared fixture, mirrored by python chartspec)", () => {
  it.each(fixtures.map((f) => [f.name, f] as const))("%s", (_name, f) => {
    expect(JSON.parse(JSON.stringify(normalizeChart(f.input)))).toEqual(f.expect);
  });
  it("covers the B6 shapes from both runs", () => {
    const web = normalizeChart(B6), api = normalizeChart({ graph: { items: B6.items } });
    expect(web).toMatchObject({ ok: true, warnings: [], spec: { type: "bar", labels: ["Toronto", "Montreal"], series: [{ values: [2794356, 1762949] }] } });
    expect(api?.ok && api.spec.series).toEqual(web?.ok && web.spec.series);
  });
  it("uses the given label for the merged pie slice", () => {
    const r = normalizeChart({ type: "pie", labels: [..."abcdefghijklmn"], series: [{ values: Array(14).fill(1) }] }, { otherLabel: "Autre" });
    expect(r?.ok && r.spec.labels?.at(-1)).toBe("Autre");
  });
  it("warnings go through `say` so the apps can translate them", () => {
    const r = normalizeChart({ values: ["1,200", 3] }, { say: (w) => `[${w.code}]` });
    expect(r).toMatchObject({ ok: true, warnings: ["[valuesText]"] });
    const pie = normalizeChart({ type: "pie", values: Array.from({ length: 14 }, () => 1) }, { say: (w) => JSON.stringify(w) });
    expect(pie?.ok && pie.warnings).toEqual(['{"code":"slicesMerged","n":11}']);
  });
  it("looksLikeChart keeps math graphs out", () => {
    expect(looksLikeChart({ items: [{ kind: "fn", expr: "x" }], x: [-5, 5], y: [-1, 1] })).toBe(false);
    expect(looksLikeChart(B6)).toBe(true);
    expect(looksLikeChart({ chart: { labels: ["a"], datasets: [] } })).toBe(true);
  });
  it("parseChartSpec gives friendly errors", () => {
    expect(parseChartSpec('{"type": "bar",')).toMatchObject({ ok: false, error: expect.stringMatching(/^The chart data is not valid JSON/) });
    expect(parseChartSpec('{"hello": 1}')).toEqual({ ok: false, error: "This chart needs labels and series (or rows of label and value)." });
    expect(parseChartSpec('{"labels":["a"],"series":[{"values":[1]}],}')).toMatchObject({ ok: true, kind: "chart" });
  });
});

describe("buildChart", () => {
  const fmt = chartNumberFormat("en");
  const opts = { width: 400, height: 260, format: fmt.full, compact: fmt.compact };
  it("draws two bars from one baseline with ticks from 0", () => {
    const m = buildChart(spec(B6), opts);
    expect(m.bars).toHaveLength(2);
    const [t, mo] = m.bars;
    expect(t!.y + t!.h).toBeCloseTo(mo!.y + mo!.h, 1);
    expect(t!.h).toBeGreaterThan(mo!.h);
    expect(m.valueTicks[0]!.value).toBe(0);
    expect(m.valueTicks.map((x) => x.label)).toEqual(["0", "1M", "2M", "3M"]);
    expect(m.zero).toBeCloseTo(t!.y + t!.h, 1);
  });
  it("caps a single bar's width", () => {
    const m = buildChart(spec({ labels: ["only"], series: [{ values: [5] }] }), opts);
    expect(m.bars[0]!.w).toBeLessThanOrEqual(64);
  });
  it("puts a negative bar below the zero line", () => {
    const m = buildChart(spec({ labels: ["up", "down"], series: [{ values: [3, -2] }] }), opts);
    const neg = m.bars.find((b) => b.index === 1)!;
    expect(neg.y).toBeCloseTo(m.zero!, 1);
    expect(neg.h).toBeGreaterThan(0);
  });
  it("hits the band under the pointer", () => {
    const m = buildChart(spec(B6), opts);
    const b = m.bands[1]!;
    expect(chartHit(m, (b.x0 + b.x1) / 2, m.plot.y + 10)).toEqual({ index: 1 });
    expect(chartHit(m, -5, 10)).toBeNull();
  });
  it("splits a [1,1] pie into two half arcs", () => {
    const m = buildChart(spec({ type: "pie", labels: ["a", "b"], series: [{ values: [1, 1] }] }), opts);
    expect(m.slices).toHaveLength(2);
    for (const s of m.slices) expect(s.a1 - s.a0).toBeCloseTo(Math.PI, 6);
    expect(chartHit(m, m.pie!.cx + (m.pie!.r0 + m.pie!.r1) / 2, m.pie!.cy)).toEqual({ index: 0 });
    expect(chartLegend(spec({ type: "pie", labels: ["a", "b"], series: [{ values: [1, 3] }] })).map((l) => l.share)).toEqual([0.25, 0.75]);
  });
  it("breaks lines at gaps and draws dots for short series", () => {
    const m = buildChart(spec({ type: "line", labels: ["a", "b", "c", "d"], series: [{ values: [1, null, 3, 4] }] }), opts);
    expect(m.lines[0]!.d.match(/M/g)).toHaveLength(2);
    expect(m.dots).toHaveLength(3);
  });
  it("builds tooltips, totals and the data table", () => {
    const s = spec({ type: "bar", stacked: true, labels: ["a"], series: [{ name: "x", values: [2794356] }, { name: "y", values: [1] }] });
    const t = tooltipRows(s, { index: 0 }, fmt.full);
    expect(t.title).toBe("a");
    expect(t.rows.map((r) => r.text)).toEqual(["2,794,356", "1"]);
    expect(t.total).toBe("2,794,357");
    expect(chartTable(spec(B6), fmt.full).rows).toEqual([["Toronto", "2,794,356"], ["Montreal", "1,762,949"]]);
  });
});

describe("chartNumberFormat", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("formats compact and full numbers", () => {
    const f = chartNumberFormat("en");
    expect(f.compact(2794356)).toBe("2.8M");
    expect(f.full(2794356)).toBe("2,794,356");
  });
  it("falls back to k/M/B when compact notation is missing", () => {
    const Real = Intl.NumberFormat;
    // An engine that ignores `notation` (prints the plain number).
    vi.stubGlobal("Intl", { ...Intl, NumberFormat: function (loc?: string, o?: Intl.NumberFormatOptions) {
      const { notation: _n, ...rest } = o ?? {};
      return new Real(loc, rest);
    } });
    const f = chartNumberFormat("en");
    expect(f.compact(2794356)).toBe("2.8M");
    expect(f.compact(1500)).toBe("1.5k");
    expect(f.compact(12)).toBe("12");
  });
});

describe("chartColor", () => {
  it("accepts what react-native-svg can paint and rejects design-token words", () => {
    for (const ok of ["#2563eb", "#fff", "rgb(1, 2, 3)", "hsla(10, 50%, 50%, 0.5)", "Red", "rebeccapurple"]) expect(chartColor(ok)).toBe(ok);
    for (const bad of ["accent", "primary", "var(--x)", "", "#12", "rgb(", undefined]) expect(chartColor(bad)).toBeNull();
  });
});

describe("parseVisual error kind", () => {
  it("names the renderer the error came from, not the fence language", () => {
    const pie = parseVisual("graph", JSON.stringify({ type: "pie", labels: ["a", "b"], series: [{ values: [-1, 2] }] }));
    expect(pie).toMatchObject({ ok: false, kind: "chart" });
    const g = parseVisual("graph", JSON.stringify({ items: [{ kind: "nope" }] }));
    expect(g).toMatchObject({ ok: false, kind: "graph" });
    expect(parseVisual("chart", "{}")).toMatchObject({ ok: false, kind: "chart" });
  });
});

describe("unit, caption, histogram", () => {
  const fmt = chartNumberFormat("en");
  const opts = { width: 400, height: 260, format: fmt.full, compact: fmt.compact };
  it("puts currency symbols in front and other units after", () => {
    expect(chartUnitFormat("$", fmt.full)(1200)).toBe("$1,200");
    expect(chartUnitFormat("£", fmt.full)(-5)).toBe("-£5");
    expect(chartUnitFormat("%", fmt.full)(12.5)).toBe("12.5%");
    expect(chartUnitFormat("ms", fmt.full)(35)).toBe("35 ms");
    expect(chartUnitFormat("$M", fmt.full)(12)).toBe("$12M");
    expect(chartUnitFormat(undefined, fmt.full)(3)).toBe("3");
  });
  it("keeps unit, caption and bins (with aliases) in the spec", () => {
    const r = normalizeChart({ type: "bar", labels: ["a"], series: [{ values: [1] }], units: "kg", source: "Census" });
    expect(r).toMatchObject({ ok: true, spec: { unit: "kg", caption: "Census" } });
    const h = normalizeChart({ type: "hist", values: [1, 2, 2, 3, 9], bins: 4, labels: ["x"] });
    expect(h).toMatchObject({ ok: true, spec: { type: "histogram", bins: 4, series: [{ values: [1, 2, 2, 3, 9] }] } });
    expect(h?.ok && h.spec.labels).toBeUndefined();
  });
  it("histogram: one series, gaps dropped", () => {
    const h = normalizeChart({ type: "histogram", series: [{ values: [1, null, 3] }, { values: [5] }] });
    expect(h?.ok && h.spec.series).toEqual([{ values: [1, 3] }]);
  });
  it("buckets values into 3 to 30 bins, counting every value once", () => {
    const vals = Array.from({ length: 200 }, (_, i) => (i * 37) % 101);
    const h = histogramBins(vals);
    expect(h.counts.length).toBeGreaterThanOrEqual(3);
    expect(h.counts.length).toBeLessThanOrEqual(30);
    expect(h.counts.reduce((a, b) => a + b, 0)).toBe(200);
    expect(histogramBins([1, 1, 1]).counts.reduce((a, b) => a + b, 0)).toBe(3);
    expect(histogramBins([0, 10], 5).counts).toEqual([1, 0, 0, 0, 1]);
    expect(histogramBins([1, 2, 3, 4], 2).counts).toEqual([2, 2]);
    expect(histogramBins([]).total).toBe(0);
  });
  it("draws adjacent bars with bin ranges, tooltip and table", () => {
    const s = spec({ type: "histogram", values: [1, 2, 2, 3, 8, 9], bins: 2, unit: "$" });
    const m = buildChart(s, opts);
    expect(m.type).toBe("histogram");
    expect(m.bars).toHaveLength(2);
    const [a, b] = m.bars;
    expect(b!.x - (a!.x + a!.w)).toBeLessThan(2);
    expect(m.categoryLabels.map((c) => c.text)).toEqual(["$1–$5", "$5–$9"]);
    expect(m.valueTicks.every((t) => !t.label.includes("$"))).toBe(true);
    const f = chartUnitFormat("$", fmt.full);
    expect(tooltipRows(s, { index: 0 }, f)).toMatchObject({ title: "$1–$5", rows: [{ name: "Count", text: "4" }] });
    expect(chartTable(s, f, { countName: "N" })).toEqual({ columns: ["", "N"], rows: [["$1–$5", "4"], ["$5–$9", "2"]] });
  });
  it("applies the unit to value ticks and to the table", () => {
    const s = spec({ labels: ["a", "b"], series: [{ values: [1000000, 2000000] }], unit: "€" });
    expect(buildChart(s, opts).valueTicks.map((t) => t.label)).toContain("€1M");
    expect(chartTable(s, chartUnitFormat("€", fmt.full)).rows[0]).toEqual(["a", "€1,000,000"]);
  });
  it("exports CSV with raw numbers, the unit in the header and safe quoting", () => {
    const s = spec({ labels: ["a, b", "=x"], series: [{ name: "Rev", values: [1.5, null] }], unit: "$M", x_label: "Q" });
    expect(chartCsv(s, fmt.full)).toBe('Q,Rev ($M)\r\n"a, b",1.5\r\n\'=x,');
    const h = spec({ type: "histogram", values: [1, 2, 3, 4], bins: 2, unit: "ms" });
    expect(chartCsv(h, fmt.full)).toBe(",Count\r\n1 ms–2.5 ms,2\r\n2.5 ms–4 ms,2");
  });
  it("stacked bar, barh and area share one scale and stack segments", () => {
    const base = { labels: ["a", "b"], stacked: true, series: [{ name: "x", values: [3, 1] }, { name: "y", values: [2, 4] }] };
    for (const type of ["bar", "barh"] as const) {
      const m = buildChart(spec({ ...base, type }), opts);
      expect(m.bars).toHaveLength(4);
      const a0 = m.bars.find((b) => b.series === 0 && b.index === 0)!, a1 = m.bars.find((b) => b.series === 1 && b.index === 0)!;
      if (type === "bar") { expect(a1.y + a1.h).toBeCloseTo(a0.y, 1); expect(a1.x).toBeCloseTo(a0.x, 1); } else { expect(a1.x).toBeCloseTo(a0.x + a0.w, 1); expect(a1.y).toBeCloseTo(a0.y, 1); }
      expect(m.valueTicks.at(-1)!.value).toBeGreaterThanOrEqual(5);
    }
    const area = buildChart(spec({ ...base, type: "area" }), opts);
    expect(area.areas).toHaveLength(2);
    expect(area.valueTicks.at(-1)!.value).toBeGreaterThanOrEqual(5);
    expect(area.points.find((p) => p.series === 1 && p.index === 1)!.cy).toBeLessThan(area.points.find((p) => p.series === 0 && p.index === 1)!.cy);
  });
});
