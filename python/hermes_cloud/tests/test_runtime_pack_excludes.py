"""The Mac/Windows runtime pack must ship upstream's plugins/web (web_search, web_extract). An unanchored
`--exclude web` in the rsync dropped plugins/web and skills/web: from 2026-11-21 the owner's Mac had no web tools
(`Could not import tool module tools.web_tools: No module named 'plugins.web'`), so the model fell back to scraping
search pages in the terminal and filling the gaps."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def test_pack_rsync_excludes_are_anchored():
    for name in ("build.sh", "build-windows.sh"):
        text = (ROOT / "scripts" / "runtime-pack" / name).read_text()
        line = next(l for l in text.splitlines() if "rsync -a --exclude .git" in l and "optional-skills" in (l + text.split(l)[1][:200]))
        for d in ("web", "apps", "website", "docs", "ui-tui"):
            assert f"--exclude /{d} " in line + " ", f"{name}: --exclude {d} must be anchored (/{d})"
            assert not re.search(rf"--exclude {d}(\s|$)", line), f"{name}: unanchored --exclude {d}"
