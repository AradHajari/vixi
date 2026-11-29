// LaTeX → readable Unicode math, pure JS (no native modules, no WebView). It covers what chat answers use: Greek,
// operators, relations, arrows, \frac, \sqrt, sub/superscripts, \mathbb, \text, \left/\right, spacing. Anything it
// doesn't know is kept as its name, so the formula still reads. Rendered in a math chip/block by Markdown.tsx.

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ",
  iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ", rho: "ρ", varrho: "ϱ", sigma: "σ",
  varsigma: "ς", tau: "τ", upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  int: "∫", iint: "∬", iiint: "∭", oint: "∮", sum: "∑", prod: "∏", coprod: "∐", infty: "∞", partial: "∂", nabla: "∇",
  cdot: "·", cdots: "⋯", ldots: "…", dots: "…", vdots: "⋮", ddots: "⋱", times: "×", div: "÷", pm: "±", mp: "∓", ast: "∗", star: "⋆", circ: "∘", bullet: "•",
  approx: "≈", sim: "∼", simeq: "≃", cong: "≅", equiv: "≡", neq: "≠", ne: "≠", leq: "≤", le: "≤", geq: "≥", ge: "≥", ll: "≪", gg: "≫",
  propto: "∝", in: "∈", notin: "∉", ni: "∋", subset: "⊂", supset: "⊃", subseteq: "⊆", supseteq: "⊇", cup: "∪", cap: "∩",
  emptyset: "∅", varnothing: "∅", forall: "∀", exists: "∃", nexists: "∄", neg: "¬", lnot: "¬", land: "∧", wedge: "∧", lor: "∨", vee: "∨",
  to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", implies: "⟹", iff: "⟺",
  mapsto: "↦", uparrow: "↑", downarrow: "↓", longrightarrow: "⟶", longleftarrow: "⟵",
  lVert: "‖", rVert: "‖", Vert: "‖", lvert: "|", rvert: "|", vert: "|", mid: "∣", langle: "⟨", rangle: "⟩", lceil: "⌈", rceil: "⌉", lfloor: "⌊", rfloor: "⌋",
  lbrace: "{", rbrace: "}", backslash: "\\", angle: "∠", perp: "⊥", parallel: "∥", degree: "°", prime: "′", hbar: "ℏ", ell: "ℓ", Re: "ℜ", Im: "ℑ", aleph: "ℵ",
  sin: "sin", cos: "cos", tan: "tan", cot: "cot", sec: "sec", csc: "csc", arcsin: "arcsin", arccos: "arccos", arctan: "arctan",
  sinh: "sinh", cosh: "cosh", tanh: "tanh", log: "log", ln: "ln", exp: "exp", lim: "lim", max: "max", min: "min", sup: "sup", inf: "inf",
  det: "det", gcd: "gcd", deg: "deg", dim: "dim", ker: "ker", arg: "arg", Pr: "Pr",
  quad: "  ", qquad: "    ", ",": " ", ":": " ", ";": " ", " ": " ", "!": "", "{": "{", "}": "}", "%": "%", "$": "$", "&": "&", "#": "#", "_": "_", "|": "‖",
};
const DOUBLE: Record<string, string> = { R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ", P: "ℙ", E: "𝔼", H: "ℍ", F: "𝔽", "1": "𝟙" };
const CAL: Record<string, string> = { A: "𝒜", B: "ℬ", C: "𝒞", D: "𝒟", E: "ℰ", F: "ℱ", G: "𝒢", H: "ℋ", L: "ℒ", M: "ℳ", N: "𝒩", O: "𝒪", P: "𝒫", R: "ℛ", S: "𝒮", T: "𝒯" };
const SUP: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  n: "ⁿ", i: "ⁱ", a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ",
  u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ", T: "ᵀ", "′": "′", "*": "*", "/": "ᐟ", " ": " ",
};
const SUB: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ", " ": " ",
};

/** Reads one argument at `i`: a {group}, a \command, or one character. Returns [content, next index]. */
function arg(s: string, i: number): [string, number] {
  while (s[i] === " ") i++;
  if (s[i] === "{") {
    let depth = 1, j = i + 1;
    for (; j < s.length && depth; j++) { if (s[j] === "\\") { j++; continue; } if (s[j] === "{") depth++; else if (s[j] === "}") depth--; }
    return [s.slice(i + 1, j - 1), j];
  }
  if (s[i] === "\\") {
    const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i));
    if (m) return [m[0], i + m[0].length];
  }
  return [s[i] ?? "", i + 1];
}

// Scripts that have no Unicode form are wrapped in markers: SUP/SUB … END. latexToUnicode prints them as ^(…)/_(…);
// latexRuns hands them to the renderer as small raised/lowered runs.
const SUP_M = "\uE010", SUB_M = "\uE011", END_M = "\uE012";
const script = (txt: string, map: Record<string, string>, mark: string) => {
  const chars = [...txt];
  if (chars.length && chars.every((c) => map[c])) return chars.map((c) => map[c]).join("");
  return `${mark === "^" ? SUP_M : SUB_M}${txt}${END_M}`;
};
const FUNCS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "exp", "lim", "max", "min", "sup", "inf", "det", "gcd", "deg", "dim", "ker", "arg", "Pr"]);
const wrap = (x: string) => (/^[√∛∜]?[\p{L}\p{N}.]+$/u.test(x) || /^[√∛∜]?[(\[{].*[)\]}]$/u.test(x) ? x : `(${x})`);

/** Converts a LaTeX math string to Unicode text (scripts without a Unicode form print as ^(…) / _(…)). */
export function latexToUnicode(src: string): string {
  return convert(src)
    .replace(/[\uE010\uE011]([^\uE010-\uE012])\uE012/g, (m, c: string) => (m[0] === SUP_M ? "^" : "_") + c)
    .replace(/\uE010/g, "^(").replace(/\uE011/g, "_(").replace(/\uE012/g, ")");
}

/** LaTeX → runs of text, some marked as superscript / subscript (for rendering with small raised text). */
export function latexRuns(src: string): Array<{ text: string; script?: "sup" | "sub" }> {
  const out: Array<{ text: string; script?: "sup" | "sub" }> = [];
  let mode: "sup" | "sub" | undefined;
  let depth = 0;
  let buf = "";
  const push = () => { if (buf) out.push(mode ? { text: buf, script: mode } : { text: buf }); buf = ""; };
  for (const ch of convert(src)) {
    if (ch === SUP_M || ch === SUB_M) { if (depth++ === 0) { push(); mode = ch === SUP_M ? "sup" : "sub"; } continue; }
    if (ch === END_M) { if (--depth === 0) { push(); mode = undefined; } continue; }
    buf += ch;
  }
  push();
  return out;
}

const CHEM_ARROWS: Array<[string, string]> = [["<=>", "⇌"], ["<->", "↔"], ["->", "→"], ["<-", "←"]];

/** mhchem `\ce{…}` as plain upright text: H2SO4 → H₂SO₄, Fe^3+ → Fe³⁺, Na+ → Na⁺, A <=> B → A ⇌ B. */
function chem(body: string): string {
  const b = body.replace(/\s+/g, " ").trim();
  let out = "";
  let i = 0;
  while (i < b.length) {
    const arrow = CHEM_ARROWS.find(([k]) => b.startsWith(k, i));
    if (arrow) { out += arrow[1]; i += arrow[0].length; continue; }
    const ch = b[i]!;
    const prev = b[i - 1] ?? "";
    if (ch === "^") {
      let txt: string;
      if (b[i + 1] === "{") { const [a, j] = arg(b, i + 1); txt = a; i = j; }
      else { const m = /^[0-9]*[+-]?/.exec(b.slice(i + 1))![0]; txt = m; i += 1 + m.length; }
      out += script(txt, SUP, "^");
      continue;
    }
    if (ch === "_") { const [a, j] = arg(b, i + 1); i = j; out += script(a, SUB, "_"); continue; }
    if (/\d/.test(ch) && /[A-Za-z)\]]/.test(prev)) {
      const m = /^\d+/.exec(b.slice(i))![0];
      i += m.length;
      out += script(m, SUB, "_");
      continue;
    }
    if ((ch === "+" || ch === "-") && /[A-Za-z0-9)\]]/.test(prev) && /^(?:\s|$|[)\]}])/.test(b.slice(i + 1))) {
      out += SUP[ch]; i++; continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function convert(src: string): string {
  const s = src.replace(/\s+/g, " ").trim();
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\\") {
      const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i));
      const name = m ? m[1]! : "";
      i += m ? m[0].length : 1;
      switch (name) {
        case "frac": case "dfrac": case "tfrac": case "cfrac": {
          const [a, i1] = arg(s, i); const [b, i2] = arg(s, i1); i = i2;
          const A = convert(a), B = convert(b);
          out += /^\d$/.test(A) && /^\d$/.test(B) && "1234".includes(A) ? fracGlyph(A, B) : `${wrap(A)}⁄${wrap(B)}`;
          break;
        }
        case "sqrt": {
          let root = "";
          if (s[i] === "[") { const e = s.indexOf("]", i); root = s.slice(i + 1, e); i = e + 1; }
          const [a, j] = arg(s, i); i = j;
          const A = convert(a);
          out += (root === "3" ? "∛" : root === "4" ? "∜" : root ? script(root, SUP, "^") + "√" : "√") + (A.length > 1 ? `(${A})` : A);
          break;
        }
        case "mathbb": { const [a, j] = arg(s, i); i = j; out += [...a].map((c) => DOUBLE[c] ?? c).join(""); break; }
        case "mathcal": case "mathscr": { const [a, j] = arg(s, i); i = j; out += [...a].map((c) => CAL[c] ?? c).join(""); break; }
        case "text": case "textrm": case "textit": case "textbf": case "mathrm": case "mathit": case "mathbf": case "operatorname": case "mbox": case "boldsymbol": case "bm": case "mathsf": case "mathtt":
        { const [a, j] = arg(s, i); i = j; out += name.startsWith("text") || name === "mbox" ? a : convert(a); break; }
        case "hat": case "widehat": { const [a, j] = arg(s, i); i = j; out += convert(a) + "̂"; break; }
        case "bar": case "overline": { const [a, j] = arg(s, i); i = j; out += convert(a) + "̅"; break; }
        case "vec": { const [a, j] = arg(s, i); i = j; out += convert(a) + "⃗"; break; }
        case "dot": { const [a, j] = arg(s, i); i = j; out += convert(a) + "̇"; break; }
        case "tilde": case "widetilde": { const [a, j] = arg(s, i); i = j; out += convert(a) + "̃"; break; }
        case "ce": case "pu": { const [a, j] = arg(s, i); i = j; out += name === "ce" ? chem(a) : a; break; }
        case "binom": { const [a, i1] = arg(s, i); const [b, i2] = arg(s, i1); i = i2; out += `C(${convert(a)}, ${convert(b)})`; break; }
        case "left": case "right": case "big": case "Big": case "bigg": case "Bigg": case "bigl": case "bigr": case "Bigl": case "Bigr": case "displaystyle": case "textstyle": case "limits": case "nolimits":
          if ((name === "left" || name === "right") && s[i] === ".") i++;
          break;
        case "begin": case "end": { const [, j] = arg(s, i); i = j; break; }
        case "\\": out += "; "; break;
        default:
          if (FUNCS.has(name)) out += (out && !/[\s(]$/.test(out) ? " " : "") + name + " ";
          else out += SYMBOLS[name] ?? name;
      }
      continue;
    }
    if (ch === "^" || ch === "_") {
      const [a, j] = arg(s, i + 1); i = j;
      const A = convert(a);
      out += script(A, ch === "^" ? SUP : SUB, ch);
      continue;
    }
    if (ch === "{" || ch === "}") { i++; continue; }
    if (ch === "&") { out += " "; i++; continue; }
    if (ch === "-") { out += "−"; i++; continue; }
    if (ch === "*") { out += "∗"; i++; continue; }
    if (ch === "'") { out += "′"; i++; continue; }
    out += ch;
    i++;
  }
  return out.replace(/ {2,}/g, (m) => (m.length >= 4 ? "   " : " ")).replace(/\s+([,;.)])/g, "$1").trim();
}

function fracGlyph(a: string, b: string): string {
  const map: Record<string, string> = { "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾", "1/5": "⅕", "1/6": "⅙", "1/8": "⅛" };
  return map[`${a}/${b}`] ?? `${a}⁄${b}`;
}
