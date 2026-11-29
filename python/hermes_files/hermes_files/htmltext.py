"""HTML -> readable Markdown-ish text (headings, lists, tables, links), no network."""

from __future__ import annotations

import re

from .util import md_table

_BLOCK = {"p", "div", "section", "article", "header", "footer", "main", "aside", "nav", "blockquote", "pre",
          "figure", "figcaption", "form", "fieldset", "address", "dl", "dt", "dd", "hr", "body", "center"}
_DROP = {"script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed", "head", "meta",
         "link", "button", "select", "input", "textarea"}


def html_to_text(html: str | bytes, max_len: int = 5_000_000) -> tuple[str, str | None]:
    """Returns (text, title)."""
    from bs4 import BeautifulSoup, Comment, NavigableString, Tag

    if isinstance(html, bytes):
        html = html[:max_len]
    else:
        html = html[:max_len]
    try:
        soup = BeautifulSoup(html, "lxml")
    except Exception:
        soup = BeautifulSoup(html, "html.parser")
    title = soup.title.get_text(" ", strip=True)[:300] if soup.title else None
    for c in soup.find_all(string=lambda s: isinstance(s, Comment)):
        c.extract()
    out: list[str] = []

    def walk(node, list_depth: int = 0) -> None:
        for child in node.children:
            if isinstance(child, NavigableString):
                s = re.sub(r"\s+", " ", str(child))
                if s.strip() or (s == " " and out and not out[-1].endswith((" ", "\n"))):
                    out.append(s)
                continue
            if not isinstance(child, Tag):
                continue
            name = (child.name or "").lower()
            if name in _DROP:
                continue
            if re.fullmatch(r"h[1-6]", name):
                out.append("\n\n" + "#" * int(name[1]) + " " + child.get_text(" ", strip=True) + "\n\n")
            elif name in ("ul", "ol"):
                out.append("\n")
                for k, li in enumerate(child.find_all("li", recursive=False)):
                    bullet = f"{k + 1}." if name == "ol" else "-"
                    out.append("\n" + "  " * list_depth + bullet + " ")
                    walk(li, list_depth + 1)
                out.append("\n")
            elif name == "table":
                rows = []
                for tr in child.find_all("tr")[:500]:
                    cells = [c.get_text(" ", strip=True) for c in tr.find_all(["td", "th"])]
                    if cells:
                        rows.append(cells)
                if rows:
                    out.append("\n\n" + md_table(rows) + "\n\n")
            elif name == "br":
                out.append("\n")
            elif name == "img":
                alt = (child.get("alt") or "").strip()
                if alt:
                    out.append(f"[image: {alt}]")
            elif name == "a":
                t = child.get_text(" ", strip=True)
                href = (child.get("href") or "").strip()
                if href and href.startswith(("http://", "https://", "mailto:")) and t and t != href:
                    out.append(f"[{t}]({href})")
                else:
                    out.append(t)
            elif name == "pre":
                out.append("\n\n```\n" + child.get_text() + "\n```\n\n")
            elif name in _BLOCK or name == "li":
                out.append("\n\n" if name != "li" else "\n")
                walk(child, list_depth)
                out.append("\n\n" if name != "li" else "")
            else:
                walk(child, list_depth)

    walk(soup.body or soup)
    text = "".join(out)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n[ \t]+(?=[^\s\-0-9])", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip(), title
