// Reading a research paper out of PDF text (pure: the viewer feeds it PDF.js text items, tests feed it fixtures).
// Nothing here is exact science: a paper's front page has a big title, author lines, then "Abstract"; the body has
// numbered headings, "Figure N:" captions and a "References" list. Each part falls back to "not found" (never a guess
// dressed as a fact), and the card only shows the parts it found.

/** One text run of a page (PDF.js `TextItem`, reduced): `y` grows downwards from the top of the page. */
export interface TextRun { str: string; size: number; x: number; y: number; w?: number }
export interface Line { text: string; size: number; y: number; page: number }

export interface PaperOutlineItem { title: string; page: number; depth: number }
export interface PaperFigure { label: string; caption: string; page: number }
export interface PaperReference { n: number | null; text: string; page: number }
export interface Paper {
  title: string;
  authors: string[];
  abstract: string;
  sections: PaperOutlineItem[];
  figures: PaperFigure[];
  references: PaperReference[];
  pages: number;
}

/** Group the runs of one page into reading-order lines (runs on the same baseline, left to right). */
export function linesOf(runs: readonly TextRun[], page: number): Line[] {
  const rows: { y: number; size: number; runs: TextRun[] }[] = [];
  for (const r of runs) {
    if (!r.str.trim() && !r.str) continue;
    const row = rows.find((g) => Math.abs(g.y - r.y) <= Math.max(2, r.size * 0.35));
    if (row) { row.runs.push(r); row.size = Math.max(row.size, r.size); }
    else rows.push({ y: r.y, size: r.size, runs: [r] });
  }
  rows.sort((a, b) => a.y - b.y);
  return rows
    .map((g) => ({ text: joinRuns(g.runs.sort((a, b) => a.x - b.x)), size: round(g.size), y: g.y, page }))
    .filter((l) => l.text);
}
/** Join runs of one line: a small gap is a space, a wide gap (columns of author names) is an em space, no width = as is. */
function joinRuns(runs: readonly TextRun[]): string {
  let s = "";
  runs.forEach((r, i) => {
    const prev = runs[i - 1];
    if (prev && prev.w != null && !/\s$/.test(prev.str) && !/^\s/.test(r.str)) {
      const gap = r.x - (prev.x + prev.w);
      if (gap > r.size * 1.2) s += "\u2003"; else if (gap > r.size * 0.15) s += " ";
    }
    s += r.str;
  });
  return s.replace(/[ \t]+/g, " ").replace(/ ?\u2003 ?/g, "\u2003").trim();
}
const round = (n: number) => Math.round(n * 10) / 10;

const EMAIL = /@|\b(?:university|institute|laborator|department|school of|google|deepmind|openai|microsoft|meta ai|research)\b/i;
const NOISE = /^(arxiv:|preprint|under review|published as|proceedings|accepted|copyright|©|\d+$)/i;

/** The most common body font size of the paper (the mode of line sizes, weighted by text length). */
export function bodySize(lines: readonly Line[]): number {
  const w = new Map<number, number>();
  for (const l of lines) w.set(l.size, (w.get(l.size) ?? 0) + l.text.length);
  let best = 10, n = 0;
  for (const [s, c] of w) if (c > n) { best = s; n = c; }
  return best;
}

/** Title: the largest-type lines at the top of page 1 (consecutive lines of the same size are one title). */
export function findTitle(first: readonly Line[]): { title: string; end: number } {
  const top = first.slice(0, 18);
  const cand = top.filter((l) => !NOISE.test(l.text) && l.text.length > 2);
  if (!cand.length) return { title: "", end: -1 };
  const max = Math.max(...cand.map((l) => l.size));
  const start = top.indexOf(cand.find((l) => l.size >= max - 0.2)!);
  let end = start;
  const parts = [top[start]!.text];
  for (let i = start + 1; i < top.length; i++) {
    const l = top[i]!;
    if (Math.abs(l.size - top[start]!.size) <= 0.6 && l.y - top[i - 1]!.y < top[start]!.size * 2.2) { parts.push(l.text); end = i; } else break;
  }
  return { title: parts.join(" ").replace(/\s+-\s+/g, "-").replace(/\s+/g, " ").trim(), end };
}

/** Authors: the lines between the title and the abstract, split on commas / "and" / dots, minus affiliations and emails. */
export function findAuthors(first: readonly Line[], from: number): string[] {
  const out: string[] = [];
  for (let i = from + 1; i < Math.min(first.length, from + 14); i++) {
    const t = first[i]!.text;
    if (/^abstract\b/i.test(t) || /^\d?\s*introduction/i.test(t)) break;
    if (EMAIL.test(t) || NOISE.test(t) || /\d{3,}/.test(t)) continue;
    for (const part of t.split(/\s*(?:,|;|·|•|\u2003|\band\b|&)\s*/)) {
      const name = part.replace(/[\d*†‡§¶∗]+/g, "").replace(/\s+/g, " ").trim();
      if (/^\p{Lu}[\p{L}.'’-]+(?:\s+\p{L}[\p{L}.'’-]*){0,4}$/u.test(name) && name.split(" ").length >= 2 && !out.includes(name)) out.push(name);
    }
    if (out.length >= 30) break;
  }
  return out;
}

/** Abstract: from the "Abstract" line to the first heading ("1 Introduction", "Keywords"…), or the first long paragraph. */
export function findAbstract(first: readonly Line[]): string {
  const at = first.findIndex((l) => /^abstract\b/i.test(l.text));
  if (at < 0) return "";
  const parts: string[] = [first[at]!.text.replace(/^abstract\b[\s.:—–-]*/i, "")];
  for (let i = at + 1; i < first.length; i++) {
    const t = first[i]!.text;
    if (/^(?:\d+\.?|[IVX]+\.)?\s*introduction\b/i.test(t) || /^(?:keywords|index terms|ccs concepts)\b/i.test(t)) break;
    // Footnotes and the arXiv stamp are set smaller than the abstract (or start with a footnote mark): the abstract ended.
    if (/^arxiv:/i.test(t)) continue; // the margin stamp, set sideways: not part of the text
    if (first[i]!.size < first[at + 1]!.size - 1 || /^[∗*†‡§]/.test(t)) break;
    parts.push(t);
    if (parts.join(" ").length > 3000) break;
  }
  return joinHyphenated(parts).replace(/\u2003/g, " ").trim();
}

/** "exam-" + "ple" -> "example"; lines joined with a space otherwise. */
export function joinHyphenated(lines: readonly string[]): string {
  let s = "";
  for (const l of lines) {
    if (!s) s = l;
    // "neu-" + "ral" is one word; "English-" + "to-German" keeps its hyphen (a small joining word starts the next line).
    else if (/[a-z]-$/.test(s) && /^[a-z]/.test(l) && !/^(?:to|and|or|of|the|in|on|for|by|with|as|a)\b/.test(l)) s = s.slice(0, -1) + l;
    else if (/[a-z]-$/.test(s) && /^[a-z]/.test(l)) s += l;
    else s += " " + l;
  }
  return s.replace(/\s+/g, " ");
}

const HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?\s+(\p{Lu}[^.!?]{1,80})$/u;
const UNNUMBERED = /^(abstract|introduction|related work|background|method(?:s|ology)?|experiments?|results?|discussion|conclusions?|limitations|acknowledg(?:e)?ments?|references|appendix)\b/i;

/** Section headings from the body: numbered lines set in a larger or bolder-than-body size, or well-known names. */
export function findSections(pages: readonly (readonly Line[])[], body: number): PaperOutlineItem[] {
  const out: PaperOutlineItem[] = [];
  pages.forEach((lines) => {
    for (const l of lines) {
      const m = HEADING.exec(l.text);
      const named = !m && l.text.length < 40 && UNNUMBERED.test(l.text) && l.size >= body;
      if ((m && l.size >= body - 0.1 && l.text.length < 90) || named) {
        const depth = m ? m[1]!.split(".").length - 1 : 0;
        if (m && /^\d+$/.test(m[1]!) && Number(m[1]) > 30) continue;
        if (!out.some((o) => o.title === l.text)) out.push({ title: l.text, page: l.page, depth });
      }
    }
  });
  return out;
}

/** "Figure 3: …" / "Fig. 3. …" / "Table 2: …" captions, with the page they are on. */
export function findFigures(pages: readonly (readonly Line[])[]): PaperFigure[] {
  const out: PaperFigure[] = [];
  for (const lines of pages) {
    lines.forEach((l, i) => {
      const m = /^(fig(?:ure)?\.?|table)\s*(\d{1,3})\s*[:.|–—-]\s*(.*)$/i.exec(l.text);
      if (!m) return;
      const label = `${/^t/i.test(m[1]!) ? "Table" : "Figure"} ${m[2]}`;
      if (out.some((f) => f.label === label)) return;
      const rest = [m[3]!];
      for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
        const nx = lines[j]!;
        if (Math.abs(nx.size - l.size) > 0.6 || nx.y - lines[j - 1]!.y > l.size * 1.9 || /^(fig(?:ure)?\.?|table)\s*\d/i.test(nx.text)) break;
        rest.push(nx.text);
      }
      out.push({ label, caption: joinHyphenated(rest).slice(0, 260), page: l.page });
    });
  }
  return out;
}

/** The reference list: lines after a "References" heading, split into entries by `[n]`, `n.` or by a leading hanging author. */
export function findReferences(pages: readonly (readonly Line[])[]): PaperReference[] {
  let start = -1, page = -1;
  for (let p = pages.length - 1; p >= 0 && start < 0; p--) {
    const i = pages[p]!.findIndex((l) => /^(?:\d+\.?\s*)?(references|bibliography)$/i.test(l.text));
    if (i >= 0) { start = i; page = p; }
  }
  if (start < 0) return [];
  const raw: { text: string; page: number }[] = [];
  for (let p = page; p < pages.length; p++) {
    const lines = pages[p]!;
    for (let i = p === page ? start + 1 : 0; i < lines.length; i++) {
      const t = lines[i]!.text;
      if (/^(appendix|supplementary)\b/i.test(t) || /^[A-Z]\s+[A-Z][a-z]/.test(t) && lines[i]!.size > 11 && raw.length > 5) { p = pages.length; break; }
      raw.push({ text: t, page: lines[i]!.page });
    }
  }
  const out: PaperReference[] = [];
  const numbered = raw.filter((r) => /^\[\d+\]/.test(r.text)).length > 3;
  let cur: { n: number | null; parts: string[]; page: number } | null = null;
  const flush = () => { if (cur) { const text = trimReference(joinHyphenated(cur.parts)); if (text.length > 20) out.push({ n: cur.n, text: text.slice(0, 400), page: cur.page }); } };
  for (const r of raw) {
    const m = numbered ? /^\[(\d+)\]\s*(.*)$/.exec(r.text) : null;
    const startsNew = numbered ? !!m : !cur || /^\p{Lu}[\p{L}'’-]+,\s+\p{Lu}\./u.test(r.text) && /[.)]\s*$/.test(cur.parts[cur.parts.length - 1] ?? "");
    if (startsNew) { flush(); cur = { n: m ? Number(m[1]) : out.length + 1, parts: [m ? m[2]! : r.text], page: r.page }; }
    else cur?.parts.push(r.text);
    if (out.length >= 400) break;
  }
  flush();
  return out;
}

/** A reference ends with its year ("…, 2013."): when the last entry ran on into an appendix, cut after the last year. */
export function trimReference(text: string): string {
  if (text.length < 220) return text;
  let end = -1;
  for (const m of text.matchAll(/(?:19|20)\d\d[a-z]?\.(?=\s|$)/g)) end = m.index! + m[0].length;
  return end > 60 ? text.slice(0, end) : text;
}

/** A PDF.js outline (nested {title, items, dest}) flattened with the page each entry points to (`pageOf` resolves a dest). */
export async function flattenOutline<T extends { title: string; items?: T[]; dest?: unknown }>(
  outline: readonly T[] | null, pageOf: (dest: unknown) => Promise<number | null>, max = 200,
): Promise<PaperOutlineItem[]> {
  const out: PaperOutlineItem[] = [];
  const walk = async (items: readonly T[], depth: number) => {
    for (const it of items) {
      if (out.length >= max) return;
      const page = await pageOf(it.dest).catch(() => null);
      if (page && it.title.trim()) out.push({ title: it.title.trim(), page, depth });
      if (it.items?.length) await walk(it.items, depth + 1);
    }
  };
  if (outline) await walk(outline, 0);
  return out;
}

export function analyzePaper(pages: readonly (readonly Line[])[], outline: readonly PaperOutlineItem[] = []): Paper {
  const first = pages[0] ?? [];
  const all = pages.flat();
  const { title, end } = findTitle(first);
  const body = bodySize(all);
  return {
    title,
    authors: end >= 0 ? findAuthors(first, end) : [],
    abstract: findAbstract(first),
    sections: outline.length ? [...outline] : findSections(pages, body),
    figures: findFigures(pages),
    references: findReferences(pages),
    pages: pages.length,
  };
}

/** Does this look like a paper (worth a structured card)? An abstract plus either references or numbered sections. */
export function looksLikePaper(p: Paper): boolean {
  return !!p.title && p.abstract.length > 120 && (p.references.length >= 3 || p.sections.length >= 3);
}

// ---------------------------------------------------------------- page citations

/** The page of a `hermes-file:<id>#page=N` (or `#p=N`) link, or null. */
export function pageOfLink(url: string | null | undefined): number | null {
  if (!url) return null;
  const m = /#(?:page|p)=(\d{1,5})(?:[&,].*)?$/i.exec(url);
  const n = m ? Number(m[1]) : 0;
  return n >= 1 ? n : null;
}

// ---------------------------------------------------------------- search

export interface SearchHit { page: number; index: number; before: string; match: string; after: string }

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Every occurrence of `query` in the page texts (case and accent blind), with a little context. */
export function searchPages(pages: readonly string[], query: string, max = 500): SearchHit[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const out: SearchHit[] = [];
  for (let p = 0; p < pages.length && out.length < max; p++) {
    const text = pages[p]!;
    const hay = fold(text);
    if (hay.length !== text.length) continue; // folding changed the length (rare ligatures): skip rather than mis-slice
    for (let at = hay.indexOf(q); at >= 0 && out.length < max; at = hay.indexOf(q, at + q.length)) {
      out.push({ page: p + 1, index: at, before: text.slice(Math.max(0, at - 32), at), match: text.slice(at, at + q.length), after: text.slice(at + q.length, at + q.length + 48) });
    }
  }
  return out;
}

/** `text` cut into plain and matching pieces for `query` (case and accent blind), for marking hits in a text layer. */
export function highlightSegments(text: string, query: string): { text: string; hit: boolean }[] {
  const q = fold(query.trim());
  const hay = fold(text);
  if (q.length < 2 || hay.length !== text.length) return [{ text, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, at)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false });
    out.push({ text: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out.length ? out : [{ text, hit: false }];
}
