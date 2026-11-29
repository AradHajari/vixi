"""create-document (generic Markdown → PDF/HTML) typesets math like the education PDFs do (native-app retest D1:
a worksheet PDF showed raw $$\\frac{…}$$)."""

from __future__ import annotations

import re

pytest = __import__("pytest")
pytest.importorskip("ziamath")

from hermes_files.create import Doc  # noqa: E402


def test_math_becomes_images_and_code_is_untouched():
    md = ("For $ax^2+bx+c=0$ the solutions are\n\n$$x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$$\n\n"
          "It costs $5 and $10.\n\n`a $x$ b`\n\n```\n$$not math$$\n```\n")
    html = Doc(md, None, None).body_html()
    assert html.count('class="math') == 3          # inline + display image (+ its wrapper class)
    assert 'class="math-display"' in html
    visible = re.sub(r'(alt|src)="[^"]*"', "", html)
    assert "\\frac" not in visible
    assert "$5 and $10" in html                     # prices stay text
    assert "<code>a $x$ b</code>" in html and "$$not math$$" in html
