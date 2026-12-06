"use client";
// Plain text, code and CSV without a wall of DOM: the first 400 lines render at once (instant), and more lines join in
// 1,200-line steps as the reader nears the end (a sentinel at the bottom), so a 1 MB file never costs 1 MB of layout in one
// frame. The text is capped upstream (MAX_TEXT_BYTES, with the "first 1 MB" note). CSV/TSV get aligned columns in a
// monospaced grid with a sticky header row. Text only ever goes in as text nodes (never HTML).
import { memo, useEffect, useMemo, useRef, useState } from "react";

const FIRST = 400;
const STEP = 1200;

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** One CSV record per line (quotes respected within the line; multi-line quoted cells are shown as separate rows). */
export function parseCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export const PagedText = memo(function PagedText({ text, csv }: { text: string; csv?: "," | "\t" | ";" }) {
  const lines = useMemo(() => splitLines(text), [text]);
  const [count, setCount] = useState(FIRST);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || count >= lines.length) return;
    if (typeof IntersectionObserver === "undefined") { setCount(lines.length); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setCount((c) => Math.min(lines.length, c + STEP)); }, { rootMargin: "1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [count, lines.length]);

  const shown = lines.slice(0, count);
  if (csv) {
    const rows = shown.map((l) => parseCsvLine(l, csv));
    const widths: number[] = [];
    for (const r of rows.slice(0, 200)) r.forEach((c, i) => { widths[i] = Math.min(40, Math.max(widths[i] ?? 3, c.length)); });
    return (
      <div className="files-preview-grid" role="table">
        {rows.map((r, i) => (
          <div key={i} role="row" data-head={i === 0 || undefined} className="files-preview-row" style={{ gridTemplateColumns: widths.map((w) => `${w + 2}ch`).join(" ") }}>
            {widths.map((_, c) => <span key={c} role="cell">{r[c] ?? ""}</span>)}
          </div>
        ))}
        {count < lines.length && <div ref={end} className="files-preview-end" />}
      </div>
    );
  }
  return (
    <>
      <pre>{shown.join("\n")}</pre>
      {count < lines.length && <div ref={end} className="files-preview-end" />}
    </>
  );
});
