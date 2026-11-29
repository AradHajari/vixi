// Pure helpers for chat markdown (no React): math delimiter normalisation, currency-safe `$`, MEDIA lines, top-level
// block splitting for streaming (each finished block is memoized; only the growing tail re-renders), auto-closing an
// open code fence / `$$` while streaming, footnote + link definitions shared across blocks, and the URL allow-list.
import { defaultUrlTransform } from "react-markdown";

/** Scheme used internally for upstream `MEDIA:/abs/path` lines (rewritten into links before parsing). */
export const MEDIA_SCHEME = "hermes-media:";
const FILE_ID = /^f_[a-z2-7]{20}$/;

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const MATH_OPEN = /^[ \t]*\$\$[ \t]*$/;
const MATH_ONE_LINE = /^([ \t]*)\$\$(?!\$)(.*\S.*?)\$\$[ \t]*$/;
const MEDIA_LINE = /^[ \t]*MEDIA:[ \t]*(\/[^\n]*?)[ \t]*$/;
const LIST_ITEM = /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

type Fence = { char: string; len: number } | null;

function fenceCloses(line: string, f: NonNullable<Fence>): boolean {
  const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  return !!m && m[1]![0] === f.char && m[1]!.length >= f.len;
}

/**
 * Walks lines and reports which are inside a fenced code block or a `$$` math block. `kind` per line:
 * "fence" (opening/closing/inner code line), "math" (a `$$` line or inside), "prose".
 */
function classify(lines: string[]): { kinds: Array<"fence" | "math" | "prose">; open: { fence: Fence; math: boolean } } {
  const kinds: Array<"fence" | "math" | "prose"> = [];
  let fence: Fence = null;
  let math = false;
  for (const line of lines) {
    if (fence) {
      kinds.push("fence");
      if (fenceCloses(line, fence)) fence = null;
      continue;
    }
    if (math) {
      kinds.push("math");
      if (MATH_OPEN.test(line)) math = false;
      continue;
    }
    const f = FENCE_OPEN.exec(line);
    // A backtick fence's info string can't contain backticks (CommonMark).
    if (f && !(f[1]![0] === "`" && f[2]!.includes("`"))) {
      kinds.push("fence");
      fence = { char: f[1]![0]!, len: f[1]!.length };
      continue;
    }
    if (MATH_OPEN.test(line)) { kinds.push("math"); math = true; continue; }
    kinds.push("prose");
  }
  return { kinds, open: { fence, math } };
}

// ---------------------------------------------------------------- prose scanner

/** Index of `needle` in `s` from `from`, not crossing a blank line; -1 when absent. */
function findNoBlank(s: string, needle: string, from: number): number {
  const i = s.indexOf(needle, from);
  if (i < 0) return -1;
  const blank = /\n[ \t]*\n/g;
  blank.lastIndex = from;
  const b = blank.exec(s);
  return b && b.index < i ? -1 : i;
}

/** Closing `$` of a Pandoc-style inline pair opened at `i` (same line), or -1. */
function closingDollar(s: string, i: number): number {
  const next = s[i + 1];
  if (next === undefined || /\s/.test(next) || next === "$") return -1;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j]!;
    if (c === "\n") return -1;
    if (c === "\\") { j++; continue; }
    if (c === "`") return -1; // don't pair across inline code
    if (c === "$") {
      if (s[j + 1] === "$") return -1;
      // Another opener before any closer ("$5 and $10"): this `$` was a price, not math.
      if (/\s/.test(s[j - 1]!)) return -1;
      if (/\d/.test(s[j + 1] ?? "")) continue;
      return j;
    }
  }
  return -1;
}

/**
 * One prose chunk (no code fences or `$$` blocks inside): `\(x\)` → `$x$`, `\[x\]` → a `$$` block (or inline `$$x$$`
 * mid-sentence), lone `$` (prices like "$5 and $10") escaped so they don't open math. Inline code is left as is.
 */
function normalizeProse(s: string): string {
  let out = "";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i]!;
    if (c === "`") {
      let k = 1;
      while (s[i + k] === "`") k++;
      const run = "`".repeat(k);
      let j = i + k;
      let close = -1;
      while (j < n) {
        const at = findNoBlank(s, run, j);
        if (at < 0) break;
        let e = at + k;
        if (s[e] === "`") { while (s[e] === "`") e++; j = e; continue; }
        close = at;
        break;
      }
      if (close < 0) { out += run; i += k; continue; }
      out += s.slice(i, close + k);
      i = close + k;
      continue;
    }
    if (c === "\\") {
      const d = s[i + 1];
      if (d === "[" || d === "(") {
        const end = findNoBlank(s, d === "[" ? "\\]" : "\\)", i + 2);
        if (end >= 0) {
          const inner = s.slice(i + 2, end).trim();
          if (inner) {
            if (d === "(") out += `$${inner}$`;
            else {
              const lineStart = out.lastIndexOf("\n") + 1;
              const before = out.slice(lineStart);
              const restEnd = s.indexOf("\n", end + 2);
              const after = s.slice(end + 2, restEnd < 0 ? n : restEnd);
              if (/^[ \t]*$/.test(before) && /^[ \t]*$/.test(after)) {
                const pad = before;
                out += `$$\n${inner.split("\n").map((l) => pad + l.trim()).join("\n")}\n${pad}$$`;
                i = end + 2 + after.length;
                continue;
              }
              out += `$$${inner.replace(/\s*\n\s*/g, " ")}$$`;
            }
            i = end + 2;
            continue;
          }
        }
      }
      out += s.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "$") {
      if (s[i + 1] === "$") {
        const end = findNoBlank(s, "$$", i + 2);
        if (end >= 0) { out += s.slice(i, end + 2); i = end + 2; continue; }
        out += "$$";
        i += 2;
        continue;
      }
      const j = closingDollar(s, i);
      if (j >= 0) { out += s.slice(i, j + 1); i = j + 1; continue; }
      out += "\\$";
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function mediaLink(path: string): string {
  const name = (path.split("/").pop() || path).replace(/[[\]\\]/g, "\\$&");
  return `[${name}](${MEDIA_SCHEME}${encodeURIComponent(path)})`;
}

/**
 * Prepares model output for the parser: math delimiters, currency `$`, `MEDIA:/path` lines → links, one-line
 * `$$x$$` → a display block. Code fences and `$$` blocks pass through untouched. `media: false` (a document
 * being previewed, not a reply) leaves `MEDIA:` lines as plain text.
 */
export function normalizeMarkdown(text: string, { media = true }: { media?: boolean } = {}): string {
  const lines = text.split("\n");
  const { kinds } = classify(lines);
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => { if (prose.length) { out.push(normalizeProse(prose.join("\n"))); prose = []; } };
  lines.forEach((line, i) => {
    if (kinds[i] !== "prose") { flush(); out.push(line); return; }
    const m = media ? MEDIA_LINE.exec(line) : null;
    if (m) { flush(); out.push(mediaLink(m[1]!)); return; }
    const one = MATH_ONE_LINE.exec(line);
    if (one && !one[2]!.includes("$$")) { flush(); out.push(`${one[1]}$$`, `${one[1]}${one[2]!.trim()}`, `${one[1]}$$`); return; }
    prose.push(line);
  });
  flush();
  return out.join("\n");
}

// ---------------------------------------------------------------- chemistry

/** End index (exclusive) of the brace group opened at `open` (`s[open] === "{"`), or -1 when it never closes. */
function braceEnd(s: string, open: number): number {
  let depth = 0;
  for (let j = open; j < s.length; j++) {
    const c = s[j]!;
    if (c === "\\") { j++; continue; }
    if (c === "\n" && s[j + 1] === "\n") return -1;
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return j + 1;
  }
  return -1;
}

/**
 * mhchem outside math: a bare `\ce{…}` / `\pu{…}` in prose becomes inline math `$$\ce{…}$$`, as the PDF renderer
 * (hermes_files/edu/mathrender.py) does. Code spans, fences and existing `$…$` / `$$…$$` math are left alone, and
 * an unclosed `\ce{` (still streaming) is never wrapped.
 */
export function wrapBareChem(text: string): string {
  if (!/\\(?:ce|pu)\{/.test(text)) return text;
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === "`") {
      let k = 1;
      while (text[i + k] === "`") k++;
      const run = "`".repeat(k);
      const end = text.indexOf(run, i + k);
      const stop = end < 0 ? i + k : end + k;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "$") {
      const dbl = text[i + 1] === "$";
      let end = -1;
      if (dbl) end = text.indexOf("$$", i + 2);
      else for (let j = i + 1; j < n && text[j] !== "\n"; j++) {
        if (text[j] === "\\") { j++; continue; }
        if (text[j] === "$") { end = j; break; }
      }
      const stop = end < 0 ? i + (dbl ? 2 : 1) : end + (dbl ? 2 : 1);
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "\\") {
      const m = /^\\(?:ce|pu)\{/.exec(text.slice(i, i + 4));
      const end = m ? braceEnd(text, i + 3) : -1;
      if (end > 0) { out += `$$${text.slice(i, end)}$$`; i = end; continue; }
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// ---------------------------------------------------------------- blocks

/**
 * Splits markdown into top-level blocks at blank lines, never inside a code fence or `$$` block, and keeps loose
 * lists, list continuations and indented content together, so each block parses the same alone as in the whole.
 */
export function splitBlocks(text: string): string[] {
  const lines = text.split("\n");
  const { kinds } = classify(lines);
  const blocks: string[] = [];
  let cur: string[] = [];
  let curIsList = false;
  let pendingBlank = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const blank = /^[ \t]*$/.test(line);
    if (kinds[i] === "prose" && blank) {
      if (cur.length) pendingBlank++;
      continue;
    }
    if (pendingBlank && cur.length) {
      const indented = /^( {2,}|\t)/.test(line);
      const listGoesOn = curIsList && LIST_ITEM.test(line);
      if (indented || listGoesOn) {
        for (let b = 0; b < pendingBlank; b++) cur.push("");
      } else {
        blocks.push(cur.join("\n"));
        cur = [];
      }
      pendingBlank = 0;
    }
    if (!cur.length) curIsList = kinds[i] === "prose" && LIST_ITEM.test(line);
    cur.push(line);
  }
  if (cur.length) blocks.push(cur.join("\n"));
  return blocks;
}

/** While streaming: closes a code fence or `$$` block the text left open, so the partial block renders right. */
export function autoClose(block: string): string {
  const lines = block.split("\n");
  const { open } = classify(lines);
  if (open.fence) return `${block}\n${open.fence.char.repeat(open.fence.len)}`;
  if (open.math) return `${block}\n$$`;
  return closeTable(lines);
}

const FULL_DELIM = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const PART_DELIM = /^\s*\|[\s:|-]*$/;
const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;

/**
 * A table still streaming in: a header with no delimiter row yet, or half a delimiter row ("|---|--"), would show as
 * raw pipes and then jump into a table. Complete the delimiter so the table shows (header first, rows as they come).
 */
function closeTable(lines: string[]): string {
  let start = lines.length;
  while (start > 0 && /^\s*\|/.test(lines[start - 1]!)) start--;
  if (start === lines.length) return lines.join("\n");
  const head = lines[start]!;
  if (!/\|.*\|/.test(head.trim().replace(/^\|/, "|")) && !head.trim().endsWith("|")) return lines.join("\n");
  const n = Math.min(cells(head), 20);
  const delim = `|${Array(n).fill(" --- ").join("|")}|`;
  const second = lines[start + 1];
  if (second === undefined) return `${lines.join("\n")}\n${delim}`;
  if (!FULL_DELIM.test(second) && PART_DELIM.test(second) && start + 2 === lines.length) {
    return [...lines.slice(0, start + 1), delim].join("\n");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- definitions

export interface Definitions {
  /** Footnote + link reference definitions, appended to every block that may use them. */
  defs: string;
  /** Footnote labels in order of first reference (the document's numbering). */
  footnotes: string[];
  /** Just the footnote definitions (for the footnotes section at the end). */
  footnoteDefs: string;
}

const FN_DEF = /^\[\^([^\]\s]+)\]:/;
const LINK_DEF = /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*\S/;

/** Collects footnote and link reference definitions (outside code) so blocks rendered alone can still resolve them. */
export function collectDefinitions(text: string): Definitions {
  const lines = text.split("\n");
  const { kinds } = classify(lines);
  const fn: string[] = [];
  const links: string[] = [];
  const labels: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "prose") continue;
    const line = lines[i]!;
    const m = FN_DEF.exec(line);
    if (m) {
      const body = [line];
      while (i + 1 < lines.length && kinds[i + 1] === "prose" && !/^[ \t]*$/.test(lines[i + 1]!) && !FN_DEF.test(lines[i + 1]!)) body.push(lines[++i]!);
      fn.push(body.join("\n"));
      labels.push(m[1]!);
      continue;
    }
    if (LINK_DEF.test(line)) links.push(line);
  }
  const order: string[] = [];
  if (labels.length) {
    for (let i = 0; i < lines.length; i++) {
      if (kinds[i] !== "prose") continue;
      for (const r of lines[i]!.matchAll(/\[\^([^\]\s]+)\](?!:)/g)) {
        const l = r[1]!;
        if (labels.includes(l) && !order.includes(l)) order.push(l);
      }
    }
  }
  return { defs: [...fn, ...links].join("\n\n"), footnotes: order, footnoteDefs: fn.join("\n\n") };
}

/** The block plus the definitions it references (blank line between). */
export function withDefinitions(block: string, defs: string): string {
  if (!defs || !block.includes("[")) return block;
  return `${block}\n\n${defs}`;
}

/** remark-gfm's footnote id slug for a label (lowercased; spaces etc. are not allowed in labels anyway). */
export function footnoteSlug(label: string): string {
  return label.toLowerCase();
}

// ---------------------------------------------------------------- urls

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);base64,[a-z0-9+/=\s]+$/i;

/**
 * react-markdown urlTransform: the default safe list (http, https, mailto, relative…) plus `hermes-file:<id>`,
 * `hermes-media:<path>`, the media finder's `hermes-download:<job>` / `hermes-title:<card>` and base64 `data:image/…` for image sources only. Everything else (javascript:, data: links,
 * vbscript:…) becomes "".
 */
export function safeUrl(url: string, key?: string, node?: { tagName?: string }): string {
  const u = url.trim();
  if (/^hermes-file:/i.test(u)) {
    const id = u.slice("hermes-file:".length).split(/[?#]/)[0]!;
    // `#page=N` (a page citation in a summary) survives; any other fragment or query is dropped.
    const page = /#(?:page|p)=(\d{1,5})$/i.exec(u)?.[1];
    return FILE_ID.test(id) ? `hermes-file:${id}${page && Number(page) >= 1 ? `#page=${Number(page)}` : ""}` : "";
  }
  if (/^hermes-download:m_[0-9a-f]{10}$/.test(u) || /^hermes-title:w_[0-9a-f]{10}$/.test(u)) return u;
  if (u.startsWith(MEDIA_SCHEME)) {
    try { return decodeURIComponent(u.slice(MEDIA_SCHEME.length)).startsWith("/") ? u : ""; } catch { return ""; }
  }
  // Study objects (education contract §4): rendered as live cards / chips, never navigated to.
  if (/^tavix-[a-z]+:/.test(u)) return u;
  if (/^data:/i.test(u)) return key === "src" && (!node || node.tagName === "img") && DATA_IMAGE.test(u) ? u : "";
  return defaultUrlTransform(u);
}

/** The absolute path in a `hermes-media:` URL, or null. */
export function mediaPathOf(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(MEDIA_SCHEME)) return null;
  try { return decodeURIComponent(url.slice(MEDIA_SCHEME.length)); } catch { return null; }
}

export function isExternalHref(href: string | null | undefined): boolean {
  return !!href && /^https?:\/\//i.test(href);
}

const LANGS: Record<string, string> = {
  py: "Python", python: "Python", ts: "TypeScript", typescript: "TypeScript", tsx: "TSX", js: "JavaScript",
  javascript: "JavaScript", jsx: "JSX", json: "JSON", jsonc: "JSON", bash: "Bash", sh: "Shell", shell: "Shell", zsh: "Shell",
  console: "Console", html: "HTML", xml: "XML", css: "CSS", scss: "SCSS", sql: "SQL", go: "Go", rust: "Rust", rs: "Rust",
  java: "Java", kotlin: "Kotlin", kt: "Kotlin", swift: "Swift", c: "C", cpp: "C++", "c++": "C++", cs: "C#", csharp: "C#",
  rb: "Ruby", ruby: "Ruby", php: "PHP", yaml: "YAML", yml: "YAML", toml: "TOML", ini: "INI", md: "Markdown",
  markdown: "Markdown", diff: "Diff", dockerfile: "Dockerfile", docker: "Dockerfile", graphql: "GraphQL", lua: "Lua",
  r: "R", dart: "Dart", scala: "Scala", makefile: "Makefile", plaintext: "Text", text: "Text", txt: "Text", tex: "LaTeX", latex: "LaTeX",
};
/** "py" → "Python"; unknown names pass through; empty → "". */
export function languageLabel(lang: string | null | undefined): string {
  if (!lang) return "";
  return LANGS[lang.toLowerCase()] ?? lang;
}

/** GitHub alert markers: `[!NOTE]` etc. at the start of a blockquote. `[!DETAILS]` is a neutral collapsible section. */
export const CALLOUTS = ["note", "tip", "important", "warning", "caution", "details"] as const;
export type CalloutKind = (typeof CALLOUTS)[number];
const CALLOUT_RE = /^\s*\[!(note|tip|important|warning|caution|details)\]([+-]?)[ \t]*([^\n]*)/i;
export function calloutKind(firstText: string): CalloutKind | null {
  const m = CALLOUT_RE.exec(firstText);
  return m ? (m[1]!.toLowerCase() as CalloutKind) : null;
}
/** The marker line of a callout: kind, fold (`-` closed, `+` open, `details` is closed by default) and a custom title. */
export function calloutHead(firstText: string): { kind: CalloutKind; fold: "open" | "closed" | null; title: string } | null {
  const m = CALLOUT_RE.exec(firstText);
  if (!m) return null;
  const kind = m[1]!.toLowerCase() as CalloutKind;
  const fold = m[2] === "-" ? "closed" : m[2] === "+" ? "open" : kind === "details" ? "closed" : null;
  return { kind, fold, title: m[3]!.trim().slice(0, 120) };
}

/** Info string after the language: `title="src/a.ts" {2,4-6}` → title and highlighted line numbers. */
export function parseFenceMeta(meta: string | null | undefined): { title: string; hl: number[] } {
  const out = { title: "", hl: [] as number[] };
  if (!meta) return out;
  const t = /\b(?:title|file|path)=(?:"([^"\n]*)"|'([^'\n]*)'|(\S+))/.exec(meta);
  if (t) out.title = (t[1] ?? t[2] ?? t[3] ?? "").slice(0, 200);
  const h = /\{([\d,\s-]+)\}/.exec(meta);
  if (h) {
    for (const part of h[1]!.split(",")) {
      const r = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
      if (!r) continue;
      const a = Number(r[1]), b = r[2] ? Number(r[2]) : a;
      for (let n = a; n <= Math.min(b, a + 500); n++) out.hl.push(n);
    }
  }
  return out;
}

/** Kind of a unified-diff line from its first character. */
export function diffLineKind(line: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) return "meta";
  if (line[0] === "+") return "add";
  if (line[0] === "-") return "del";
  return "ctx";
}

/** A guess at the drawn height from the lines streamed so far, so the swap to the real diagram moves little. */
export function guessDiagramHeight(source: string): number {
  const lines = source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("%%")).length;
  const first = source.trim().split("\n")[0] ?? "";
  const down = /^(flowchart|graph)\s+(TD|TB)/i.test(first);
  const per = /^(flowchart|graph)\s+(LR|RL)/i.test(first) ? 0 : down ? 80 : 55;
  return per ? Math.min(560, Math.max(200, 60 + lines * per)) : 224;
}

