"""LaTeX math → inline SVG for WeasyPrint, and Markdown-with-math → HTML.

Renderer chain, all offline:
1. ziamath (pure Python MathML layout with the bundled STIX Two Math font): fractions, integrals, sums, roots,
   matrices (pmatrix/bmatrix/vmatrix), cases, accents, \\text, \\mathbb …
2. matplotlib mathtext (a TeX subset) when ziamath can't lay the formula out.
3. The TeX source in a monospace box, so nothing is ever silently lost.

Neither renderer knows mhchem, so ``\\ce{…}`` / ``\\pu{…}`` are first expanded to plain TeX (``chem.py``: formulas,
charges, states, arrows); a bare ``\\ce{…}`` outside ``$…$`` in Markdown is typeset too.

Each formula becomes ``<img src="data:image/svg+xml;base64,…">`` sized in px with ``vertical-align`` set to the
formula's depth, so inline math sits on the text baseline.
"""
from __future__ import annotations

import base64
import html
import io
import re
from functools import lru_cache
from typing import Any

from . import chem

INLINE_PX = 15.0   # matches the 11pt body text (1pt = 4/3 px)
DISPLAY_PX = 17.0
MAX_TEX = 4000


@lru_cache(maxsize=2048)
def tex_to_svg(tex: str, display: bool = False, size: float | None = None) -> tuple[str, float, float, float, str] | None:
    """(svg, width_px, height_px, descent_px, renderer) or None when no renderer can typeset ``tex``."""
    tex = tex.strip()
    if chem.has_macro(tex):
        try:
            tex = chem.expand(tex)
        except Exception:  # noqa: BLE001 - an unreadable \ce falls through to the renderers / monospace
            pass
    if not tex or len(tex) > MAX_TEX:
        return None
    size = size or (DISPLAY_PX if display else INLINE_PX)
    for fn in (_ziamath, _mathtext):
        try:
            out = fn(tex, display, size)
        except Exception:  # noqa: BLE001 - renderer-specific parse/layout errors: try the next one
            out = None
        if out:
            return out
    return None


def _ziamath(tex: str, display: bool, size: float):
    import ziamath as zm

    m = zm.Latex(tex, size=size, inline=not display)
    # latex2mathml keeps an unknown command as a literal identifier ("<mi>\foobar</mi>") instead of raising
    if re.search(r"<m[io][^>]*>\\[A-Za-z]", m.mathmlstr()):
        return None
    svg = m.svg()
    w = float(re.search(r'width="([\d.]+)"', svg).group(1))
    h = float(re.search(r'height="([\d.]+)"', svg).group(1))
    vb = [float(x) for x in re.search(r'viewBox="([^"]+)"', svg).group(1).split()]
    descent = max(0.0, h + vb[1])  # viewBox y-origin is the baseline
    return svg, w, h, descent, "ziamath"


def _mathtext(tex: str, display: bool, size: float):
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib.font_manager import FontProperties
    from matplotlib.mathtext import MathTextParser, math_to_image

    body = f"${tex}$"
    prop = FontProperties(size=size * 0.75, math_fontfamily="stix")
    w, h, d = MathTextParser("path").parse(body, dpi=72, prop=prop)[:3]
    buf = io.BytesIO()
    math_to_image(body, buf, prop=prop, dpi=72, format="svg")
    svg = buf.getvalue().decode("utf-8")
    svg = svg[svg.index("<svg"):]
    k = 4 / 3  # pt -> px
    return svg, float(w) * k, float(h) * k, float(d) * k, "mathtext"


def math_html(tex: str, display: bool = False) -> str:
    r = tex_to_svg(tex, display)
    if r is None:
        cls = "tex-fallback display" if display else "tex-fallback"
        return f'<code class="{cls}" title="formula">{html.escape(tex)}</code>'
    svg, w, h, d, renderer = r
    uri = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")
    alt = html.escape(tex, quote=True)
    style = f"width:{w:.2f}px;height:{h:.2f}px;vertical-align:-{d:.2f}px"
    img = f'<img class="math {renderer}" alt="{alt}" src="{uri}" style="{style}">'
    return f'<div class="math-display">{img}</div>' if display else img


# ---------------------------------------------------------------------- markdown + math
_FENCE_RE = re.compile(r"(^|\n)(?P<f>```+|~~~+)(?P<info>[^\n]*)\n(?P<body>.*?)\n(?P=f)[ \t]*(?=\n|$)", re.S)
_INLINE_CODE_RE = re.compile(r"(`+)(.+?)\1", re.S)
_DISPLAY_RE = re.compile(r"\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\begin\{(equation\*?|align\*?|gather\*?)\}(.+?)\\end\{\3\}", re.S)
# Pandoc's rule: $x$ needs a non-space right after the opening $ and right before the closing one, and the closing
# $ must not be followed by a digit (so "costs $5 and $10" stays text).
_INLINE_RE = re.compile(r"(?<![\\$\w])\$(?=[^\s$])((?:[^$\\]|\\.)+?)(?<=\S)\$(?!\d)|\\\((.+?)\\\)", re.S)
_EDU_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:tavix-(?:quiz|deck|notes|test|plan|set|assignment)):[0-9a-fA-F-]{36}\)")


def _env_to_display(env: str, body: str) -> str:
    if env.startswith("align"):
        return r"\begin{aligned}" + body + r"\end{aligned}"
    if env.startswith("gather"):
        return r"\begin{gathered}" + body + r"\end{gathered}"
    return body


def markdown_to_html(md: str, *, visual_renderer=None) -> str:
    """Markdown → HTML with math typeset. ```graph and ```chart fences are drawn with
    ``visual_renderer(lang, body) -> html`` when given; other fences stay code. ``[label](tavix-quiz:…)`` study links print as their label."""
    import markdown as mdlib

    slots: dict[str, str] = {}

    def slot(html_text: str) -> str:
        key = f"MATHSLOT{len(slots)}X"
        slots[key] = html_text
        return key

    def fence(m: re.Match) -> str:
        info, body = m.group("info").strip(), m.group("body")
        lang = info.split()[0].lower() if info else ""
        if lang in ("graph", "chart") and visual_renderer is not None:
            try:
                return m.group(1) + "\n" + slot(visual_renderer(lang, body)) + "\n"
            except Exception as e:  # noqa: BLE001 - a bad graph or chart prints as its code + the error
                what = "Chart" if lang == "chart" else "Graph"
                return m.group(1) + "\n" + slot(f'<pre class="code"><code>{html.escape(body)}</code></pre>'
                                                f'<p class="note">{what} not drawn: {html.escape(str(e))}</p>') + "\n"
        if lang in ("math", "latex", "tex"):
            return m.group(1) + "\n" + slot(math_html(body, display=True)) + "\n"
        return m.group(1) + "\n" + slot(f'<pre class="code"><code>{html.escape(body)}</code></pre>') + "\n"

    text = _FENCE_RE.sub(fence, md.replace("\r\n", "\n"))
    text = _INLINE_CODE_RE.sub(lambda m: slot(f"<code>{html.escape(m.group(2))}</code>"), text)

    def display(m: re.Match) -> str:
        if m.group(4) is not None:
            tex = _env_to_display(m.group(3), m.group(4))
        else:
            tex = m.group(1) if m.group(1) is not None else m.group(2)
        return "\n\n" + slot(math_html(tex, display=True)) + "\n\n"

    text = _DISPLAY_RE.sub(display, text)
    text = _INLINE_RE.sub(lambda m: slot(math_html(m.group(1) if m.group(1) is not None else m.group(2))), text)
    for name in ("ce", "pu"):  # chemistry written without $…$
        pos = 0
        while (found := chem.find_macro(text, name, pos)) is not None:
            s0, e0, _ = found
            key = slot(math_html(text[s0:e0]))
            text = text[:s0] + key + text[e0:]
            pos = s0 + len(key)
    text = _EDU_LINK_RE.sub(lambda m: f"**{m.group(1)}**", text)
    text = text.replace("\\$", "&#36;")
    out = mdlib.markdown(text, extensions=["tables", "sane_lists", "nl2br"], output_format="html")
    # Display slots alone in a paragraph: unwrap so the <div> is not inside a <p>.
    for key, val in slots.items():
        out = out.replace(f"<p>{key}</p>", val).replace(key, val)
    return out


def protect_math(md: str) -> tuple[str, dict[str, str]]:
    """For generic Markdown → HTML (create-document): typeset every ``$…$`` / ``$$…$$`` / ``\\(…\\)`` / ```math`` block into
    a slot key and return ``(text, slots)``. Code fences and inline code are left exactly as written. Run the Markdown
    converter on ``text``, then ``restore_math(html, slots)``."""
    slots: dict[str, str] = {}
    masks: dict[str, str] = {}

    def key(d: dict[str, str], prefix: str, val: str) -> str:
        k = f"{prefix}{len(d)}X"
        d[k] = val
        return k

    def fence(m: re.Match) -> str:
        info = m.group("info").strip()
        lang = info.split()[0].lower() if info else ""
        if lang in ("math", "latex", "tex"):
            return m.group(1) + "\n" + key(slots, "MATHSLOT", math_html(m.group("body"), display=True)) + "\n"
        return m.group(1) + key(masks, "CODEMASK", m.group(0)[len(m.group(1)):])

    text = _FENCE_RE.sub(fence, md.replace("\r\n", "\n"))
    text = _INLINE_CODE_RE.sub(lambda m: key(masks, "CODEMASK", m.group(0)), text)

    def display(m: re.Match) -> str:
        tex = _env_to_display(m.group(3), m.group(4)) if m.group(4) is not None else (m.group(1) if m.group(1) is not None else m.group(2))
        return "\n\n" + key(slots, "MATHSLOT", math_html(tex, display=True)) + "\n\n"

    text = _DISPLAY_RE.sub(display, text)
    text = _INLINE_RE.sub(lambda m: key(slots, "MATHSLOT", math_html(m.group(1) if m.group(1) is not None else m.group(2))), text)
    for k, v in masks.items():
        text = text.replace(k, v)
    return text, slots


def restore_math(out: str, slots: dict[str, str]) -> str:
    for k, v in slots.items():
        out = out.replace(f"<p>{k}</p>", v).replace(k, v)
    return out


def inline_md(md: str) -> str:
    """Short Markdown (a choice, a card side) → inline HTML without the wrapping <p>."""
    out = markdown_to_html(md or "").strip()
    m = re.fullmatch(r"<p>(.*)</p>", out, re.S)
    return m.group(1) if m and "<p>" not in m.group(1) else out


def renderer_stats(md: str) -> dict[str, Any]:
    """Which renderer handled each formula (for tests and notes)."""
    found = [m.group(1) or m.group(2) or "" for m in _DISPLAY_RE.finditer(md)] + \
            [m.group(1) or m.group(2) or "" for m in _INLINE_RE.finditer(md)]
    stats: dict[str, int] = {"ziamath": 0, "mathtext": 0, "fallback": 0}
    for tex in found:
        r = tex_to_svg(tex)
        stats[r[4] if r else "fallback"] += 1
    return stats
