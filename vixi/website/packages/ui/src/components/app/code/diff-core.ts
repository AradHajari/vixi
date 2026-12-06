// Unified-diff parsing and row building for the diff viewer. Pure functions (no DOM) so they run in the worker, the tests
// and the main-thread fallback alike.

export type LineKind = "ctx" | "add" | "del";
export interface DiffLine { kind: LineKind; text: string; oldNo: number | null; newNo: number | null; html?: string }
export interface DiffHunk { index: number; header: string; oldStart: number; oldCount: number; newStart: number; newCount: number; lines: DiffLine[] }
export interface DiffFile { path: string; oldPath: string | null; status: "modified" | "added" | "deleted" | "renamed"; binary: boolean; hunks: DiffHunk[]; additions: number; deletions: number; head: string[] }

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let f: DiffFile | null = null;
  let h: DiffHunk | null = null;
  let o = 0, n = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
      f = { path: m ? m[2] : raw.slice(11), oldPath: m && m[1] !== m[2] ? m[1] : null, status: "modified", binary: false, hunks: [], additions: 0, deletions: 0, head: [raw] };
      files.push(f); h = null; continue;
    }
    if (!f) continue;
    if (!h) {
      if (raw.startsWith("new file mode")) f.status = "added";
      else if (raw.startsWith("deleted file mode")) f.status = "deleted";
      else if (raw.startsWith("rename from ")) { f.status = "renamed"; f.oldPath = raw.slice(12); }
      else if (raw.startsWith("Binary files") || raw.startsWith("GIT binary patch")) f.binary = true;
      if (!raw.startsWith("@@")) { if (raw !== "") f.head.push(raw); continue; }
    }
    const m = HUNK.exec(raw);
    if (m) {
      h = { index: f.hunks.length, header: raw, oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4], lines: [] };
      f.hunks.push(h); o = h.oldStart; n = h.newStart; continue;
    }
    if (!h) continue;
    const c = raw[0];
    if (c === "+") { h.lines.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: n++ }); f.additions++; }
    else if (c === "-") { h.lines.push({ kind: "del", text: raw.slice(1), oldNo: o++, newNo: null }); f.deletions++; }
    else if (c === " ") h.lines.push({ kind: "ctx", text: raw.slice(1), oldNo: o++, newNo: n++ });
    // "\ No newline at end of file" and trailing blank: skipped
  }
  return files;
}

/** The patch text of one hunk (file header + that hunk), for `git apply --cached` (stage) or `--reverse` (unstage or discard). */
export function hunkPatch(file: DiffFile, hunkIndex: number): string {
  const h = file.hunks[hunkIndex];
  if (!h) return "";
  const body = h.lines.map((l) => (l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ") + l.text);
  return `${file.head.join("\n")}\n${h.header}\n${body.join("\n")}\n`;
}

/** A row of the rendered diff. `fold` is a run of unchanged lines hidden until opened. */
export type Row =
  | { t: "file"; file: number }
  | { t: "hunk"; file: number; hunk: number; header: string }
  | { t: "line"; file: number; hunk: number; line: DiffLine; lineIdx: number }
  | { t: "pair"; file: number; hunk: number; left: DiffLine | null; right: DiffLine | null; leftIdx: number; rightIdx: number }
  | { t: "fold"; file: number; hunk: number; from: number; count: number };

export const CONTEXT = 3;

/** Index ranges [from, to) of unchanged lines long enough to fold (more than 2 x CONTEXT + 2 in a row). */
export function foldRanges(lines: DiffLine[], context = CONTEXT): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== "ctx") { i++; continue; }
    let j = i;
    while (j < lines.length && lines[j].kind === "ctx") j++;
    const lead = i === 0 ? 0 : context, trail = j === lines.length ? 0 : context;
    if (j - i > lead + trail + 1) out.push([i + lead, j - trail]);
    i = j;
  }
  return out;
}

/** Pairs deletions with the additions that follow them (split view): `-a -b +c` becomes (a,c) (b,empty). */
export function pairLines(lines: DiffLine[]): Array<{ l: number | null; r: number | null }> {
  const out: Array<{ l: number | null; r: number | null }> = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === "ctx") { out.push({ l: i, r: i }); i++; continue; }
    const dels: number[] = [], adds: number[] = [];
    while (i < lines.length && lines[i].kind === "del") dels.push(i++);
    while (i < lines.length && lines[i].kind === "add") adds.push(i++);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ l: dels[k] ?? null, r: adds[k] ?? null });
  }
  return out;
}

export interface BuildOpts { mode: "unified" | "split"; opened: ReadonlySet<string>; collapsedFiles: ReadonlySet<number> }
export const foldKey = (file: number, hunk: number, from: number) => `${file}:${hunk}:${from}`;

export function buildRows(files: DiffFile[], { mode, opened, collapsedFiles }: BuildOpts): Row[] {
  const rows: Row[] = [];
  files.forEach((f, fi) => {
    rows.push({ t: "file", file: fi });
    if (collapsedFiles.has(fi) || f.binary) return;
    f.hunks.forEach((h, hi) => {
      rows.push({ t: "hunk", file: fi, hunk: hi, header: h.header });
      const folds = foldRanges(h.lines).filter(([a]) => !opened.has(foldKey(fi, hi, a)));
      const foldAt = new Map(folds.map(([a, b]) => [a, b]));
      const emit = (from: number, to: number) => {
        if (mode === "unified") { for (let k = from; k < to; k++) rows.push({ t: "line", file: fi, hunk: hi, line: h.lines[k], lineIdx: k }); return; }
        for (const p of pairLines(h.lines.slice(from, to))) {
          rows.push({ t: "pair", file: fi, hunk: hi, left: p.l === null ? null : h.lines[from + p.l], right: p.r === null ? null : h.lines[from + p.r], leftIdx: p.l === null ? -1 : from + p.l, rightIdx: p.r === null ? -1 : from + p.r });
        }
      };
      let k = 0;
      while (k < h.lines.length) {
        const to = foldAt.get(k);
        if (to !== undefined) { rows.push({ t: "fold", file: fi, hunk: hi, from: k, count: to - k }); k = to; continue; }
        // emit up to the next fold start (or the end), so split pairing never crosses a fold
        let end = k + 1;
        while (end < h.lines.length && !foldAt.has(end)) end++;
        emit(k, end); k = end;
      }
    });
  });
  return rows;
}

export const ROW_H = 22;
export function rowHeight(r: Row): number { return r.t === "file" ? 40 : r.t === "hunk" ? 28 : r.t === "fold" ? 26 : ROW_H; }

/** Language for highlight.js from a file path. */
export function langOf(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", py: "python", rs: "rust", go: "go", rb: "ruby", java: "java", kt: "kotlin", swift: "swift", c: "c", h: "c", cc: "cpp", cpp: "cpp", cs: "csharp", css: "css", scss: "scss", html: "xml", xml: "xml", json: "json", yml: "yaml", yaml: "yaml", toml: "ini", md: "markdown", sh: "bash", zsh: "bash", sql: "sql", php: "php" };
  return map[ext] ?? null;
}

/** Splits highlight.js HTML into one balanced HTML string per line (spans open across lines are closed and reopened). */
export function splitHighlighted(html: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  let cur = "";
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]) { stack.push(m[1]); cur += m[1]; }
    else if (m[2]) { stack.pop(); cur += m[2]; }
    else if (m[3]) { out.push(cur + "</span>".repeat(stack.length)); cur = stack.join(""); }
    else cur += m[4];
  }
  out.push(cur + "</span>".repeat(stack.length));
  return out;
}

export function escapeHtml(s: string): string { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

/** Which lines of a file the viewer shows in a one-line label: "+12 -3". */
export function statLabel(f: Pick<DiffFile, "additions" | "deletions">): string { return `+${f.additions} -${f.deletions}`; }
