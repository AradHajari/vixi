"""p53: read_file on an image names the tools that show it (from lane/bench-cu p40 part 2; the `hermes chat --image` part
of that patch is not taken: UNSHIPPED-REVIEW.md, "SKIP").

``read_file`` on a binary image said "Use vision_analyze for images", a tool Vixi used to defer behind tool_search, so the
model went looking for it and fell back to OCR installs (bench P1-image-input-path, docs/benchmarks/screenspot-pro/LOG.md).
It now names file_inspect (always in the request in Vixi: hermes_plugin/eager.py), which shows the image or reads a
document, and vision_analyze for a question about an image. vision_analyze itself is no longer deferred (config_init.py).
"""
from pathlib import Path

from install import edit, must_contain

FILES = "tools/file_tools.py"
BINARY_OLD = '                "Use vision_analyze for images, or terminal to inspect binary files.")'
BINARY_NEW = ('                "Use file_inspect to see an image or read a document (vision_analyze to ask a question "  # Vixi p53\n'
              '                "about an image), or terminal to inspect other binary files.")')


def apply(root: Path) -> list[Path]:
    return [edit(root / FILES, (BINARY_OLD, BINARY_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILES, "Use file_inspect to see an image or read a document", "# Vixi p53")
