import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { chapterDoc, chapterLabel, inflate, openBook, opfPath, parseOpf, parseToc, readZip, resolvePath, sanitizeChapter } from "./epub";
import { previewBody } from "../files-page-logic";

/** A minimal ZIP writer (stored + deflate) for test books. */
function zip(files: Record<string, string | Uint8Array>, deflate = true): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === "string" ? enc.encode(content) : content;
    const method = deflate && name !== "mimetype" ? 8 : 0;
    const data = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const nameB = enc.encode(name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(8, method, true); lh.setUint32(18, data.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, nameB.length, true);
    const local = new Uint8Array([...new Uint8Array(lh.buffer), ...nameB, ...data]);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(10, method, true); ch.setUint32(20, data.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, nameB.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array([...new Uint8Array(ch.buffer), ...nameB]));
    locals.push(local); offset += local.length;
  }
  const cd = central.reduce((a, b) => new Uint8Array([...a, ...b]), new Uint8Array());
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, central.length, true); eocd.setUint16(10, central.length, true); eocd.setUint32(12, cd.length, true); eocd.setUint32(16, offset, true);
  return locals.reduce((a, b) => new Uint8Array([...a, ...b]), new Uint8Array()).constructor === Uint8Array
    ? new Uint8Array([...locals.flatMap((l) => [...l]), ...cd, ...new Uint8Array(eocd.buffer)]) : new Uint8Array();
}

const OPF = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>Pride &amp; Prejudice</dc:title><dc:creator>Jane Austen</dc:creator><meta name="cover" content="cov"/></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/><item id="css" href="css/book.css" media-type="text/css"/><item id="cov" href="images/cover.png" media-type="image/png"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/><itemref idref="nav" linear="no"/></spine></package>`;
const NAV = `<html><body><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">Chapter <b>One</b></a></li><li><a href="text/ch2.xhtml#s">Two</a></li></ol></nav></body></html>`;
const CH1 = `<html><head><link rel="stylesheet" href="../css/book.css"/><script>alert(1)</script></head><body onload="x()"><h1>It is a truth</h1>
<img src="../images/cover.png" onerror="steal()"/><a href="javascript:alert(2)">bad</a><a href="ch2.xhtml">next</a><img src="https://tracker.example/p.gif"/></body></html>`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function book() {
  return zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "OEBPS/content.opf": OPF, "OEBPS/nav.xhtml": NAV, "OEBPS/text/ch1.xhtml": CH1, "OEBPS/text/ch2.xhtml": "<html><body><p id='s'>Two</p></body></html>",
    "OEBPS/css/book.css": "@import url(x.css); h1 { color: red; background: url(bg.png) }", "OEBPS/images/cover.png": PNG,
    "OEBPS/toc.ncx": `<ncx><navMap><navPoint id="a"><navLabel><text>One</text></navLabel><content src="text/ch1.xhtml"/></navPoint></navMap></ncx>`,
  });
}

describe("epub", () => {
  it("reads a zip (stored and deflated entries)", async () => {
    const buf = book();
    const entries = readZip(buf);
    expect([...entries.keys()]).toContain("OEBPS/content.opf");
    expect(new TextDecoder().decode(await inflate(buf, entries.get("mimetype")!))).toBe("application/epub+zip");
    expect(new TextDecoder().decode(await inflate(buf, entries.get("OEBPS/text/ch2.xhtml")!))).toContain("Two");
    expect(() => readZip(new Uint8Array(100))).toThrow(/not a zip/);
  });
  it("resolves paths", () => {
    expect(resolvePath("OEBPS/text/ch1.xhtml", "../images/a%20b.png")).toBe("OEBPS/images/a b.png");
    expect(resolvePath("OEBPS/content.opf", "text/ch1.xhtml#x")).toBe("OEBPS/text/ch1.xhtml");
    expect(resolvePath("a/b.xhtml", "/c.css")).toBe("c.css");
  });
  it("parses the package, spine and tables of contents", () => {
    expect(opfPath(`<rootfile full-path='x/y.opf'/>`)).toBe("x/y.opf");
    const pkg = parseOpf(OPF, "OEBPS/content.opf");
    expect(pkg.title).toBe("Pride & Prejudice");
    expect(pkg.author).toBe("Jane Austen");
    expect(pkg.spine).toEqual(["OEBPS/text/ch1.xhtml", "OEBPS/text/ch2.xhtml"]);
    expect(pkg.navPath).toBe("OEBPS/nav.xhtml");
    expect(pkg.tocPath).toBe("OEBPS/toc.ncx");
    expect(pkg.coverPath).toBe("OEBPS/images/cover.png");
    expect(parseToc(NAV, "OEBPS/nav.xhtml", true)).toEqual([{ label: "Chapter One", path: "OEBPS/text/ch1.xhtml" }, { label: "Two", path: "OEBPS/text/ch2.xhtml" }]);
    expect(parseToc(`<navPoint><navLabel><text>One</text></navLabel><content src="text/ch1.xhtml"/></navPoint>`, "OEBPS/toc.ncx", false))
      .toEqual([{ label: "One", path: "OEBPS/text/ch1.xhtml" }]);
  });
  it("renders a chapter self-contained and without anything that runs or phones home", async () => {
    const b = await openBook(book());
    expect(chapterLabel(b, 0)).toBe("Chapter One");
    const doc = await chapterDoc(b, 0, "body{}");
    expect(doc).toContain("It is a truth");
    expect(doc).toContain("data:image/png;base64,");
    expect(doc).toContain("h1 { color: red; background: none }");
    expect(doc).not.toMatch(/<script|onload|onerror|javascript:|@import|tracker\.example/i);
    expect(sanitizeChapter(`<iframe src="x"></iframe><p onclick='a'>ok</p>`)).toBe("<p>ok</p>");
  });
  it("previews EPUBs in the reader", () => {
    expect(previewBody("document", "book.epub", 1000)).toBe("epub");
    expect(previewBody("document", "book.epub", 500 * 1024 * 1024)).toBe("fallback");
  });
});
