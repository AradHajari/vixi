"""Write the electron-updater feed (stable*.yml) for one released installer, as electron-builder does.

    python3 -I vixi/desktop/update-test/feed.py <installer> <version> <out.yml>

For update tests that serve a release's installer from a local feed, and for adding the feed to a
release whose build predates it (0.23.7 and older shipped none).
"""

import base64
import datetime
import hashlib
import pathlib
import sys


def main() -> None:
    installer, version, out = pathlib.Path(sys.argv[1]), sys.argv[2], pathlib.Path(sys.argv[3])
    digest = hashlib.sha512()
    with installer.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    sha512 = base64.b64encode(digest.digest()).decode()
    size = installer.stat().st_size
    released = datetime.datetime.fromtimestamp(installer.stat().st_mtime, datetime.UTC)
    out.write_text(
        f"version: {version}\n"
        "files:\n"
        f"  - url: {installer.name}\n"
        f"    sha512: {sha512}\n"
        f"    size: {size}\n"
        f"path: {installer.name}\n"
        f"sha512: {sha512}\n"
        f"releaseDate: '{released.strftime('%Y-%m-%dT%H:%M:%S.000Z')}'\n",
        encoding="utf-8",
    )
    print(out.read_text(encoding="utf-8"), end="")


if __name__ == "__main__":
    main()
