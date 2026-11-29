// Native chart parity with the web card: histogram, unit formatting and the localized count name go through the same shared model.
import { buildChart, chartCsv, chartHit, chartNumberFormat, chartTable, chartUnitFormat, tooltipRows } from "@hermes/client/edu";
import type { ChartSpec } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { lt } from "./strings";

const nf = chartNumberFormat("en");
const hist = { type: "histogram", title: "Latency", unit: "ms", caption: "Source: probe", series: [{ name: "Latency", values: [12, 15, 18, 22, 25, 31, 33, 40, 41, 55] }] } as unknown as ChartSpec;
const text = { seriesName: (n: number) => lt("chartSeries", { n }, "de"), countName: lt("chartCount", {}, "de"), plain: nf.full };

describe("native chart parity", () => {
  it("draws a histogram as bars and names the count in the device language", () => {
    const m = buildChart(hist, { width: 320, height: 220, format: nf.full, compact: nf.compact });
    expect(m.bars.length).toBeGreaterThan(2);
    const fmt = chartUnitFormat("ms", nf.full);
    const b = m.bars[0]!;
    const h = chartHit(m, (m.bands.find((x) => x.index === b.index)!.x0 + m.bands.find((x) => x.index === b.index)!.x1) / 2, m.plot.y + m.plot.h - 2);
    expect(h).not.toBeNull();
    const tip = tooltipRows(hist, h!, fmt, text);
    expect(tip.title).toMatch(/ms/);            // the bin range carries the unit
    expect(tip.rows[0]!.name).toBe("Anzahl");   // counts do not
    expect(tip.rows[0]!.text).not.toMatch(/ms/);
    expect(chartTable(hist, fmt, text).columns).toContain("Anzahl");
  });
  it("puts the unit on values, in the CSV header and in the type name", () => {
    expect(chartUnitFormat("$M", nf.full)(12)).toBe("$12M");
    expect(chartUnitFormat("%", nf.full)(12)).toBe("12%");
    expect(chartCsv(hist, nf.full, text)).toContain("Anzahl");
    expect(lt("chartType_histogram", {}, "fr")).toBe("histogramme");
    expect(lt("chartShare", {}, "ja")).toBe("データを共有");
  });
});
