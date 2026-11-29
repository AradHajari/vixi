// Tiny, dependency-free text model for question prompts, expected answers and feedback: paragraphs, "- " lists,
// **bold**, *italic*, `code` and $math$ / $$math$$ with a LaTeX subset (fractions, powers, roots, symbols).
// Pure (unit tested); rich-text.tsx renders it. Swap for KaTeX when the chat renderer ships it.

export type MathNode =
  | { k: "t"; v: string }
  | { k: "sup" | "sub" | "sqrt"; c: MathNode[] }
  | { k: "frac"; n: MathNode[]; d: MathNode[] };
export type Inline =
  | { k: "text" | "code"; v: string }
  | { k: "bold" | "em"; c: Inline[] }
  | { k: "math"; c: MathNode[]; display: boolean };
export type Block = { k: "p"; c: Inline[] } | { k: "ul"; items: Inline[][] } | { k: "math"; c: MathNode[] };

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈",
  to: "→", rightarrow: "→", Rightarrow: "⇒", leftarrow: "←", iff: "⇔", infty: "∞", pi: "π", theta: "θ", alpha: "α", beta: "β",
  gamma: "γ", delta: "δ", Delta: "Δ", lambda: "λ", mu: "μ", sigma: "σ", Sigma: "Σ", omega: "ω", phi: "φ", sum: "Σ", int: "∫",
  partial: "∂", circ: "°", degree: "°", ldots: "…", cdots: "⋯", dots: "…", in: "∈", cup: "∪", cap: "∩", angle: "∠",
  perp: "⊥", parallel: "∥", quad: " ", qquad: "  ", ",": " ", ";": " ", "!": "", "%": "%", "$": "$", "{": "{", "}": "}",
  lt: "<", gt: ">", neg: "¬", sqrt: "√", prime: "′",
};
const TEXT_CMDS = new Set(["text", "mathrm", "textbf", "mathbf", "operatorname", "textit", "mathit"]);
const DROP_CMDS = new Set(["left", "right", "displaystyle", "big", "Big", "bigl", "bigr"]);

/** Parses a LaTeX math subset into nodes. Never throws: unknown commands render as their name. */
export function parseMath(src: string): MathNode[] {
  let i = 0;
  const out = (nodes: MathNode[], v: string) => {
    const last = nodes[nodes.length - 1];
    if (last && last.k === "t") last.v += v; else nodes.push({ k: "t", v });
  };
  function group(): MathNode[] {
    // A {…} group, or a single token.
    while (src[i] === " ") i++;
    if (src[i] === "{") { i++; return seq("}"); }
    if (src[i] === "\\") { const nodes: MathNode[] = []; command(nodes); return nodes; }
    return i < src.length ? [{ k: "t", v: src[i++]! }] : [];
  }
  function command(nodes: MathNode[]) {
    i++; // backslash
    let name = "";
    if (/[a-zA-Z]/.test(src[i] ?? "")) while (/[a-zA-Z]/.test(src[i] ?? "")) name += src[i++];
    else if (i < src.length) name = src[i++]!;
    if (name === "frac" || name === "dfrac" || name === "tfrac") { const n = group(); const d = group(); nodes.push({ k: "frac", n, d }); return; }
    if (name === "sqrt") { nodes.push({ k: "sqrt", c: group() }); return; }
    if (TEXT_CMDS.has(name)) { for (const x of group()) if (x.k === "t") out(nodes, x.v); else nodes.push(x); return; }
    if (name === "xrightarrow") { group(); out(nodes, "→"); return; }
    if (DROP_CMDS.has(name)) return;
    out(nodes, SYMBOLS[name] ?? name);
  }
  function seq(close?: string): MathNode[] {
    const nodes: MathNode[] = [];
    while (i < src.length) {
      const ch = src[i]!;
      if (close && ch === close) { i++; return nodes; }
      if (ch === "\\") command(nodes);
      else if (ch === "^" || ch === "_") { i++; nodes.push({ k: ch === "^" ? "sup" : "sub", c: group() }); }
      else if (ch === "{") { i++; nodes.push(...seq("}")); }
      else { out(nodes, ch === "-" ? "−" : ch); i++; }
    }
    return nodes;
  }
  return seq();
}

/** Inline markdown subset with math. `\$` is a literal dollar sign. */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const text = (v: string) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.k === "text") last.v += v; else out.push({ k: "text", v });
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\" && src[i + 1] === "$") { text("$"); i += 2; continue; }
    if (ch === "$") {
      const display = src[i + 1] === "$";
      const open = display ? 2 : 1;
      const end = findClose(src, i + open, display ? "$$" : "$");
      if (end > i + open) { out.push({ k: "math", c: parseMath(src.slice(i + open, end)), display }); i = end + open; continue; }
    }
    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i) { out.push({ k: "code", v: src.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (ch === "*" && src[i + 1] === "*") {
      const end = src.indexOf("**", i + 2);
      if (end > i + 2) { out.push({ k: "bold", c: parseInline(src.slice(i + 2, end)) }); i = end + 2; continue; }
    }
    if ((ch === "*" || ch === "_") && src[i + 1] !== ch && src[i + 1] !== " ") {
      const end = src.indexOf(ch, i + 1);
      if (end > i + 1 && src[end - 1] !== " ") { out.push({ k: "em", c: parseInline(src.slice(i + 1, end)) }); i = end + 1; continue; }
    }
    text(ch);
    i++;
  }
  return out;
}

function findClose(src: string, from: number, delim: string): number {
  for (let j = from; j < src.length; j++) {
    if (src[j] === "\\") { j++; continue; }
    if (src.startsWith(delim, j)) return j;
  }
  return -1;
}

/** Blocks: blank-line paragraphs, "- "/"* " lists and standalone $$…$$ lines. */
export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of src.replace(/\r\n/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;
    const t = chunk.trim();
    if (t.startsWith("$$") && t.endsWith("$$") && t.length > 4 && !t.slice(2, -2).includes("$$")) { blocks.push({ k: "math", c: parseMath(t.slice(2, -2)) }); continue; }
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) { blocks.push({ k: "ul", items: lines.map((l) => parseInline(l.replace(/^\s*[-*]\s+/, ""))) }); continue; }
    blocks.push({ k: "p", c: parseInline(lines.join("\n")) });
  }
  return blocks;
}

/** Plain-text rendering (aria labels, CSV, tooltips). */
export function mathToText(nodes: MathNode[]): string {
  return nodes.map((n) => n.k === "t" ? n.v : n.k === "frac" ? `(${mathToText(n.n)})/(${mathToText(n.d)})` : n.k === "sqrt" ? `√(${mathToText(n.c)})` : n.k === "sup" ? `^${mathToText(n.c)}` : n.k === "sub" ? `_${mathToText(n.c)}` : "").join("");
}
export function plainText(src: string): string {
  const inl = (xs: Inline[]): string => xs.map((x) => x.k === "text" || x.k === "code" ? x.v : x.k === "math" ? mathToText(x.c) : x.k === "bold" || x.k === "em" ? inl(x.c) : "").join("");
  return parseBlocks(src).map((b) => b.k === "p" ? inl(b.c) : b.k === "ul" ? b.items.map((it) => `• ${inl(it)}`).join("\n") : mathToText(b.c)).join("\n\n");
}
