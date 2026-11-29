// Small hast transforms used by the chat markdown (no extra deps; minimal local types).
import { calloutHead, diffLineKind, parseFenceMeta } from "./parse";

export interface HText { type: "text"; value: string }
export interface HElement { type: "element"; tagName: string; properties: Record<string, unknown>; children: HNode[] }
export type HNode = HText | HElement | { type: string; children?: HNode[]; value?: string; properties?: Record<string, unknown> };
interface HRoot { type: "root"; children: HNode[] }

const isEl = (n: HNode | undefined, tag?: string): n is HElement => !!n && n.type === "element" && (!tag || (n as HElement).tagName === tag);
const classes = (n: HElement): string[] => {
  const c = n.properties?.className;
  return Array.isArray(c) ? (c as string[]) : typeof c === "string" ? c.split(/\s+/) : [];
};

export function textOf(n: HNode): string {
  if (n.type === "text") return (n as HText).value;
  return (((n as { children?: HNode[] }).children) ?? []).map(textOf).join("");
}

function walk(node: HRoot | HElement, fn: (el: HElement, parent: HRoot | HElement, index: number) => void) {
  const kids = node.children;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i]!;
    if (isEl(k)) {
      fn(k, node, i);
      // fn may have replaced the node; walk whatever is at i now.
      const now = node.children[i];
      if (isEl(now)) walk(now, fn);
    }
  }
}

/** Before rehype-katex: wraps display math (`pre > code.math-display` / ```math) in `div.md-math[data-tex]`. */
export function rehypeMathWrap() {
  return (tree: HRoot) => {
    walk(tree, (el, parent, i) => {
      if (el.tagName !== "pre" || (isEl(parent as HNode) && classes(parent as HElement).includes("md-math"))) return;
      const code = el.children.find((c) => isEl(c, "code")) as HElement | undefined;
      if (!code) return;
      const cl = classes(code);
      if (!cl.includes("math-display") && !cl.includes("language-math")) return;
      parent.children[i] = { type: "element", tagName: "div", properties: { className: ["md-math"], dataTex: textOf(code).replace(/\n$/, "") }, children: [el] };
    });
  };
}

/**
 * After rehype-katex: punctuation right after an inline formula ("... sin(x)." / "x = 3,") gets a word joiner in front, so
 * it can never wrap onto a line of its own (the formula is one unbreakable box, the "." after it was a legal break).
 */
export function rehypeMathPunct() {
  return (tree: HRoot) => {
    const visit = (el: HRoot | HElement) => {
      const kids = el.children;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i]!;
        const next = kids[i + 1];
        if (isEl(k) && classes(k).includes("katex") && next?.type === "text" && /^[.,;:!?)\]]/.test((next as HText).value)) (next as HText).value = "\u2060" + (next as HText).value;
        if (isEl(k)) visit(k);
      }
    };
    visit(tree);
  };
}

/** Splits highlighted text into lines, cloning the span stack across newlines so tokens stay coloured. */
function splitLines(nodes: HNode[]): HNode[][] {
  const lines: HNode[][] = [[]];
  const visit = (n: HNode, stack: HElement[]) => {
    if (n.type === "text") {
      const parts = (n as HText).value.split("\n");
      parts.forEach((p, idx) => {
        if (idx > 0) lines.push([]);
        if (!p) return;
        let leaf: HNode = { type: "text", value: p };
        for (let s = stack.length - 1; s >= 0; s--) leaf = { ...stack[s]!, children: [leaf] };
        lines[lines.length - 1]!.push(leaf);
      });
      return;
    }
    if (isEl(n)) {
      const shell: HElement = { type: "element", tagName: n.tagName, properties: n.properties, children: [] };
      for (const c of n.children) visit(c, [...stack, shell]);
    }
  };
  for (const n of nodes) visit(n, []);
  return lines;
}

/**
 * After rehype-highlight: `pre > code` children become `span.md-line` rows (numbered + wrappable in CSS). The raw
 * source goes on `pre[data-raw]`, the language on `pre[data-lang]`, the line count on `pre[data-lines]`.
 */
export function rehypeCodeLines() {
  return (tree: HRoot) => {
    walk(tree, (el) => {
      if (el.tagName !== "pre") return;
      const code = el.children.find((c) => isEl(c, "code")) as HElement | undefined;
      if (!code || code.properties?.dataLined) return;
      const raw = textOf(code).replace(/\n$/, "");
      const lang = classes(code).find((c) => c.startsWith("language-"))?.slice(9) ?? "";
      const lines = splitLines(code.children);
      if (lines.length > 1 && lines[lines.length - 1]!.length === 0) lines.pop();
      const meta = parseFenceMeta(((code as { data?: { meta?: string } }).data?.meta) ?? "");
      const hl = new Set(meta.hl);
      const diff = lang === "diff" || lang === "patch";
      code.children = lines.map((l, i) => {
        const cls = ["md-line"];
        if (diff) cls.push(`md-l-${diffLineKind(l.map(textOf).join(""))}`);
        if (hl.has(i + 1)) cls.push("md-l-hl");
        return { type: "element", tagName: "span", properties: { className: cls }, children: l.length ? l : [{ type: "text", value: "" }] };
      });
      code.properties = { ...code.properties, dataLined: true };
      el.properties = { ...el.properties, dataRaw: raw, dataLang: lang, dataLines: lines.length, dataTitle: meta.title || undefined, dataDiff: diff || undefined };
    });
  };
}

/** GitHub alerts: `> [!NOTE]` → `blockquote[data-callout=note]` with the marker removed. */
export function rehypeCallouts() {
  return (tree: HRoot) => {
    walk(tree, (el) => {
      if (el.tagName !== "blockquote") return;
      const p = el.children.find((c) => isEl(c)) as HElement | undefined;
      if (!p || p.tagName !== "p") return;
      const first = p.children[0];
      if (!first || first.type !== "text") return;
      const head = calloutHead((first as HText).value);
      if (!head) return;
      const kind = head.kind;
      (first as HText).value = (first as HText).value.replace(/^\s*\[![a-z]+\][+-]?[ \t]*[^\n]*\n?/i, "");
      if (!(first as HText).value) p.children.shift();
      if (isEl(p.children[0], "br")) p.children.shift();
      let title = head.title;
      if (!p.children.some((c) => c.type !== "text" || (c as HText).value.trim())) {
        el.children = el.children.filter((c) => c !== p);
        // Only a marker line and some text: that text is the body, not a title (`> [!TIP] text`).
        if (title && !el.children.some((c) => isEl(c))) {
          el.children.push({ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: title }] });
          title = "";
        }
      }
      el.properties = { ...el.properties, dataCallout: kind, dataFold: head.fold ?? undefined, dataTitle: title || undefined };
    });
  };
}

const NO_WORDS = new Set(["pre", "code", "svg", "math", "annotation", "style", "script", "kbd"]);
function skipWords(el: HElement): boolean {
  if (NO_WORDS.has(el.tagName)) return true;
  return classes(el).some((c) => c.startsWith("katex") || c === "md-math");
}

/**
 * While (and after) a block streamed in: each word becomes `span.md-w` so newly appended words mount as new nodes
 * and fade in via CSS, while words already on screen keep their DOM nodes (never re-animate).
 */
export function rehypeWords() {
  const wrapIn = (el: HRoot | HElement) => {
    const out: HNode[] = [];
    for (const c of el.children) {
      if (c.type === "text") {
        const v = (c as HText).value;
        if (!v.trim()) { out.push(c); continue; }
        const tokens = v.match(/\s+|\S+\s*/g) ?? [];
        for (const t of tokens) {
          if (!t.trim()) out.push({ type: "text", value: t });
          else out.push({ type: "element", tagName: "span", properties: { className: ["md-w"] }, children: [{ type: "text", value: t }] });
        }
        continue;
      }
      if (isEl(c) && !skipWords(c)) wrapIn(c);
      out.push(c);
    }
    el.children = out;
  };
  return (tree: HRoot) => wrapIn(tree);
}

const CARET_HOSTS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "dt", "dd"]);
/** Appends the streaming caret (`span.md-caret`) to the last text container of the block. */
export function rehypeCaret() {
  return (tree: HRoot) => {
    let host: HElement | null = null;
    walk(tree, (el) => {
      if (CARET_HOSTS.has(el.tagName) || (el.tagName === "span" && classes(el).includes("md-line"))) host = el;
    });
    const caret: HElement = { type: "element", tagName: "span", properties: { className: ["md-caret"], ariaHidden: "true" }, children: [] };
    ((host as HElement | null) ?? tree).children.push(caret);
  };
}
