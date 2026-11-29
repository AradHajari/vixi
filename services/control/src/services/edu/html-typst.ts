// The feedback pages' HTML (batches.ts feedbackPageHtml, export.ts mdToHtml) as Typst code. Every piece of text becomes a
// Typst string literal, so nothing a person wrote can run as Typst code. An unknown tag keeps its content.

type Node = string | { tag: string; attrs: Record<string, string>; kids: Node[] };
const VOID = new Set(["br", "img", "hr", "meta", "link"]);
const DROP = new Set(["head", "style", "script", "title"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, d?: string, h?: string, n?: string) => {
  if (n) return NAMED[n.toLowerCase()] ?? m;
  const c = d ? Number(d) : parseInt(h!, 16);
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
});

function parse(html: string): Node[] {
  const root: Node[] = [];
  const stack: Array<{ tag: string; kids: Node[] }> = [{ tag: "", kids: root }];
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>|[^<]+|</gi)) {
    const top = stack[stack.length - 1]!;
    if (m[2] === undefined) { if (!/^<[!]/.test(m[0])) top.kids.push(decode(m[0])); continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const attrs = Object.fromEntries([...m[3]!.matchAll(/([a-z-]+)="([^"]*)"/gi)].map((a) => [a[1]!.toLowerCase(), decode(a[2]!)]));
    const node = { tag, attrs, kids: [] as Node[] };
    top.kids.push(node);
    if (!VOID.has(tag)) stack.push(node);
  }
  return root;
}

/** A Typst string literal. NUL and other control characters have no glyph. */
// eslint-disable-next-line no-control-regex
const str = (s: string) => `"${s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;
const textOf = (n: Node): string => (typeof n === "string" ? n : n.kids.map(textOf).join(""));
const px = (style: string, name: string) => Number(new RegExp(`(?:^|;)\\s*${name}:\\s*(-?[\\d.]+)px`).exec(style)?.[1] ?? NaN) * 0.75;
const GREY = 'rgb("#5b6270")';
const HEAD: Record<string, number> = { h1: 16, h2: 13, h3: 11, h4: 11, h5: 11, h6: 11 };

/** `image` stores a PNG and returns the path Typst reads it at. `maxWidth` in pt. */
export function htmlToTypst(html: string, image: (png: Buffer) => string, maxWidth: number): string {
  const all = (kids: Node[]) => `{ ${kids.map(one).filter(Boolean).join("; ")} }`;
  function one(n: Node): string {
    if (typeof n === "string") {
      const s = n.replace(/[ \t\r\n]+/g, " ");
      return s === "" ? "" : `text(${str(s)})`;
    }
    if (DROP.has(n.tag)) return "";
    const cls = n.attrs.class ?? "";
    switch (n.tag) {
      case "strong": case "b": return `strong(${all(n.kids)})`;
      case "em": case "i": return `emph(${all(n.kids)})`;
      case "br": return "linebreak()";
      case "pre": return `raw(${str(textOf(n))}, block: true)`;
      case "code": return `raw(${str(textOf(n))})`;
      case "a": return /^https?:\/\//.test(n.attrs.href ?? "") ? `link(${str(n.attrs.href!)}, ${all(n.kids)})` : all(n.kids);
      case "span": return cls === "pts" ? `{ h(12pt); text(fill: ${GREY}, weight: "regular", ${all(n.kids)}) }` : all(n.kids);
      case "p": return `block(${all(n.kids)})`;
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        return `block(sticky: true, text(size: ${HEAD[n.tag]}pt, weight: "bold", ${all(n.kids)}))`;
      case "ul": case "ol": {
        const items = n.kids.filter((k) => typeof k !== "string" && k.tag === "li").map((k) => all((k as { kids: Node[] }).kids));
        return items.length ? `${n.tag === "ul" ? "list" : "enum"}(indent: 8pt, ${items.join(", ")})` : "";
      }
      case "blockquote": return `pad(left: 14pt, text(fill: ${GREY}, ${all(n.kids)}))`;
      case "section": return `block(width: 100%, stroke: (top: 0.75pt + rgb("#d9dde4")), inset: (y: 6pt), above: 0pt, below: 0pt, ${all(n.kids)})`;
      case "div":
        if (cls === "sub") return `block(below: 10pt, text(size: 9pt, fill: ${GREY}, ${all(n.kids)}))`;
        if (cls === "foot") return `block(above: 14pt, text(size: 8pt, fill: ${GREY}, ${all(n.kids)}))`;
        if (cls === "mdisp") return `block(width: 100%, align(center, ${all(n.kids)}))`;
        return `block(${all(n.kids)})`;
      case "img": {
        const src = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(n.attrs.src ?? "");
        const style = n.attrs.style ?? "";
        const w = px(style, "width"), h = px(style, "height"), v = px(style, "vertical-align");
        if (!src || !(w > 0) || !(h > 0)) return n.attrs.alt ? `raw(${str(n.attrs.alt)})` : "";
        const k = Math.min(1, maxWidth / w);
        return `box(baseline: ${(-(v || 0) * k).toFixed(2)}pt, image(${str(image(Buffer.from(src[1]!, "base64")))}, width: ${(w * k).toFixed(2)}pt, height: ${(h * k).toFixed(2)}pt))`;
      }
      default: return all(n.kids);
    }
  }
  return all(parse(html));
}
