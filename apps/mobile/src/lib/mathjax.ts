// LaTeX → SVG with MathJax (pure JS; rendered by react-native-svg's SvgXml, so no WebView and no native module).
// Results are cached. Unicode math (lib/math.ts) stays the fallback when MathJax can't typeset something.
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

export interface MathSvg {
  xml: string;
  /** Size in px for the given font size (MathJax measures in ex; 1ex ≈ 0.45em for the TeX fonts). */
  width: number;
  height: number;
  /** How far below the text baseline the box goes, px (for inline alignment). */
  descent: number;
}

let doc: ReturnType<typeof mathjax.document> | null = null;
let adaptor: ReturnType<typeof liteAdaptor> | null = null;
function setup() {
  if (doc) return;
  adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const packages = AllPackages.filter((p: string) => !["require", "autoload", "bussproofs", "html"].includes(p));
  doc = mathjax.document("", {
    InputJax: new TeX({ packages, formatError: (_jax: unknown, err: Error) => { throw err; } }),
    OutputJax: new SVG({ fontCache: "local" }),
  });
}

const cache = new Map<string, Omit<MathSvg, "width" | "height" | "descent"> & { wEx: number; hEx: number; vEx: number }>();
const EX = 0.45;

/** Typesets `tex`; null when MathJax can't (the caller falls back to Unicode). */
export function texToSvg(tex: string, opts: { display: boolean; fontSize: number; color?: string }): MathSvg | null {
  const key = `${opts.display ? "D" : "I"}${tex}`;
  let hit = cache.get(key);
  if (!hit) {
    try {
      setup();
      const node = doc!.convert(tex, { display: opts.display });
      const svg = adaptor!.firstChild(node) as never;
      const attr = (n: string) => String(adaptor!.getAttribute(svg, n) ?? "");
      const ex = (v: string) => Number(/(-?[\d.]+)ex/.exec(v)?.[1] ?? "0");
      const wEx = ex(attr("width"));
      const hEx = ex(attr("height"));
      const vEx = ex(/vertical-align:\s*(-?[\d.]+ex)/.exec(attr("style"))?.[1] ?? "0ex");
      let xml = adaptor!.outerHTML(svg);
      if (/data-mjx-error|merror/.test(xml) || !wEx) return null;
      // SvgXml can't read ex units or styles; sizes are set by the component.
      // (root <svg> only: fraction bars and root lines are <rect width height> and must keep theirs).
      xml = xml.replace(/^<svg\b[^>]*>/, (open) => open.replace(/\s(width|height|style)="[^"]*"/g, ""));
      hit = { xml, wEx, hEx, vEx };
      if (cache.size > 300) cache.clear();
      cache.set(key, hit);
    } catch {
      return null;
    }
  }
  const px = opts.fontSize * EX;
  const color = opts.color ?? "currentColor";
  return {
    xml: hit.xml.replace(/currentColor/g, color),
    width: hit.wEx * px,
    height: hit.hEx * px,
    descent: -hit.vEx * px,
  };
}
