"use client";
import { useMemo, useState, type CSSProperties } from "react";
import { cx } from "@vixi/ui/lib/cx";
import { RUNS, type Family, type Run } from "./data";
import { FAMILY_NAMES } from "./families";

const WHO: Record<Run["who"], string> = { vixi: "Vixi", stock: "Stock Hermes Agent", baseline: "Other same-model baseline" };
const splitName = (s: Run["split"]) => (s === "dev" ? "Dev" : "Held-out");
/** Only used to draw the bar. The page always shows the source's own text. */
const parse = (score: string) => (score.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number) as [number, number, number];

function Pills<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="text-[13px] text-muted">{label}</span>
      {options.map(([v, name]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={cx("min-h-11 rounded-full px-4 text-[14px] font-medium lg:min-h-9", value === v ? "bg-ink text-ink-fg" : "bg-mist text-muted hover:text-ink")}>{name}</button>
      ))}
    </div>
  );
}

export function SplitBadge({ split }: { split: string }) {
  const dev = split === "dev";
  const heldOut = !dev && split !== "-";
  return <span className={cx("inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12.5px] font-medium ring-1 ring-inset", heldOut ? "bg-ink text-ink-fg ring-transparent" : "bg-paper text-muted ring-[var(--muted)]")}>{dev ? "Dev" : heldOut ? "Held-out" : "Not run"}</span>;
}

function Bars({ rows }: { rows: Run[] }) {
  return (
    <ul className="!m-0 flex !list-none flex-col gap-5 !p-0">
      {rows.map((r, i) => {
        const [score, lo, hi] = parse(r.score);
        return (
          <li key={i} className="!m-0 !p-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-[14px] leading-snug">
              <span className="text-ink">{r.arm} <span className="text-muted">({WHO[r.who]})</span></span>
              <span className="font-medium tabular-nums text-ink">{r.score}</span>
            </div>
            <div aria-hidden className="relative my-1 h-[18px] border-s border-[var(--muted)]" style={{ "--c": `var(--c-${r.who})` } as CSSProperties}>
              <span className="bench-bar" data-split={splitName(r.split) === "Dev" ? "dev" : "test"} style={{ width: `${score}%` }} />
              <span className="absolute top-[8px] h-[2px] bg-ink" style={{ insetInlineStart: `${lo}%`, width: `${hi - lo}%` }} />
              <span className="absolute top-[4px] h-[10px] w-[2px] bg-ink" style={{ insetInlineStart: `calc(${lo}% - 1px)` }} />
              <span className="absolute top-[4px] h-[10px] w-[2px] bg-ink" style={{ insetInlineStart: `calc(${hi}% - 1px)` }} />
            </div>
            <p className="!m-0 text-[13px] leading-snug text-muted">Tasks x seeds: {r.n}.{r.note && ` ${r.note}`}</p>
          </li>
        );
      })}
      <li aria-hidden className="!m-0 flex justify-between border-t border-line !p-0 !pt-1 text-[12px] tabular-nums text-muted"><span>0</span><span>50</span><span>100%</span></li>
    </ul>
  );
}

function RunTable({ rows }: { rows: Run[] }) {
  return (
    <div role="region" aria-label="Scored runs" tabIndex={0} className="docs-scroll bg-mist">
      <table className="docs-table" style={{ minWidth: 1250 }}>
        <thead><tr>{["Benchmark", "System", "Type", "Split", "Tasks x seeds", "Score % [95% CI]", "Cost per attempt", "Median time (s)", "Flags", "Note"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{r.benchmark}</th><td>{r.arm}</td><td>{WHO[r.who]}</td><td><SplitBadge split={r.split} /></td><td>{r.n}</td>
              <td className="whitespace-nowrap tabular-nums">{r.score}</td><td>{r.cost}</td><td>{r.wall}</td><td>{r.flags}</td><td>{r.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const FAMILIES = (Object.keys(FAMILY_NAMES) as Family[]).filter((f) => f !== "safety");

/** Filters above one chart per benchmark and split, with the same rows as a table. */
export function BenchExplorer() {
  const [family, setFamily] = useState<Family | "all">("coding");
  const [split, setSplit] = useState<"all" | "dev" | "test">("all");
  const [who, setWho] = useState<"all" | Run["who"]>("all");
  const [view, setView] = useState<"chart" | "table">("chart");
  const rows = useMemo(() => RUNS.filter((r) =>
    (family === "all" || r.family === family) && (split === "all" || (r.split === "dev") === (split === "dev")) && (who === "all" || r.who === who)), [family, split, who]);
  const groups = useMemo(() => {
    const m = new Map<string, Run[]>();
    for (const r of rows) { const k = `${r.benchmark}|${splitName(r.split)}`; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()];
  }, [rows]);
  return (
    <div className="bench my-6" data-testid="bench-explorer">
      <div className="space-y-3">
        <Pills label="Family" value={family} onChange={setFamily} options={[...FAMILIES.map((f) => [f, FAMILY_NAMES[f]] as const), ["all", "All"]]} />
        <Pills label="Split" value={split} onChange={setSplit} options={[["all", "All"], ["test", "Held-out"], ["dev", "Dev"]]} />
        <Pills label="System" value={who} onChange={setWho} options={[["all", "All"], ["vixi", "Vixi"], ["stock", "Stock Hermes"], ["baseline", "Other baselines"]]} />
        <Pills label="View" value={view} onChange={setView} options={[["chart", "Charts"], ["table", "Table"]]} />
      </div>
      <p role="status" className="!mb-3 !mt-5 text-[14px] text-muted">{rows.length} of {RUNS.length} runs shown</p>
      {view === "chart" && rows.length > 0 && (
        <ul aria-label="Legend" className="!mb-5 !mt-0 flex !list-none flex-wrap gap-x-5 gap-y-1 !p-0 text-[13px] text-muted">
          {(Object.keys(WHO) as Run["who"][]).map((w) => <li key={w} className="!m-0 flex items-center gap-2 !p-0"><span aria-hidden className="size-3 rounded-[3px]" style={{ background: `var(--c-${w})` }} />{WHO[w]}</li>)}
          {(["test", "dev"] as const).map((x) => <li key={x} className="!m-0 flex items-center gap-2 !p-0"><span aria-hidden className="relative block h-[18px] w-8" style={{ "--c": "var(--muted)" } as CSSProperties}><span className="bench-bar w-full" data-split={x} /></span>{x === "dev" ? "Dev: striped" : "Held-out: solid"}</li>)}
          <li className="!m-0 !p-0">Black or white line: 95% CI</li>
        </ul>
      )}
      {rows.length === 0 ? <p>No published result matches these filters.</p> : view === "table" ? <RunTable rows={rows} /> : (
        <div className="space-y-4">
          {groups.map(([k, list]) => (
            <section key={k} className="rounded-[20px] bg-mist p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h3 className="!m-0 !text-[17px]">{list[0]!.benchmark}</h3>
                <SplitBadge split={list[0]!.split} />
              </div>
              <Bars rows={list} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
