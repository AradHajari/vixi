"""Printable study sheets: one self-contained HTML page (no scripts, no remote assets) with print CSS.

Kinds: a flashcard deck (two-column question/answer table, or fold-to-hide answers), a quiz (questions,
then the answer key on its own page when asked), and notes (plain Markdown subset: headings, lists,
bold, italics, inline code, code blocks, paragraphs). Open it in any browser and print, or save as PDF.
"""

from __future__ import annotations

import html
import re
from datetime import date
from typing import Any

CSS = """
@page { size: auto; margin: 16mm 14mm; }
* { box-sizing: border-box; }
body { font: 11pt/1.45 -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: #111;
       max-width: 52rem; margin: 2rem auto; padding: 0 1rem; }
header { border-bottom: 2px solid #111; margin-bottom: 1rem; padding-bottom: .4rem; }
h1 { font-size: 18pt; margin: 0; } .meta { color: #555; font-size: 9pt; }
h2 { font-size: 13pt; margin: 1.2rem 0 .4rem; } h3 { font-size: 11.5pt; margin: 1rem 0 .3rem; }
table { width: 100%; border-collapse: collapse; } td, th { border: 1px solid #999; padding: .45rem .55rem;
       vertical-align: top; text-align: left; } th { background: #eee; }
tr, li.q { break-inside: avoid; } ol.quiz > li { margin: 0 0 .9rem; } ol.choices { list-style: upper-alpha; margin: .3rem 0; }
.lines { border-bottom: 1px solid #bbb; height: 1.6rem; } .key { break-before: page; }
.topic { color: #555; font-size: 9pt; } code { font: 10pt ui-monospace, Menlo, Consolas, monospace; background: #f2f2f2;
       padding: 0 .2rem; } pre { background: #f6f6f6; padding: .6rem; white-space: pre-wrap; }
.fold td:last-child { color: transparent; border-left: 2px dashed #999; } .fold td:last-child::selection { color: #111; }
@media print { body { margin: 0; max-width: none; } a { color: inherit; text-decoration: none; } }
"""


def _e(text: Any) -> str:
    return html.escape(str(text or ""), quote=True)


def page(title: str, body: str, subtitle: str = "") -> str:
    meta = _e(subtitle + (" · " if subtitle else "") + date.today().isoformat())
    return (f'<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>{_e(title)}</title>'
            f'<meta name="viewport" content="width=device-width, initial-scale=1"><style>{CSS}</style></head>'
            f'<body><header><h1>{_e(title)}</h1><div class="meta">{meta}</div></header>{body}</body></html>\n')


def deck_sheet(title: str, cards: list[dict[str, Any]], *, fold: bool = False) -> str:
    rows = "".join(f"<tr><td>{_inline(c['front'])}</td><td>{_inline(c['back'])}</td></tr>" for c in cards)
    cls = ' class="fold"' if fold else ""
    note = "<p class=\"meta\">Fold along the dashed line to hide the answers.</p>" if fold else ""
    return page(title, f"{note}<table{cls}><thead><tr><th>Question</th><th>Answer</th></tr></thead>"
                       f"<tbody>{rows}</tbody></table>", f"{len(cards)} cards")


def quiz_sheet(title: str, questions: list[dict[str, Any]], *, answer_key: bool = True) -> str:
    items = []
    for q in questions:
        topic = f'<div class="topic">{_e(q["topic"])}</div>' if q.get("topic") else ""
        body = f'{topic}<div>{_inline(q["prompt"])}</div>'
        if q["kind"] in ("mcq", "multi"):
            hint = " <em>(choose all that apply)</em>" if q["kind"] == "multi" else ""
            body += hint + '<ol class="choices">' + "".join(f"<li>{_inline(c)}</li>" for c in q["choices"]) + "</ol>"
        elif q["kind"] == "truefalse":
            body += "<div>True &nbsp;/&nbsp; False</div>"
        else:
            body += '<div class="lines"></div>' * (4 if q["kind"] == "short" else 1)
        items.append(f'<li class="q">{body}</li>')
    out = f'<ol class="quiz">{"".join(items)}</ol>'
    if answer_key:
        keys = []
        for q in questions:
            if q["kind"] in ("mcq", "multi"):
                ans = ", ".join(chr(65 + i) for i in q["answer"])
            elif q["kind"] == "truefalse":
                ans = "True" if q["answer"] else "False"
            elif q["kind"] == "numeric":
                ans = f"{q['answer']:g} {q.get('unit') or ''}".strip()
            elif q["kind"] == "fill":
                ans = " / ".join(q["answer"])
            else:
                ans = q["answer"]
            expl = f" — {_inline(q['explanation'])}" if q.get("explanation") else ""
            keys.append(f"<li><strong>{_inline(ans)}</strong>{expl}</li>")
        out += f'<section class="key"><h2>Answer key</h2><ol>{"".join(keys)}</ol></section>'
    return page(title, out, f"{len(questions)} questions")


def notes_sheet(title: str, markdown: str) -> str:
    return page(title, markdown_html(markdown))


def _inline(text: Any) -> str:
    out = _e(text)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<![*\w])\*([^*\n]+)\*(?![*\w])", r"<em>\1</em>", out)
    return out.replace("\n", "<br>")


def markdown_html(markdown: str) -> str:
    out: list[str] = []
    lines = str(markdown or "").replace("\r\n", "\n").split("\n")
    i, para, lst = 0, [], None

    def flush_para():
        if para:
            out.append(f"<p>{_inline(' '.join(para))}</p>")
            para.clear()

    def close_list():
        nonlocal lst
        if lst:
            out.append(f"</{lst}>")
            lst = None

    while i < len(lines):
        line = lines[i]
        if line.startswith("```"):
            flush_para(); close_list()
            block = []
            i += 1
            while i < len(lines) and not lines[i].startswith("```"):
                block.append(lines[i]); i += 1
            out.append(f"<pre><code>{_e(chr(10).join(block))}</code></pre>")
        elif m := re.match(r"^(#{1,3})\s+(.*)", line):
            flush_para(); close_list()
            level = len(m.group(1)) + 1   # the page title is the h1
            out.append(f"<h{level}>{_inline(m.group(2))}</h{level}>")
        elif m := re.match(r"^\s*([-*]|\d+[.)])\s+(.*)", line):
            flush_para()
            kind = "ol" if m.group(1)[0].isdigit() else "ul"
            if lst != kind:
                close_list(); out.append(f"<{kind}>"); lst = kind
            out.append(f"<li>{_inline(m.group(2))}</li>")
        elif not line.strip():
            flush_para(); close_list()
        else:
            close_list(); para.append(line.strip())
        i += 1
    flush_para(); close_list()
    return "".join(out)
