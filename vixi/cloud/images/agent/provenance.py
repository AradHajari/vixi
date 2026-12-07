"""Name the Vixi agent image in its provenance marker, at build time (vixi/cloud/images/agent/Dockerfile).

Upstream's Dockerfile bakes ``/etc/hermes/image-provenance.json`` (hermes_cli/image_provenance.py) with its own
image name, ``nousresearch/hermes-agent``, and ``pyproject.toml``'s version, which is ``0.0.0`` in Vixi's tree.
This rewrites two fields of that marker: ``image`` (the image this build is pushed as, ``VIXI_IMAGE``) and
``version`` (the install stamp's release version, which .github/workflows/vixi-images.yml writes). Every other
field, and the marker's read-only mode, stay as upstream wrote them.

    python3 provenance.py [MARKER] [STAMP]
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

MARKER = Path("/etc/hermes/image-provenance.json")
STAMP = Path("/opt/hermes/install-stamp.json")
DEFAULT_IMAGE = "ghcr.io/aradhajari/vixi-agent"
UNSET_VERSION = "0.0.0"


def stamped_version(stamp: dict) -> str | None:
    """The release version the install stamp carries (``baseVersion``, else ``displayVersion``), if any."""
    for key in ("baseVersion", "displayVersion"):
        value = stamp.get(key)
        if isinstance(value, str) and value.strip() and value.strip() != UNSET_VERSION:
            return value.strip()
    return None


def stamp_provenance(marker: Path, stamp: Path, image: str) -> dict:
    """Rewrite ``image`` and ``version`` of the marker in place; returns the new marker."""
    data = json.loads(marker.read_text(encoding="utf-8"))
    data["image"] = image
    stamp_data = json.loads(stamp.read_text(encoding="utf-8")) if stamp.is_file() else {}
    if version := stamped_version(stamp_data):
        data["version"] = version
    mode = marker.stat().st_mode & 0o777
    marker.chmod(0o644)
    marker.write_text(json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8")
    marker.chmod(mode)
    return data


def main(argv: list[str]) -> int:
    marker = Path(argv[0]) if argv else MARKER
    stamp = Path(argv[1]) if len(argv) > 1 else STAMP
    image = os.environ.get("VIXI_IMAGE", "").strip() or DEFAULT_IMAGE
    print(json.dumps(stamp_provenance(marker, stamp, image), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
