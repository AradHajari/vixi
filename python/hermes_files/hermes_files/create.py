"""create-document (Markdown -> PDF/DOCX/HTML/ODT/EPUB/PPTX/MD) and create-spreadsheet (XLSX/ODS/CSV)."""

from __future__ import annotations

import base64
import csv
import html as htmlmod
import json
import math
import mimetypes
import os
import re
import shutil
from pathlib import Path
from typing import Any

from .util import ToolError, in_jail, jail_root, libreoffice_convert, local_fetcher, run, tmp_dir

PAGEBREAK_RE = re.compile(r"^[ \t]*\\(?:pagebreak|newpage)[ \t]*$", re.M)
MD_IMG_RE = re.compile(r"!\[(?P<alt>[^\]]*)\]\((?P<src><[^>]*>|[^)\s]+)(?P<title>\s+\"[^\"]*\")?\)")
HTML_IMG_RE = re.compile(r"(<img\b[^>]*?\bsrc\s*=\s*)([\"'])(.*?)\2", re.I | re.S)
WEB_IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".svg"}
FILES_ROOT = Path(os.environ.get("HERMES_HOME", "/opt/data")) / "files"

DEFAULT_CSS = """
@page { size: A4; margin: 22mm 20mm 22mm 20mm;
  @bottom-center { content: counter(page) " / " counter(pages); font-size: 9pt; color: #777; } }
html { font-family: "DejaVu Sans", "Liberation Sans", "Noto Sans", "Noto Sans CJK SC", sans-serif; font-size: 10.5pt;
  line-height: 1.45; color: #1d1d1f; }
h1, h2, h3, h4 { font-family: "DejaVu Sans", "Liberation Sans", sans-serif; line-height: 1.2; color: #111;
  page-break-after: avoid; break-after: avoid; }
h1 { font-size: 22pt; margin: 0 0 10pt; } h2 { font-size: 16pt; margin: 18pt 0 6pt; border-bottom: 1px solid #ddd;
  padding-bottom: 3pt; } h3 { font-size: 13pt; margin: 14pt 0 4pt; } h4 { font-size: 11pt; margin: 12pt 0 4pt; }
p { margin: 0 0 7pt; orphans: 3; widows: 3; }
img { max-width: 100%; max-height: 230mm; height: auto; display: block; margin: 8pt auto; }
img.math { display: inline; margin: 0; max-width: none; max-height: none; } .math-display { text-align: center; margin: 6pt 0 8pt; }
figure { margin: 10pt 0; } figcaption { font-size: 9pt; color: #555; text-align: center; }
table { border-collapse: collapse; width: 100%; margin: 8pt 0 12pt; font-size: 9.5pt; page-break-inside: auto; }
th, td { border: 1px solid #cfcfcf; padding: 4pt 6pt; vertical-align: top; text-align: left; }
th { background: #f1f3f5; font-weight: bold; } tr { page-break-inside: avoid; }
code { font-family: "DejaVu Sans Mono", "Liberation Mono", monospace; font-size: 9pt; background: #f5f5f7;
  padding: 0 2pt; border-radius: 2pt; }
pre { background: #f5f5f7; padding: 8pt; border-radius: 4pt; white-space: pre-wrap; word-wrap: break-word;
  font-size: 8.8pt; } pre code { background: none; padding: 0; }
blockquote { margin: 8pt 0; padding: 2pt 10pt; border-left: 3px solid #ccc; color: #444; }
.pagebreak { page-break-after: always; break-after: page; height: 0; }
.missing-image { color: #8a6d3b; font-style: italic; }
a { color: #0b57d0; text-decoration: none; }
"""


class Doc:
    def __init__(self, markdown: str, title: str | None, base_dir: str | None):
        self.title = (title or "").strip() or None
        self.base = Path(base_dir) if base_dir and in_jail(base_dir) else None
        self.notes: list[str] = []
        self.images: list[Path] = []
        self.work = tmp_dir("create")
        self.md = self._resolve_images(markdown)

    # images ------------------------------------------------------------
    def _resolve_src(self, src: str) -> tuple[str | None, str]:
        """-> (local absolute path or data: URI or None, reason)"""
        s = src.strip().strip("<>")
        if s.startswith("data:image/"):
            return s, ""
        if re.match(r"^(https?|ftp)://", s, re.I):
            self.notes.append(f"image not included (downloads are disabled): {s[:200]}")
            return None, "download disabled"
        if s.startswith("hermes-file:"):
            fid = s.split(":", 1)[1]
            if not re.fullmatch(r"f_[a-z2-7]{20}", fid):
                self.notes.append(f"invalid file id {fid}")
                return None, "invalid id"
            d = FILES_ROOT / fid
            cands = [p for p in d.iterdir() if p.is_file() and p.name not in ("meta.json", "thumb.webp")] if d.is_dir() else []
            if not cands:
                self.notes.append(f"file {fid} not found")
                return None, "not found"
            p = cands[0]
        else:
            if s.startswith("file://"):
                s = s[7:]
            p = Path(s)
            if not p.is_absolute():
                p = (self.base or Path.cwd()) / p
        if not in_jail(p) or not p.is_file():  # a jailed job (the files service) only sees its own files
            self.notes.append(f"image not found: {src[:200]}")
            return None, "not found"
        return str(self._web_safe(p)), ""

    def _web_safe(self, p: Path) -> Path:
        if p.suffix.lower() in WEB_IMAGE_EXT:
            self.images.append(p)
            return p.resolve()
        from .images import open_image
        from .sniff import detect

        det = detect(p)
        if det.kind != "image":
            raise ToolError("bad_args", f"{p} is not an image")
        img = open_image(p, det, max_edge=3000)
        out = self.work / f"img-{len(self.images) + 1:03d}.png"
        from .util import _flatten

        _flatten(img).save(out, "PNG")
        self.images.append(out)
        return out

    def _resolve_images(self, md: str) -> str:
        def md_sub(m: re.Match) -> str:
            alt = m.group("alt")
            path, _ = self._resolve_src(m.group("src"))
            if path is None:
                return f"*[image: {alt or 'unavailable'}]*"
            title = m.group("title") or ""
            return f"![{alt}](<{path}>{title})"

        def html_sub(m: re.Match) -> str:
            path, _ = self._resolve_src(htmlmod.unescape(m.group(3)))
            if path is None:
                return f"{m.group(1)}{m.group(2)}{m.group(2)}"
            return f"{m.group(1)}{m.group(2)}{htmlmod.escape(path, quote=True)}{m.group(2)}"

        md = _outside_code(md, lambda chunk: HTML_IMG_RE.sub(html_sub, MD_IMG_RE.sub(md_sub, chunk)))
        return md

    # renderers ---------------------------------------------------------
    def body_html(self) -> str:
        import markdown

        src = _outside_code(self.md, lambda c: PAGEBREAK_RE.sub('\n<div class="pagebreak"></div>\n', c))
        # python-markdown does not understand <path> autolink-style destinations with spaces; unwrap them.
        src = re.sub(r"\]\(<([^>]+)>", lambda m: "](" + m.group(1).replace(" ", "%20"), src)
        from .edu.mathrender import protect_math, restore_math

        src, math_slots = protect_math(src)  # $…$ / $$…$$ become typeset images; code is untouched
        body = markdown.markdown(src, extensions=["tables", "fenced_code", "sane_lists", "toc", "attr_list",
                                                  "def_list", "footnotes", "md_in_html"], output_format="html")
        body = restore_math(body, math_slots)
        if self.title and not _has_h1(self.md):
            body = f"<h1>{htmlmod.escape(self.title)}</h1>\n" + body
        return body

    def html(self, embed: bool) -> str:
        body = self.body_html()
        if embed:
            body = re.sub(r'(<img\b[^>]*?\bsrc=")([^"]+)(")', lambda m: m.group(1) + _data_uri(m.group(2)) + m.group(3), body)
        else:
            body = re.sub(r'(<img\b[^>]*?\bsrc=")(/[^"]+)(")',
                          lambda m: m.group(1) + Path(m.group(2).replace("%20", " ")).as_uri() + m.group(3), body)
        title = htmlmod.escape(self.title or _first_heading(self.md) or "Document")
        return (f"<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">"
                f"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title>"
                f"<style>{DEFAULT_CSS}\nbody {{ max-width: 52em; margin: 2em auto; padding: 0 1em; }}\n"
                f"@media print {{ body {{ max-width: none; margin: 0; padding: 0; }} }}</style></head>\n"
                f"<body>\n{body}\n</body></html>\n")

    def pdf(self, out: Path) -> None:
        from weasyprint import CSS, HTML

        page = self.html(embed=False).replace("body { max-width: 52em; margin: 2em auto; padding: 0 1em; }", "")
        fetcher = local_fetcher()
        import logging

        logging.getLogger("weasyprint").setLevel(logging.ERROR)
        HTML(string=page, base_url=str(self.base or self.work), url_fetcher=fetcher).write_pdf(
            str(out), stylesheets=[CSS(string="")])

    def pandoc(self, out: Path, to: str) -> None:
        md = self.md
        if to == "docx":
            br = '\n```{=openxml}\n<w:p><w:r><w:br w:type="page"/></w:r></w:p>\n```\n'
        elif to == "epub":
            br = '\n```{=html}\n<div style="page-break-after: always; break-after: page"></div>\n```\n'
        else:
            br = "\n"
        md = _outside_code(md, lambda c: PAGEBREAK_RE.sub(br, c))
        src = self.work / "input.md"
        src.write_text(md, encoding="utf-8")
        read = ["--from", "markdown+pipe_tables+grid_tables+raw_attribute+raw_html-implicit_figures"]
        cmd = ["--to", to, "--output", str(out), "--resource-path", str(self.base or self.work)]
        if to == "epub":
            # Book metadata always carries a title (EPUB requires one). Pandoc would also write a generated title page
            # from it (--epub-title-page=false below), and its first chapter already opens with the book title, either
            # the Markdown's own '# ' heading or, without one, a heading made from this title.
            title = self.title or _first_heading(self.md)
        else:
            # Pandoc writes metadata titles as a Title paragraph; show it only when the Markdown has no '# ' heading
            # of its own (the same rule as PDF/HTML/PPTX), so the title never appears twice.
            title = self.title if self.shows_title() else None
        if title:
            cmd += ["--metadata", f"title={title}"]
        if to == "epub":
            cmd += ["--metadata", "lang=en", "--split-level=1", "--epub-title-page=false"]
        run_pandoc(read, cmd, src, self.work, roots=[self.base or self.work])
        if to == "docx" and self.title and not title:
            import docx

            d = docx.Document(str(out))
            d.core_properties.title = self.title
            d.save(str(out))

    def shows_title(self) -> bool:
        """`title` is shown (heading, title paragraph or cover slide) only when the Markdown has no '# ' heading."""
        return bool(self.title) and not _has_h1(self.md)

    def pptx(self, out: Path, title_slide: bool = False) -> list[str]:
        return build_pptx(self.md, self.title, out, self.notes, title_slide=title_slide)

    def outline(self) -> list[str]:
        """Level-1/2 headings as a viewer sees them (the title first when it is shown on its own), at most 30."""
        heads: list[str] = []
        if self.shows_title():
            heads.append(self.title)

        def grab(chunk: str) -> str:
            for m in re.finditer(r"^(#{1,2})\s+(.+?)\s*#*\s*$", chunk, re.M):
                heads.append(_plain_inline(m.group(2)))
            return chunk
        _outside_code(self.md, grab)
        return [h[:120] for h in heads[:30]]

    def markdown_out(self, out: Path, original: str) -> None:
        text = original
        if self.title and not _has_h1(original):
            text = f"# {self.title}\n\n{original}"
        out.write_text(text, encoding="utf-8")


def _first_heading(md: str) -> str | None:
    m = re.search(r"^#{1,3}\s+(.+?)\s*#*\s*$", md, re.M)
    return m.group(1).strip() if m else None


def _has_h1(md: str) -> bool:
    """True when the Markdown already has a level-1 heading outside code (then `title` is metadata only)."""
    found: list[bool] = []
    _outside_code(md, lambda c: found.append(bool(re.search(r"^#\s", c, re.M))) or c)
    return any(found)


# ---------------------------------------------------------------- pandoc
_URL_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_RAW_REF_RE = re.compile(r"""(?is)(\s(?:src|srcset|poster|data|data-src|href|xlink:href|background|action)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)""")
_CSS_URL_RE = re.compile(r"(?i)url\s*\(|@import")


def _ref_ok(url: str, roots: list[Path], link: bool = False) -> bool:
    """May pandoc's writer load this reference? data: always; a local path only inside the jail; a link is never loaded."""
    url = url.strip()
    if url.startswith(("data:", "#")):
        return True
    if _URL_SCHEME_RE.match(url):
        return link and url.lower().startswith(("http://", "https://", "mailto:"))
    from urllib.parse import unquote

    return all(in_jail(Path(r) / unquote(url)) and in_jail(Path(r) / url) for r in roots)


def _scrub_raw(html: str, roots: list[Path]) -> str:
    def attr(m: re.Match) -> str:
        name = m.group(1).strip().rstrip("=").strip().lower()
        return m.group(0) if _ref_ok(m.group(2).strip("\"'"), roots, link=name == "href") else ""

    return _CSS_URL_RE.sub("", _RAW_REF_RE.sub(attr, html))


def scrub_ast(x: Any, roots: list[Path], raw_html: bool = True) -> Any:
    """Pandoc JSON AST with everything the writer could read from disk or the network taken out, unless it is a data:
    URI or a file inside the jail: images become their alt text, raw HTML loses file/URL references (or goes entirely
    with raw_html=False), CSS url() in attributes goes."""
    if isinstance(x, list):
        return [scrub_ast(v, roots, raw_html) for v in x]
    if not isinstance(x, dict):
        return x
    t, c = x.get("t"), x.get("c")
    if t == "Image" and isinstance(c, list) and len(c) == 3:
        if not _ref_ok(str(c[2][0]), roots):
            return {"t": "Span", "c": [["", [], []], scrub_ast(c[1], roots, raw_html)]}
    elif t in ("RawBlock", "RawInline") and isinstance(c, list) and len(c) == 2:
        if str(c[0]).lower().startswith("html"):
            return {"t": t, "c": [c[0], _scrub_raw(str(c[1]), roots) if raw_html else ""]}
        return x
    elif t in ("Str", "Code", "CodeBlock", "Math"):
        return x
    out = {k: scrub_ast(v, roots, raw_html) for k, v in x.items()}
    c = out.get("c")
    # Attr = [id, classes, [[key, value], ...]] wherever it appears: drop attributes that carry CSS url()/@import.
    for a in c if isinstance(c, list) else []:
        if isinstance(a, list) and len(a) == 3 and isinstance(a[0], str) and isinstance(a[1], list) and isinstance(a[2], list):
            a[2] = [kv for kv in a[2] if not (isinstance(kv, list) and len(kv) == 2 and isinstance(kv[1], str)
                                              and _CSS_URL_RE.search(kv[1]))]
    return out


def run_pandoc(read: list[str], write: list[str], src: Path, work: Path, *, roots: list[Path], raw_html: bool = True,
               timeout: float = 180) -> None:
    """``pandoc <read> <write> src``. In a jailed job (the files service) it runs in two steps with the document checked
    in between (scrub_ast), so a document can only embed data: images and files of its own job, never another path on
    the service or a URL."""
    if jail_root() is None:
        run(["pandoc", *read, *write, str(src)], timeout, cwd=work, tool="pandoc")
        return
    ast = work / "pandoc-ast.json"
    run(["pandoc", *read, "--to", "json", "--output", str(ast), str(src)], timeout, cwd=work, tool="pandoc")
    doc = json.loads(ast.read_text(encoding="utf-8"))
    doc["blocks"] = scrub_ast(doc.get("blocks", []), roots, raw_html)
    doc["meta"] = scrub_ast(doc.get("meta", {}), roots, raw_html)
    ast.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    run(["pandoc", "--from", "json", *write, str(ast)], timeout, cwd=work, tool="pandoc")


def _outside_code(md: str, fn) -> str:
    """Apply fn to text outside fenced code blocks."""
    parts = re.split(r"(^```.*?^```[ \t]*$|^~~~.*?^~~~[ \t]*$)", md, flags=re.M | re.S)
    return "".join(p if i % 2 else fn(p) for i, p in enumerate(parts))


def _data_uri(src: str) -> str:
    if src.startswith("data:"):
        return src
    p = Path(src.replace("%20", " "))
    if in_jail(p) and p.is_file() and p.stat().st_size < 20 * 1024 * 1024:
        mime = mimetypes.guess_type(p.name)[0] or "image/png"
        if p.suffix.lower() == ".svg":
            mime = "image/svg+xml"
        return f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()
    return src


# ---------------------------------------------------------------- PPTX from Markdown

def _plain_inline(s: str) -> str:
    s = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"(\*\*|__)(.+?)\1", r"\2", s)
    s = re.sub(r"(?<![\w*])([*_])(?!\s)(.+?)(?<!\s)\1(?![\w*])", r"\2", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    return s.strip()


def _sections(md: str) -> list[list[str]]:
    sections: list[list[str]] = [[]]
    in_code = False
    for line in md.splitlines():
        if line.strip().startswith(("```", "~~~")):
            in_code = not in_code
        if not in_code and (re.fullmatch(r"\s*(-{3,}|\*{3,}|_{3,})\s*", line) or PAGEBREAK_RE.fullmatch(line)):
            sections.append([])
            continue
        if not in_code and re.match(r"^#\s", line) and any(x.strip() for x in sections[-1]):
            sections.append([])
        sections[-1].append(line)
    return [s for s in sections if any(x.strip() for x in s)]


def build_pptx(md: str, title: str | None, out: Path, notes: list[str], title_slide: bool = False) -> list[str]:
    """Write the deck; -> the slide titles in order (what a viewer sees).

    One slide per section, so a "3-slide" deck has exactly 3. `title` adds a cover slide only when `title_slide` is set
    and the Markdown has no '# ' heading; it is always the file's metadata title.
    A heading-only first section (`# Title` then `---`) gets the title layout, which is how callers ask for a cover.
    """
    from pptx import Presentation
    from pptx.util import Emu, Inches, Pt

    from .util import pil

    Image = pil()
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    W, H = prs.slide_width, prs.slide_height
    secs = _sections(md)
    prs.core_properties.title = title or _first_heading(md) or ""
    titles: list[str] = []
    if title and title_slide and not _has_h1(md):
        s = prs.slides.add_slide(prs.slide_layouts[0])
        s.shapes.title.text = title
        if len(s.placeholders) > 1:
            s.placeholders[1].text = ""
        titles.append(title)
    if not secs and not titles:
        secs = [["# (empty)"]]
    for sec in secs:
        heading = None
        bullets: list[tuple[int, str]] = []
        images: list[tuple[str, str]] = []
        table: list[list[str]] = []
        code: list[str] = []
        in_code = False
        speaker: list[str] = []
        for line in sec:
            st = line.strip()
            if st.startswith(("```", "~~~")):
                in_code = not in_code
                continue
            if in_code:
                code.append(line)
                continue
            if not st:
                continue
            m = re.match(r"^(#{1,6})\s+(.*)", st)
            if m and heading is None:
                heading = _plain_inline(m.group(2).rstrip("#").strip())
                continue
            if m:
                bullets.append((0, _plain_inline(m.group(2))))
                continue
            if st.lower().startswith(("note:", "notes:")):
                speaker.append(st.split(":", 1)[1].strip())
                continue
            for im in MD_IMG_RE.finditer(st):
                images.append((im.group("src").strip("<>"), im.group("alt")))
            rest = MD_IMG_RE.sub("", st).strip()
            if not rest or rest.startswith("*[image"):
                if rest.startswith("*[image"):
                    bullets.append((0, _plain_inline(rest)))
                continue
            if rest.startswith("|"):
                cells = [c.strip() for c in rest.strip("|").split("|")]
                if not all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
                    table.append([_plain_inline(c) for c in cells])
                continue
            lm = re.match(r"^(\s*)([-*+]|\d+[.)])\s+(.*)", line)
            if lm:
                bullets.append((min(len(lm.group(1).replace("\t", "    ")) // 2, 4), _plain_inline(lm.group(3))))
            else:
                bullets.append((0, _plain_inline(rest)))
        is_title_only = heading and not bullets and not images and not table and not code
        layout = prs.slide_layouts[0] if is_title_only and len(prs.slides) == 0 else prs.slide_layouts[5]
        slide = prs.slides.add_slide(layout)
        titles.append(heading or "")
        if slide.shapes.title is not None:
            slide.shapes.title.text = heading or ""
            slide.shapes.title.text_frame.paragraphs[0].font.size = Pt(34)
        if layout == prs.slide_layouts[0] and len(slide.placeholders) > 1:
            slide.placeholders[1].text = ""
        top = Inches(1.6)
        left = Inches(0.6)
        full_w = W - Inches(1.2)
        avail_h = H - top - Inches(0.5)
        text_w = full_w if not images else int(full_w * 0.55)
        if table:
            rows, cols = min(len(table), 16), min(max(len(r) for r in table), 10)
            tshape = slide.shapes.add_table(rows, cols, left, top, text_w, Emu(min(avail_h, Inches(0.4) * rows)))
            for r in range(rows):
                for c in range(cols):
                    cell = tshape.table.cell(r, c)
                    cell.text = table[r][c] if c < len(table[r]) else ""
                    for p in cell.text_frame.paragraphs:
                        p.font.size = Pt(12)
            top = top + Emu(min(avail_h, Inches(0.4) * rows)) + Inches(0.2)
            avail_h = H - top - Inches(0.4)
            if len(table) > 16:
                notes.append(f"slide '{heading}': table truncated to 16 rows")
        if bullets or code:
            box = slide.shapes.add_textbox(left, top, text_w, max(avail_h, Inches(0.5)))
            tf = box.text_frame
            tf.word_wrap = True
            first = True
            n = len(bullets)
            size = 24 if n <= 5 else 20 if n <= 8 else 16 if n <= 12 else 13
            for lvl, text in bullets[:25]:
                p = tf.paragraphs[0] if first else tf.add_paragraph()
                first = False
                p.text = ("• " if True else "") + text
                p.level = lvl
                p.font.size = Pt(max(size - 2 * lvl, 11))
                p.space_after = Pt(6)
            if code:
                p = tf.paragraphs[0] if first else tf.add_paragraph()
                p.text = "\n".join(code[:30])
                p.font.name = "DejaVu Sans Mono"
                p.font.size = Pt(12)
            if len(bullets) > 25:
                notes.append(f"slide '{heading}': only the first 25 bullet lines fit")
        if images:
            src, alt = images[0]
            img_left = left + text_w + Inches(0.3) if (bullets or code or table) else left
            box_w = (W - img_left - Inches(0.6)) if (bullets or code or table) else full_w
            box_h = H - Inches(1.6) - Inches(0.5)
            try:
                p = Path(src.replace("%20", " "))
                with Image.open(p) as im:
                    iw, ih = im.size
                if p.suffix.lower() == ".svg":
                    raise ValueError("svg")
                scale = min(box_w / iw, box_h / ih)
                w, h = int(iw * scale), int(ih * scale)
                slide.shapes.add_picture(str(p), img_left + (box_w - w) // 2, Inches(1.6) + (box_h - h) // 2, w, h)
            except Exception:
                notes.append(f"image could not be placed on slide: {src[:120]}")
            if len(images) > 1:
                notes.append(f"slide '{heading}': only the first image is placed")
        if speaker:
            slide.notes_slide.notes_text_frame.text = "\n".join(speaker)
    prs.save(str(out))
    return titles


# ---------------------------------------------------------------- entry points

DOC_MIME = {
    "pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "html": "text/html", "odt": "application/vnd.oasis.opendocument.text", "epub": "application/epub+zip",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "md": "text/markdown",
}


def create_document(fmt: str, spec: dict[str, Any], out: Path) -> dict[str, Any]:
    fmt = fmt.lower()
    if fmt not in DOC_MIME:
        raise ToolError("bad_args", f"unsupported format {fmt}; use one of {', '.join(DOC_MIME)}")
    markdown = spec.get("markdown")
    if not isinstance(markdown, str):
        raise ToolError("bad_args", "spec.markdown must be a string")
    if len(markdown) > 20_000_000:
        raise ToolError("too_large", "markdown is larger than 20 MB")
    doc = Doc(markdown, spec.get("title"), spec.get("images_base_dir"))
    out.parent.mkdir(parents=True, exist_ok=True)
    slide_titles: list[str] = []
    try:
        if fmt == "pdf":
            doc.pdf(out)
        elif fmt == "html":
            out.write_text(doc.html(embed=True), encoding="utf-8")
        elif fmt == "md":
            doc.markdown_out(out, markdown)
        elif fmt in ("docx", "epub"):
            doc.pandoc(out, fmt)
        elif fmt == "odt":
            tmp = doc.work / "doc.docx"
            doc.pandoc(tmp, "docx")
            res = libreoffice_convert(tmp, "odt", doc.work, timeout=120)
            shutil.move(str(res), out)
        elif fmt == "pptx":
            slide_titles = doc.pptx(out, title_slide=spec.get("title_slide") is True)
    finally:
        shutil.rmtree(doc.work, ignore_errors=True)
    result: dict[str, Any] = {"ok": True, "path": str(out), "mime": DOC_MIME[fmt], "size": out.stat().st_size}
    if fmt == "pdf":
        from .pdf import page_count

        result["pages"] = page_count(out)
    elif fmt == "pptx":
        # What the viewer will see, so the agent can check it against the request before replying.
        result["slides"] = len(slide_titles)
        result["slide_titles"] = [t[:80] for t in slide_titles[:40]]
        if len(slide_titles) > 40:
            result["slide_titles_truncated"] = True
    else:
        result["outline"] = doc.outline()
    if doc.notes:
        result["notes"] = doc.notes
    return result


# ---------------------------------------------------------------- spreadsheets

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEADER_STYLE = {"bold": True, "bg_color": "#E8EEF7", "bottom": 1, "bottom_color": "#8A9BB4"}
CELL_RE = re.compile(r"^\$?([A-Za-z]{1,3})\$?(\d{1,7})$")
REPORT_FORMULAS = 25
REPORT_NOTES = 10
REPORT_ERRORS = 20
# Characters XML 1.0 cannot hold; xlsxwriter escapes them as _xHHHH_ in plain strings but not in formulas or names.
XML_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\ufffe\uffff]")


def _col_index(letter: str) -> int:
    from openpyxl.utils import column_index_from_string

    try:
        return column_index_from_string(letter.upper())
    except ValueError as e:
        raise ToolError("bad_args", f"bad column {letter!r}") from e


class _Sheet:
    __slots__ = ("name", "ncols", "rows", "spec")

    def __init__(self, name: str, rows: list[list[Any]], spec: dict[str, Any], ncols: int) -> None:
        self.name, self.rows, self.spec, self.ncols = name, rows, spec, ncols


def _cell_value(v: Any, sheet: str, xlsx: bool = True) -> Any:
    """A spec cell -> a plain value. ``xlsx`` applies the workbook limits (text length, XML-safe formulas)."""
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False)
    if v == "":
        return None  # LLM specs use "" for blanks; an empty string cell would make =B2*C2 a #VALUE! (and CSV cannot tell it from blank)
    if not xlsx:
        return v if v is None or isinstance(v, (str, bool, int, float)) else str(v)
    if isinstance(v, str):
        if v.startswith("=") and XML_CTRL_RE.search(v):
            raise ToolError("bad_args", f"sheet {sheet}: formula {v[:40]!r} contains control characters")
        return v[:32767]
    if v is None or isinstance(v, (bool, int)):
        return v
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ToolError("bad_args", f"sheet {sheet}: bad cell value ({v})")
        return v
    raise ToolError("bad_args", f"sheet {sheet}: bad cell value ({type(v).__name__})")


def _load_sheets(spec: dict[str, Any], xlsx: bool = True) -> tuple[list[_Sheet], dict[str, str]]:
    """Validate spec.sheets -> sheets with final (cleaned, unique) names, plus {name as given: final name}.

    ``xlsx=False`` (CSV/TSV) keeps cells and rows as given: the workbook limits do not apply to a text file."""
    raw = spec.get("sheets")
    if not isinstance(raw, list) or not raw:
        raise ToolError("bad_args", "spec.sheets must be a non-empty list")
    if len(raw) > 200:
        raise ToolError("too_large", "more than 200 sheets")
    sheets: list[_Sheet] = []
    aliases: dict[str, str] = {}
    taken: set[str] = set()
    for k, sh in enumerate(raw):
        if not isinstance(sh, dict):
            raise ToolError("bad_args", f"sheet {k} must be an object")
        given = str(sh.get("name") or f"Sheet{k + 1}")
        name = re.sub(r"[\[\]:*?/\\]", "_", XML_CTRL_RE.sub("", given))[:31].strip("'") or f"Sheet{k + 1}"
        if name.lower() in taken or name.lower() == "history":  # Excel names are case-insensitive; History is reserved
            name = f"{name[:28]}_{k + 1}"
        taken.add(name.lower())
        if given != name:
            aliases.setdefault(given, name)
        rows = sh.get("rows") or []
        if not isinstance(rows, list):
            raise ToolError("bad_args", f"sheet {name}: rows must be a list of lists")
        if xlsx and len(rows) > 1_048_576:
            raise ToolError("too_large", f"sheet {name}: too many rows")
        width = 16384 if xlsx else None
        clean = [[_cell_value(v, name, xlsx) for v in (r if isinstance(r, list) else [r])[:width]] for r in rows]
        sheets.append(_Sheet(name, clean, sh, max((len(r) for r in clean), default=0)))
    return sheets, aliases


def _cached(v: Any) -> Any:
    """Evaluator value -> what xlsxwriter stores as the formula's result ("" = none: Excel recomputes, previews blank)."""
    from .formulas import ExcelError

    if v is None:
        return ""
    if isinstance(v, ExcelError):
        return v.code
    if isinstance(v, str):
        return _escape_xml_ctrl(v)
    return v


def _escape_xml_ctrl(v: str) -> str:
    """Excel's _xHHHH_ escape for control characters (as xlsxwriter applies to plain strings; formula results get none)."""
    if "_x" not in v and not XML_CTRL_RE.search(v):
        return v
    v = re.sub(r"(_x[0-9a-fA-F]{4}_)", r"_x005F\1", v)  # a literal _x0041_ must not decode as "A"
    return XML_CTRL_RE.sub(lambda m: f"_x{ord(m.group()):04X}_", v)


def _xlsx_write(sheets: list[_Sheet], out: Path, values: dict[tuple[str, int, int], Any]) -> list[dict[str, Any]]:
    """Write the workbook with xlsxwriter, storing each formula's computed result. -> per-sheet summary."""
    from openpyxl.utils.cell import range_boundaries
    from xlsxwriter import Workbook

    from .formulas import is_formula

    big = any(len(s.rows) > 200_000 for s in sheets)
    wb = Workbook(str(out), {"strings_to_numbers": False, "strings_to_formulas": False, "strings_to_urls": False,
                             "use_future_functions": True, "constant_memory": big})
    try:
        header_fmt = wb.add_format(HEADER_STYLE)
        num_fmts: dict[str, Any] = {}
        info: list[dict[str, Any]] = []
        for s in sheets:
            sh, name = s.spec, s.name
            ws = wb.add_worksheet(name)
            header = bool(sh.get("header", True)) and bool(s.rows)
            col_fmt: dict[int, Any] = {}
            fmts = sh.get("number_formats") or {}
            if isinstance(fmts, dict):
                for col, f in fmts.items():
                    if str(f) not in num_fmts:
                        num_fmts[str(f)] = wb.add_format({"num_format": str(f)})
                    col_fmt[_col_index(str(col)) - 1] = num_fmts[str(f)]
            widths: dict[int, float] = {}
            given = sh.get("col_widths")
            if isinstance(given, list):
                widths = {i: min(float(w), 255) for i, w in enumerate(given)
                          if isinstance(w, (int, float)) and not isinstance(w, bool) and w > 0}
            elif isinstance(given, dict):
                widths = {_col_index(str(col)) - 1: min(float(w), 255) for col, w in given.items()
                          if isinstance(w, (int, float)) and not isinstance(w, bool) and w > 0}
            else:
                for i in range(min(s.ncols, 200)):
                    longest = 0
                    for row in s.rows[:300]:
                        if i < len(row) and row[i] is not None:
                            v = str(row[i])
                            longest = max(longest, 10 if v.startswith("=") else len(v))
                    widths[i] = max(8, min(longest + 2, 60))
            for ci in sorted(set(widths) | set(col_fmt)):
                ws.set_column(ci, ci, widths.get(ci), col_fmt.get(ci))
            if sh.get("freeze"):
                m = CELL_RE.match(str(sh["freeze"]))
                if not m:
                    raise ToolError("bad_args", f"sheet {name}: bad freeze {sh['freeze']!r}")
                ws.freeze_panes(int(m.group(2)) - 1, _col_index(m.group(1)) - 1)
            for r, row in enumerate(s.rows):
                fmt = header_fmt if header and r == 0 else None
                for c, v in enumerate(row):
                    if v is None:
                        if fmt is not None:
                            ws.write_blank(r, c, None, fmt)
                    elif is_formula(v):
                        ws.write_formula(r, c, v, fmt, _cached(values.get((name, r, c))))
                    elif isinstance(v, bool):
                        ws.write_boolean(r, c, v, fmt)
                    elif isinstance(v, (int, float)):
                        ws.write_number(r, c, v, fmt)
                    else:
                        ws.write_string(r, c, v, fmt)
            charts = sh.get("charts") or []
            for ch in charts:
                _add_chart(wb, ws, name, ch, header, range_boundaries)
            info.append({"name": name, "rows": len(s.rows), "cols": s.ncols, "charts": len(charts)})
        wb.close()
    except BaseException:
        wb.fileclosed = True  # nothing half-written; skip xlsxwriter's "not closed" destructor warning
        raise
    return info


def _add_chart(wb: Any, ws: Any, name: str, ch: Any, header: bool, range_boundaries: Any) -> None:
    if not isinstance(ch, dict) or not ch.get("data"):
        raise ToolError("bad_args", f"sheet {name}: each chart needs data")
    ctype = str(ch.get("type", "bar")).lower()
    kind = {"bar": "column", "column": "column", "line": "line", "pie": "pie"}.get(ctype)
    if kind is None:
        raise ToolError("bad_args", f"chart type {ctype} (use bar, line or pie)")
    anchor = str(ch.get("anchor") or "E2")
    if not CELL_RE.match(anchor):
        raise ToolError("bad_args", f"sheet {name}: bad chart anchor {anchor!r}")
    q = "'" + name.replace("'", "''") + "'"

    def rng(c1: int, r1: int, c2: int, r2: int) -> str:
        from xlsxwriter.utility import xl_rowcol_to_cell

        return f"={q}!{xl_rowcol_to_cell(r1 - 1, c1 - 1, True, True)}:{xl_rowcol_to_cell(r2 - 1, c2 - 1, True, True)}"

    try:
        mc, mr, xc, xr = range_boundaries(str(ch["data"]).split("!")[-1].replace("$", ""))
        cats = None
        if ch.get("categories"):
            cats = rng(*range_boundaries(str(ch["categories"]).split("!")[-1].replace("$", "")))
    except Exception as e:
        raise ToolError("bad_args", f"sheet {name}: bad chart range ({e})") from e
    if None in (mc, mr, xc, xr):
        raise ToolError("bad_args", f"sheet {name}: bad chart range ({ch['data']})")
    titled = header and mr == 2
    chart = wb.add_chart({"type": kind})
    for col in range(mc, xc + 1):
        series: dict[str, Any] = {"values": rng(col, mr, col, xr)}
        if cats:
            series["categories"] = cats
        if titled:
            series["name"] = rng(col, 1, col, 1).split(":")[0]
        chart.add_series(series)
    if ch.get("title"):
        chart.set_title({"name": str(ch["title"])})
    if kind != "pie":
        if ch.get("x_title"):
            chart.set_x_axis({"name": str(ch["x_title"])})
        if ch.get("y_title"):
            chart.set_y_axis({"name": str(ch["y_title"])})
    try:
        w_cm, h_cm = float(ch.get("width", 16)), float(ch.get("height", 8))
    except (TypeError, ValueError) as e:
        raise ToolError("bad_args", f"sheet {name}: bad chart size") from e
    px = 96 / 2.54
    chart.set_size({"width": max(1, int(w_cm * px)), "height": max(1, int(h_cm * px))})
    ws.insert_chart(anchor, chart)


def _cell_label(sheet: str, r: int, c: int) -> str:
    from xlsxwriter.utility import xl_rowcol_to_cell

    cell = xl_rowcol_to_cell(r, c)
    q = sheet if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.]*", sheet) else "'" + sheet.replace("'", "''") + "'"
    return f"{q}!{cell}"


def _evaluate(sheets: list[_Sheet], aliases: dict[str, str], only: set[str] | None = None):
    from .formulas import evaluate_detailed

    return evaluate_detailed([(s.name, s.rows) for s in sheets], budget_s=5.0, aliases=aliases, only=only)


def _lo_recalc(src: Path, want: set[tuple[str, int, int]]) -> dict[tuple[str, int, int], Any]:
    """Let LibreOffice compute the formulas our evaluator left out. -> {cell: value}; {} when unavailable or failed."""
    import openpyxl

    from .formulas import ERROR_CODES, ExcelError, round15
    from .util import soffice_bin

    try:
        soffice_bin()
    except ToolError:
        return {}
    work = tmp_dir("recalc")
    try:
        res = libreoffice_convert(src, "xlsx", work / "o", timeout=60, recalc=True)
        wb = openpyxl.load_workbook(str(res), read_only=True, data_only=True)
        try:
            found: dict[tuple[str, int, int], Any] = {}
            by_sheet: dict[str, set[tuple[int, int]]] = {}
            for sheet, r, c in want:
                by_sheet.setdefault(sheet, set()).add((r, c))
            got: list[tuple[tuple[str, int, int], Any]] = []
            for sheet, cells in by_sheet.items():
                if sheet not in wb.sheetnames:
                    continue
                last = max(r for r, _ in cells)
                for r, row in enumerate(wb[sheet].iter_rows(max_row=last + 1, values_only=True)):
                    got += [((sheet, r, c), row[c]) for c in range(len(row)) if (r, c) in cells]
            for key, v in got:
                if isinstance(v, str) and v in ERROR_CODES:
                    found[key] = ExcelError(v)
                elif isinstance(v, (int, float)) and not isinstance(v, bool):
                    found[key] = round15(v) if math.isfinite(v) else ExcelError("#NUM!")
                elif v is not None:
                    found[key] = v
            return found
        finally:
            wb.close()
    except Exception:  # noqa: BLE001 - LibreOffice is a best-effort fallback; the cells stay uncomputed and noted
        return {}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _formula_report(sheets: list[_Sheet], values: dict, failed: dict[tuple[str, int, int], str], notes: list[str],
                    only: set[str] | None = None, file_kind: str = "xlsx"
                    ) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    """-> (up to 25 {cell, formula, value}, total formula count, up to 20 {sheet, cell, formula, error});
    adds notes for errors and uncomputed cells.

    Each sheet's last formula row (usually the totals) comes first, then the rest in row order. The error list holds
    every formula whose stored result is an Excel error (#DIV/0!, #REF!, ...), so a caller can tell the user about a
    broken cell instead of sharing the sheet.
    """
    from xlsxwriter.utility import xl_rowcol_to_cell

    from .formulas import REASON_CYCLE, REASON_VOLATILE, ExcelError, is_formula

    first: list[tuple[str, int, int]] = []
    rest: list[tuple[str, int, int]] = []
    for s in sheets:
        if only is not None and s.name not in only:
            continue
        keys = [(s.name, r, c) for r, row in enumerate(s.rows) for c, v in enumerate(row) if is_formula(v)]
        if keys:
            last = keys[-1][1]
            first += [k for k in keys if k[1] == last]
            rest += [k for k in keys if k[1] != last]
    rows = {s.name: s.rows for s in sheets}

    def label(k: tuple[str, int, int]) -> str:
        return _cell_label(*k)

    def text(k: tuple[str, int, int], n: int = 200) -> str:
        f = rows[k[0]][k[1]][k[2]]
        return f if len(f) <= n else f[:n - 1] + "…"

    report = []
    for k in (first + rest)[:REPORT_FORMULAS]:
        v = values.get(k)
        report.append({"cell": label(k), "formula": text(k),
                       "value": v.code if isinstance(v, ExcelError) else v})
    sheet_no = {s.name: i for i, s in enumerate(sheets)}
    errors = sorted((k for k in first + rest if isinstance(values.get(k), ExcelError)),
                    key=lambda k: (sheet_no[k[0]], k[1], k[2]))
    error_list = [{"sheet": k[0], "cell": xl_rowcol_to_cell(k[1], k[2]), "formula": text(k), "error": values[k].code}
                  for k in errors[:REPORT_ERRORS]]
    for k in errors[:REPORT_NOTES]:
        notes.append(f"{label(k)} {text(k, 80)} gives {values[k].code}")
    if len(errors) > REPORT_NOTES:
        notes.append(f"{len(errors) - REPORT_NOTES} more formulas give errors")
    missing = sorted(k for k in failed if only is None or k[0] in only)
    if file_kind == "csv":
        if missing:
            notes.append(f"{len(missing)} formula{'s' if len(missing) != 1 else ''} could not be computed and "
                         f"{'are' if len(missing) != 1 else 'is'} saved as text")
    else:
        for k in missing[:REPORT_NOTES]:
            if failed[k] == REASON_CYCLE:
                notes.append(f"{label(k)} ({text(k, 80)}) is part of a circular reference, so it has no value")
            elif failed[k] == REASON_VOLATILE and file_kind == "ods":
                notes.append(f"{label(k)} ({text(k, 80)}) changes over time; the file stores its value at creation "
                             "and spreadsheet apps update it on open")
            elif failed[k] == REASON_VOLATILE:
                notes.append(f"{label(k)} ({text(k, 80)}) changes over time; Excel and Numbers compute it on open, "
                             "quick previews show it blank")
            elif file_kind == "ods":
                notes.append(f"{label(k)} ({text(k, 80)}) could not be computed; spreadsheet apps may show an error "
                             "or compute it on open")
            else:
                notes.append(f"{label(k)} ({text(k, 80)}) could not be computed here; Excel and Numbers compute it "
                             "on open, quick previews show it blank")
        if len(missing) > REPORT_NOTES:
            notes.append(f"{len(missing) - REPORT_NOTES} more formulas could not be computed here")
    return report, len(first) + len(rest), error_list


def _write_xlsx(spec: dict[str, Any], out: Path, notes: list[str], file_kind: str = "xlsx") -> dict[str, Any]:
    """xlsx with stored formula results (our evaluator first, LibreOffice for what it cannot compute)."""
    from .formulas import REASON_CYCLE, REASON_VOLATILE

    sheets, aliases = _load_sheets(spec)
    values, failed = _evaluate(sheets, aliases)
    info = _xlsx_write(sheets, out, values)
    retry = {k for k, why in failed.items() if why not in (REASON_CYCLE, REASON_VOLATILE)}
    if retry:
        found = _lo_recalc(out, retry)
        if found:
            values.update(found)
            for k in found:
                failed.pop(k, None)
            info = _xlsx_write(sheets, out, values)
    formulas, total, errors = _formula_report(sheets, values, failed, notes, file_kind=file_kind)
    return {"sheets": [s.name for s in sheets], "sheet_info": info, "formulas": formulas, "formulas_total": total,
            "formula_errors": errors}


def _csv_cell(v: Any) -> Any:
    from .formulas import ExcelError

    if isinstance(v, ExcelError):
        return v.code
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    return v


def create_spreadsheet(spec: dict[str, Any], out: Path, fmt: str | None = None) -> dict[str, Any]:
    fmt = (fmt or out.suffix.lstrip(".") or "xlsx").lower()
    notes: list[str] = []
    out.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "xlsx":
        made = _write_xlsx(spec, out, notes)
        mime = XLSX_MIME
    elif fmt == "ods":
        work = tmp_dir("sheet")
        try:
            tmp = work / (out.stem + ".xlsx")
            # Same values LibreOffice will store: the evaluator first, then its recalculation for anything left.
            made = _write_xlsx(spec, tmp, notes, file_kind="ods")
            # LibreOffice recomputes every formula while converting, so the .ods stores its own results.
            res = libreoffice_convert(tmp, "ods", work / "o", timeout=120, recalc=True)
            shutil.move(str(res), out)
        finally:
            shutil.rmtree(work, ignore_errors=True)
        mime = "application/vnd.oasis.opendocument.spreadsheet"
    elif fmt in ("csv", "tsv"):
        from .formulas import is_formula

        sheets, aliases = _load_sheets(spec, xlsx=False)
        first = sheets[0]
        if len(sheets) > 1:
            notes.append(f"{fmt.upper()} holds one sheet; wrote only '{first.name}'")
        values, failed = _evaluate(sheets, aliases, only={first.name})
        with open(out, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f, delimiter="\t" if fmt == "tsv" else ",")
            for r, row in enumerate(first.rows):
                w.writerow([_csv_cell(values[(first.name, r, c)]) if is_formula(v) and (first.name, r, c) in values
                            else v for c, v in enumerate(row)])
        formulas, total, errors = _formula_report(sheets, values, failed, notes, only={first.name}, file_kind="csv")
        made = {"sheets": [first.name], "sheet_info": [{"name": first.name, "rows": len(first.rows),
                                                        "cols": first.ncols, "charts": 0}],
                "formulas": formulas, "formulas_total": total, "formula_errors": errors}
        mime = "text/csv" if fmt == "csv" else "text/tab-separated-values"
    else:
        raise ToolError("bad_args", "format must be xlsx, ods or csv")
    result: dict[str, Any] = {"ok": True, "path": str(out), "mime": mime, "sheets": made["sheets"],
                              "size": out.stat().st_size, "sheet_info": made["sheet_info"]}
    if made["formulas_total"]:
        result["formulas"] = made["formulas"]
        result["formulas_total"] = made["formulas_total"]
    if made["formula_errors"]:
        result["formula_errors"] = made["formula_errors"]
    if notes:
        result["notes"] = notes
    return result
