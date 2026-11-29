// TeX → images for the feedback PDFs (pdf.ts htmlToPdf). Their layout runs no scripts, so each formula is typeset with MathJax (SVG output, glyphs as paths, no
// fonts needed) and rasterized with resvg (wasm) into a PNG data URI sized in px, sitting on the text baseline.
// Anything that can't be typeset stays as its TeX source in a monospace span, so nothing is silently lost.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

type Tex2Svg = (tex: string, display: boolean) => string;
type Resvg = typeof import("@resvg/resvg-wasm");

/** px per ex at the PDF's 11pt body (1pt = 4/3 px; scaled a little under the TeX ex so formulas match the sans text). */
const EX_PX = (11 * 4) / 3 * 0.4;
/** Raster scale over the CSS px size, so print stays sharp. */
const SCALE = 4;
const MAX_TEX = 4000;

let engine: Promise<{ tex2svg: Tex2Svg; resvg: Resvg }> | null = null;

function load() {
  return (engine ??= (async () => {
    const [{ mathjax }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }, { AllPackages }, resvg] = await Promise.all([
      import("mathjax-full/js/mathjax.js"),
      import("mathjax-full/js/input/tex.js"),
      import("mathjax-full/js/output/svg.js"),
      import("mathjax-full/js/adaptors/liteAdaptor.js"),
      import("mathjax-full/js/handlers/html.js"),
      import("mathjax-full/js/input/tex/AllPackages.js"),
      import("@resvg/resvg-wasm"),
    ]);
    const require = createRequire(import.meta.url);
    await resvg.initWasm(await readFile(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const tex = new TeX({
      packages: AllPackages.filter((p: string) => !["bussproofs", "autoload", "require"].includes(p)),
      formatError: (_jax: unknown, err: Error) => { throw err; },
    });
    const doc = mathjax.document("", { InputJax: tex, OutputJax: new SVG({ fontCache: "none" }) });
    const tex2svg: Tex2Svg = (src, display) => adaptor.innerHTML(doc.convert(src, { display, em: 16, ex: 8, containerWidth: 1280 }) as never);
    return { tex2svg, resvg };
  })());
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fallback = (tex: string) => `<code class="m">${tex}</code>`;
const exAttr = (svg: string, name: string) => { const m = new RegExp(`${name}="(-?[\\d.]+)ex"`).exec(svg); return m ? Number(m[1]) : null; };

/** One formula (already HTML-escaped, as it appears in the page) → `<img>` on the baseline, or the monospace fallback. */
export async function texImg(texEscaped: string, display: boolean): Promise<string> {
  const tex = texEscaped.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
  if (!tex || tex.length > MAX_TEX) return fallback(texEscaped);
  try {
    const { tex2svg, resvg } = await load();
    const svg = tex2svg(tex, display);
    const wEx = exAttr(svg, "width"), hEx = exAttr(svg, "height");
    if (!wEx || !hEx || /data-mjx-error/.test(svg)) return fallback(texEscaped);
    const valign = /vertical-align:\s*(-?[\d.]+)ex/.exec(svg);
    const w = wEx * EX_PX, h = hEx * EX_PX, v = valign ? Number(valign[1]) * EX_PX : 0;
    const png = new resvg.Resvg(svg.replace(/currentColor/g, "#16181d"), { fitTo: { mode: "width", value: Math.max(1, Math.round(w * SCALE)) } }).render().asPng();
    const img = `<img alt="${escHtml(tex)}" style="width:${w.toFixed(2)}px;height:${h.toFixed(2)}px;vertical-align:${v.toFixed(2)}px" src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`;
    return display ? `<div class="mdisp">${img}</div>` : img;
  } catch {
    return fallback(texEscaped);
  }
}

/** Typesets every `$$…$$` and `$…$` in an HTML fragment (text already escaped by mdToHtml). */
export async function typesetHtml(html: string): Promise<string> {
  // Inline math can't start or end with a space ("costs $5 and $10" stays text), like pandoc.
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\s](?:[^$\n]*?[^$\s])?)\$/g;
  const parts: (string | Promise<string>)[] = [];
  let last = 0;
  for (const m of html.matchAll(re)) {
    parts.push(html.slice(last, m.index), m[1] !== undefined ? texImg(m[1], true) : texImg(m[2]!, false));
    last = m.index! + m[0].length;
  }
  parts.push(html.slice(last));
  return (await Promise.all(parts)).join("");
}
