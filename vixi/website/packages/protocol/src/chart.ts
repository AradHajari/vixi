// Data charts in chat (```chart fences, live-card graph nodes). Same fields as the chart_create tool
// (python/hermes_cloud/hermes_cloud/hermes_plugin/files.py CHART_SCHEMA) so the agent learns one vocabulary.
// Lenient input shapes are normalised by normalizeChart (@hermes/client/edu) and its Python mirror
// (python/hermes_files/hermes_files/chartspec.py); fixtures/chart-normalize.json keeps the two in step.
import { z } from "zod";
import { CHART_TYPES } from "./chart-shape.ts";

export * from "./chart-shape.ts";

/** Fenced block language for data charts. */
export const CHART_LANG = "chart";
export const CHART_LIMITS = { series: 8, labels: 100, values: 500, points: 2000, pieSlices: 12, bins: 30 } as const;

const Num = z.number().finite();
export const ChartSeries = z.object({
  name: z.string().max(80).optional(),
  values: z.array(Num.nullable()).max(CHART_LIMITS.values).optional(),
  x: z.array(Num).max(CHART_LIMITS.points).optional(),
  y: z.array(Num).max(CHART_LIMITS.points).optional(),
  color: z.string().max(32).optional(),
});
export type ChartSeries = z.infer<typeof ChartSeries>;

export const ChartSpec = z.object({
  version: z.literal(1).default(1),
  type: z.enum(CHART_TYPES).default("bar"),
  title: z.string().max(120).optional(),
  labels: z.array(z.string().max(60)).max(CHART_LIMITS.labels).optional(),
  series: z.array(ChartSeries).min(1).max(CHART_LIMITS.series),
  x_label: z.string().max(80).optional(),
  y_label: z.string().max(80).optional(),
  stacked: z.boolean().optional(),
  /** "$", "€", "£", "¥" go in front of numbers, anything else ("%", "ms", "$M") after. */
  unit: z.string().max(16).optional(),
  /** One line under the chart (source, date). */
  caption: z.string().max(200).optional(),
  /** Histogram only: number of bins (default automatic, 3 to 30). */
  bins: z.number().int().min(2).max(CHART_LIMITS.bins).optional(),
}).superRefine((s, ctx) => {
  s.series.forEach((se, i) => {
    if (s.type === "scatter") {
      const nx = se.x?.length ?? 0, ny = se.y?.length ?? 0;
      if (!nx || nx !== ny) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", i], message: "a scatter series needs x and y lists of the same length" });
    } else if (!se.values?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", i, "values"], message: "values must be a non-empty list of numbers" });
    }
  });
  if (s.type !== "scatter" && s.series.every((se) => !se.values?.some((v) => v != null))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series"], message: "the chart needs at least one number" });
  }
  if (s.type === "pie") {
    const vals = s.series[0]?.values ?? [];
    if (vals.some((v) => v != null && v < 0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", 0, "values"], message: "pie values must not be negative" });
    else if (!vals.some((v) => v != null && v > 0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", 0, "values"], message: "a pie needs at least one value above 0" });
  }
});
export type ChartSpec = z.infer<typeof ChartSpec>;

