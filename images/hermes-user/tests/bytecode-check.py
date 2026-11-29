#!/usr/bin/env python3
"""Every module an instance imports at boot must have bytecode in the image (PYTHONDONTWRITEBYTECODE=1: nothing is
written back, so a missing .pyc is a compile from source on EVERY wake; QA 2026-11-02 found ~400 such modules costing
~2.5 s of the first-reply wake).  Run inside an instance container:

  docker exec -i <container> /opt/hermes/.venv/bin/python -I - < images/hermes-user/tests/bytecode-check.py

Exit 1 and the list of dirs with missing bytecode when any of the trees below has a .py without its cache file."""
import importlib.util
import os
import sys

TREES = {
    "stdlib": ("/usr/local/lib/python3.14", ("site-packages", "/test/", "/tests/", "idle_test")),
    "hermes (upstream, incl. tools)": ("/opt/hermes", (".venv", "node_modules", "/tests/")),
    "sidecar package": ("/opt/hermes-cloud/venv/lib/python3.14/site-packages/hermes_cloud", ()),
    "gateway plugin": ("/opt/hermes-cloud/plugin", ()),
    "memory plugin": ("/opt/hermes-cloud/plugins", ()),
    "boot scripts": ("/opt/hermes-cloud", ("venv", "plugin", "plugins", "skills", "whatsapp-bridge", "shopify-dev-mcp")),
}


def main() -> int:
    bad = 0
    for label, (root, skip) in TREES.items():
        total = missing = 0
        examples: list[str] = []
        for dp, dn, fn in os.walk(root):
            if any(s in dp + "/" for s in skip if "/" in s):
                continue
            dn[:] = [d for d in dn if d not in skip and d != "__pycache__"]
            for f in fn:
                if not f.endswith(".py"):
                    continue
                total += 1
                if label == "boot scripts" and os.path.dirname(os.path.join(dp, f)) != root:
                    continue
                if not os.path.exists(importlib.util.cache_from_source(os.path.join(dp, f))):
                    missing += 1
                    if len(examples) < 3:
                        examples.append(os.path.join(dp, f))
        print(f"{label}: {total - missing}/{total} modules have bytecode" + (f"; missing e.g. {examples}" if missing else ""))
        bad += missing
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
