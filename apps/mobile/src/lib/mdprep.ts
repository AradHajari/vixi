// Pre-pass before `marked` lexes an answer (pure, unit tested): pulls LaTeX and footnotes out of the text so the
// markdown lexer can't mangle them (`_`, `\\`, `*` inside math), leaving placeholders the renderer swaps back in.
// Code (fenced blocks and `inline`) is never touched.
import { findEduLinks, type EduLinkKind } from "@hermes/client/edu";

/** Inline placeholders: math `n`, footnote ref `n`. */
export const INLINE_TOKEN_RE = /(\d+)|(\d+)/g;
export const MATH_LANG = "math";

export interface Prepared {
  md: string;
  /** Inline formulas by placeholder index. */
  math: string[];
  /** Footnotes in order of first reference: number = index + 1. */
  footnotes: Array<{ id: string; text: string }>;
}

const FENCE_RE = /(^|\n)( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\2\3[ \t]*(?=\n|$)|$)/g;

/** Splits text into code (kept) and prose (processed) segments. */
function segments(text: string): Array<{ code: boolean; s: string }> {
  const out: Array<{ code: boolean; s: string }> = [];
  let last = 0;
  for (const m of text.matchAll(FENCE_RE)) {
    const start = m.index! + m[1]!.length;
    if (start > last) out.push({ code: false, s: text.slice(last, start) });
    out.push({ code: true, s: text.slice(start, m.index! + m[0].length) });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ code: false, s: text.slice(last) });
  return out;
}

export function prepareMarkdown(text: string): Prepared {
  const math: string[] = [];
  const defs = new Map<string, string>();
  const order: string[] = [];
  const parts = segments(text).map(({ code, s }) => {
    if (code) return s;
    // Footnote definitions: "[^1]: text" lines.
    s = s.replace(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/gm, (_, id: string, body: string) => { defs.set(id, body.trim()); return ""; });
    // Display math → a ```math block (its own paragraph).
    const block = (tex: string) => `\n\n\`\`\`${MATH_LANG}\n${tex.trim()}\n\`\`\`\n\n`;
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => block(tex));
    s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => block(tex));
    // Inline math, skipping `code spans`.
    return s.split(/(`+[^`]*`+)/).map((piece, i) => {
      if (i % 2 === 1) return piece;
      const put = (tex: string) => `${math.push(tex.trim()) - 1}`;
      // \(x\) or $x$ (one pass, so formulas are numbered in reading order). For $…$: no space just inside the
      // dollars, and the closing $ isn't followed by a digit ("$5 and $10" stays text).
      piece = piece.replace(/\\\((.+?)\\\)|(^|[^\\$\w])\$(?=[^\s$])([^$\n]*?[^\s\\$])\$(?![\d$])/g,
        (_, paren: string | undefined, pre: string | undefined, tex: string | undefined) => (paren !== undefined ? put(paren) : (pre ?? "") + put(tex ?? "")));
      piece = piece.replace(/\[\^([^\]\s]+)\]/g, (_, id: string) => {
        let n = order.indexOf(id);
        if (n < 0) n = order.push(id) - 1;
        return `${n}`;
      });
      return piece;
    }).join("");
  });
  const footnotes = order.map((id) => ({ id, text: defs.get(id) ?? "" }));
  // Definitions without a reference still show.
  for (const [id, t] of defs) if (!order.includes(id)) footnotes.push({ id, text: t });
  return { md: parts.join("").replace(/\n{3,}/g, "\n\n"), math, footnotes };
}

const CALLOUTS = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" } as const;
export type CalloutKind = keyof typeof CALLOUTS;
/** `> [!NOTE]` → { kind, title, rest } from a blockquote's first paragraph text. */
export function calloutOf(firstText: string): { kind: CalloutKind; title: string; rest: string } | null {
  const m = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([^\n]*)\n?/i.exec(firstText);
  if (!m) return null;
  const kind = m[1]!.toUpperCase() as CalloutKind;
  return { kind, title: m[2]!.trim() || CALLOUTS[kind], rest: firstText.slice(m[0].length) };
}

export interface EduCardRef { kind: EduLinkKind; id: string; label: string }

/**
 * Which top-level block owns each study card (fix spec edu-agent-cards A3): a study object's card follows the block
 * (paragraph, list, heading, quote, table) that first mentions it, once per reply. Code blocks and `inline code` never
 * make cards. Keys are top-level token indexes.
 */
export function cardOwners(tokens: ReadonlyArray<{ type: string; raw: string }>): Map<number, EduCardRef[]> {
  const out = new Map<number, EduCardRef[]>();
  const seen = new Set<string>();
  tokens.forEach((t, i) => {
    if (t.type === "code" || t.type === "space") return;
    for (const l of findEduLinks(t.raw.replace(/`[^`\n]*`/g, ""))) {
      const key = `${l.kind}:${l.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = out.get(i) ?? [];
      list.push({ kind: l.kind, id: l.id, label: l.label.trim() || l.kind });
      out.set(i, list);
    }
  });
  return out;
}

/** Width of an ordered list's marker column ("10." … "123."), sized to the list's widest number so the "." never wraps
 *  onto its own line (iOS QA r2). A minimum: the marker may still grow with Dynamic Type. */
export function listMarkerWidth(start: number, count: number): number {
  const digits = String(Math.max(1, Math.abs(start) + Math.max(0, count - 1))).length + (start < 0 ? 1 : 0);
  return 13 + 9 * digits;
}
