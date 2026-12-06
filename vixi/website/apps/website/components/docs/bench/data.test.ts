import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as data from "./data";

const REPO = join(__dirname, "../../../../..");
const PAGE = "app/[locale]/(site)/docs/benchmarks/page.tsx";
const site = (file: string) => readFileSync(join(__dirname, "../../..", file), "utf8");
const files = new Map<string, string[]>();
const lines = (file: string) => {
  if (!files.has(file)) files.set(file, readFileSync(join(REPO, file), "utf8").split("\n"));
  return files.get(file)!;
};
/** Where each row of data.ts comes from, in the same order. Read here only, so it never reaches the browser. */
type Source = { file: string; line: number; key: string; raw?: Record<string, string> };
const sources = JSON.parse(site("components/docs/bench/sources.json")) as { wording: Array<[string, string]>; rows: Record<string, Source[]> };
/** Fields that are our own labels, not source text. */
const LABELS = new Set(["family", "who"]);
const NUMBER = /\d+(?:[.,]\d+)*/g;

const sets = Object.entries(data).map(([name, value]) => [name, (Array.isArray(value) ? value : Object.values(value)) as Array<Record<string, unknown>>] as const);

it("every value and number is on its source line", () => {
  let count = 0;
  let values = 0;
  let numbers = 0;
  const bad: string[] = [];
  expect(sets.map(([name]) => name).sort()).toEqual(Object.keys(sources.rows).sort());
  for (const [name, rows] of sets) {
    expect(sources.rows[name]!.length, name).toBe(rows.length);
    rows.forEach((row, i) => {
      const src = sources.rows[name]![i]!;
      const line = lines(src.file)[src.line - 1] ?? "";
      count++;
      for (const [field, shown] of Object.entries(row)) {
        if (LABELS.has(field) || typeof shown !== "string" || !shown) continue;
        // Reworded text: the original must be in the source, and only the listed wording may differ.
        const v = src.raw?.[field] ?? shown;
        if (sources.wording.reduce((t, [a, b]) => t.replaceAll(a, b), v) !== shown) bad.push(`${name} ${i} ${field} is changed: ${shown}`);
        values++;
        numbers += v.match(NUMBER)?.length ?? 0;
        // A table value must be a whole cell; text taken from inside a sentence must be in that line.
        const inCell = line.startsWith("|") && !["FACTS", "MEMORY"].includes(name);
        const ok = inCell ? line.slice(1, -1).split(/(?<!\\)\|/).some((c) => c.trim() === v) : line.includes(v);
        if (!ok) bad.push(`${name} ${src.file}:${src.line} ${field}: ${v}`);
      }
    });
  }
  console.log(`checked ${count} rows, ${values} values, ${numbers} numbers`);
  expect(bad).toEqual([]);
});

it("the wording list only removes document references", () => {
  const removed = sources.wording.flatMap(([a, b]) => [a.match(NUMBER)?.join() ?? "", b.match(NUMBER)?.join() ?? ""]).filter(Boolean);
  // Section numbers of the research draft, and "task 2", which stays.
  expect(removed).toEqual(["6.11", "6.11", "6.1", "2", "2"]);
});

it("has every registered run, comparison and safety row", () => {
  const reg = JSON.parse(lines("docs/research/final_runs.json").join("\n"));
  expect(sources.rows.RUNS!.map((r) => r.key)).toEqual(expect.arrayContaining(reg.runs.map((r: { run: string }) => r.run)));
  expect([data.RUNS.length, data.PAIRS.length, data.SAFETY.length]).toEqual([reg.runs.length, reg.pairs.length, reg.manual.length]);
  for (const p of reg.pairs) expect(data.PAIRS.some((x) => x.benchmark === p.benchmark && x.delta === p.delta), p.benchmark).toBe(true);
});

it("the page types no result itself", () => {
  // The one typed date is when final_runs.json, which has no date inside, last changed.
  const text = site(PAGE).replace(/className="[^"]*"/g, "").replace(/(?:min|h|w|x|y)=\{\d+\}/g, "").replace("last changed on 2026-11-21", "");
  expect(text.match(/\d+\.\d+%?|\d+%|[+-]\d+/g)?.filter((n) => !["95%", "5.5", "4.1", "0.23"].includes(n)) ?? []).toEqual([]);
});

it("nothing the browser gets names a private source path", () => {
  const PRIVATE = /docs\/(?:research|benchmarks)|benchmarks\/results|(?:^|[^\w])results\/|evals\/|UPSTREAM-VS-VIXI|(?:summary|run|results)\.jsonl?\b|paper \d|sources\.json/;
  for (const f of ["components/docs/bench/data.ts", "components/docs/bench/explorer.tsx", "components/docs/bench/families.ts", PAGE]) {
    expect(site(f).split("\n").filter((l) => PRIVATE.test(l)), f).toEqual([]);
  }
});
