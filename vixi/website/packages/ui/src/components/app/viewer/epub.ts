// EPUB reading without a library (docs/MEDIA.md "Previews"): a ZIP central-directory reader (stored + deflate via the
// platform's DecompressionStream, Safari 16.4+ / Chrome 80+ / Firefox 113+), the OPF package (title, manifest, spine),
// the table of contents (EPUB 3 nav or EPUB 2 NCX) and a chapter as a self-contained HTML document (styles inlined,
// images as data: URLs, scripts and event handlers removed) for a sandboxed iframe. Pure apart from inflate().

export interface ZipEntry { name: string; method: number; compSize: number; size: number; offset: number }

const td = new TextDecoder("utf-8");

/** The entries of a ZIP archive (from its central directory). Throws on something that is not a ZIP. */
export function readZip(buf: Uint8Array): Map<string, ZipEntry> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip archive");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("corrupt zip directory");
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = td.decode(buf.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of one entry (stored or deflated). */
export async function inflate(buf: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new Error("corrupt zip entry");
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error(`unsupported zip method ${e.method}`);
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** `a/b/../c.html` relative to the folder of `from` (zip paths, no leading slash). */
export function resolvePath(from: string, href: string): string {
  const clean = decodeURIComponent(href.split("#")[0]!.split("?")[0]!);
  if (!clean) return from;
  const parts = clean.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const seg of clean.replace(/^\/+/, "").split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? "") : null;
};
const decodeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");

export function opfPath(containerXml: string): string {
  const tag = /<rootfile\b[^>]*>/i.exec(containerXml)?.[0];
  const p = tag ? attr(tag, "full-path") : null;
  if (!p) throw new Error("this EPUB has no package file");
  return p;
}

export interface ManifestItem { id: string; href: string; type: string; props: string }
export interface Package { title: string | null; author: string | null; manifest: Map<string, ManifestItem>; spine: string[]; tocPath: string | null; navPath: string | null; coverPath: string | null }

/** The package document: hrefs are resolved to zip paths. */
export function parseOpf(xml: string, path: string): Package {
  const manifest = new Map<string, ManifestItem>();
  for (const tag of xml.match(/<(?:opf:)?item\b[^>]*>/gi) ?? []) {
    const id = attr(tag, "id"), href = attr(tag, "href");
    if (!id || !href) continue;
    manifest.set(id, { id, href: resolvePath(path, decodeXml(href)), type: attr(tag, "media-type") ?? "", props: attr(tag, "properties") ?? "" });
  }
  const spine: string[] = [];
  for (const tag of xml.match(/<(?:opf:)?itemref\b[^>]*>/gi) ?? []) {
    const it = manifest.get(attr(tag, "idref") ?? "");
    if (it && attr(tag, "linear") !== "no") spine.push(it.href);
  }
  const spineTag = /<(?:opf:)?spine\b[^>]*>/i.exec(xml)?.[0] ?? "";
  const ncx = manifest.get(attr(spineTag, "toc") ?? "")?.href ?? null;
  const nav = [...manifest.values()].find((m) => /\bnav\b/.test(m.props))?.href ?? null;
  const metaCover = /<meta\b[^>]*name=["']cover["'][^>]*>/i.exec(xml)?.[0];
  const cover = [...manifest.values()].find((m) => /\bcover-image\b/.test(m.props))?.href
    ?? (metaCover ? manifest.get(attr(metaCover, "content") ?? "")?.href : undefined) ?? null;
  const text = (re: RegExp) => { const m = re.exec(xml); return m ? decodeXml(m[1]!.replace(/<[^>]+>/g, "").trim()) || null : null; };
  return {
    title: text(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i), author: text(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i),
    manifest, spine, tocPath: ncx, navPath: nav, coverPath: cover,
  };
}

export interface TocEntry { label: string; path: string }

/** Chapter titles: EPUB 3 nav (`<nav epub:type="toc">`) or EPUB 2 NCX navPoints, resolved to zip paths. */
export function parseToc(xml: string, path: string, nav: boolean): TocEntry[] {
  const out: TocEntry[] = [];
  if (nav) {
    const toc = /<nav\b[^>]*(?:epub:type|role)=["'][^"']*toc[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(xml)?.[1] ?? xml;
    for (const m of toc.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = attr(m[1]!, "href");
      const label = decodeXml(m[2]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
      if (href && label) out.push({ label, path: resolvePath(path, decodeXml(href)) });
    }
  } else {
    for (const m of xml.matchAll(/<navPoint\b[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b([^>]*)>/gi)) {
      const src = attr(m[2]!, "src");
      const label = decodeXml(m[1]!.trim());
      if (src && label) out.push({ label, path: resolvePath(path, decodeXml(src)) });
    }
  }
  return out;
}

const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Removes what must never run in the reader: scripts, inline handlers, javascript: URLs, embedded frames/objects. */
export function sanitizeChapter(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<(iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(iframe|object|embed|form|base|frame|frameset)\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src|xlink:href)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, "$1=$2#$2");
}

export interface Book {
  buf: Uint8Array; entries: Map<string, ZipEntry>; pkg: Package; toc: TocEntry[];
}

export async function openBook(buf: Uint8Array): Promise<Book> {
  const entries = readZip(buf);
  const text = async (p: string) => { const e = entries.get(p); if (!e) throw new Error(`missing ${p}`); return td.decode(await inflate(buf, e)); };
  const opf = opfPath(await text("META-INF/container.xml"));
  const pkg = parseOpf(await text(opf), opf);
  if (!pkg.spine.length) throw new Error("this EPUB has no chapters");
  let toc: TocEntry[] = [];
  try {
    if (pkg.navPath) toc = parseToc(await text(pkg.navPath), pkg.navPath, true);
    else if (pkg.tocPath) toc = parseToc(await text(pkg.tocPath), pkg.tocPath, false);
  } catch { /* chapters without titles */ }
  return { buf, entries, pkg, toc };
}

/** Chapter `i` as a complete HTML document for an iframe's srcdoc (`readerCss` is appended after the book's own CSS). */
export async function chapterDoc(book: Book, i: number, readerCss: string): Promise<string> {
  const path = book.pkg.spine[i]!;
  const e = book.entries.get(path);
  if (!e) throw new Error(`missing ${path}`);
  let html = sanitizeChapter(td.decode(await inflate(book.buf, e)));
  const styles: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi)) {
    const href = attr(m[0], "href");
    const css = href ? book.entries.get(resolvePath(path, href)) : undefined;
    if (css && css.size < 512 * 1024) styles.push(td.decode(await inflate(book.buf, css)).replace(/@import[^;]+;/g, "").replace(/url\([^)]*\)/g, "none"));
  }
  html = html.replace(/<link\b[^>]*>/gi, "");
  // Images (img src, svg image xlink:href) become data: URLs; at most 24 MB of them per chapter.
  let budget = 24 * 1024 * 1024;
  const urls = new Map<string, string>();
  for (const m of html.matchAll(/(?:src|xlink:href)\s*=\s*["']([^"']+)["']/gi)) {
    const ref = m[1]!;
    if (urls.has(ref) || /^(data|https?):/i.test(ref)) continue;
    const ent = book.entries.get(resolvePath(path, ref));
    const ext = ref.split(".").pop()!.toLowerCase();
    if (!ent || !MIME[ext] || ent.size > budget) continue;
    budget -= ent.size;
    urls.set(ref, `data:${MIME[ext]};base64,${b64(await inflate(book.buf, ent))}`);
  }
  html = html.replace(/((?:src|xlink:href)\s*=\s*["'])([^"']+)(["'])/gi, (all, a: string, ref: string, z: string) =>
    urls.has(ref) ? a + urls.get(ref) + z : /^(https?):/i.test(ref) ? `${a}#${z}` : all);
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${styles.join("\n")}</style><style>${readerCss}</style></head><body>${body}</body></html>`;
}

/** The TOC title of spine item `i` (or null). */
export function chapterLabel(book: Book, i: number): string | null {
  const p = book.pkg.spine[i];
  return book.toc.find((t) => t.path === p)?.label ?? null;
}
