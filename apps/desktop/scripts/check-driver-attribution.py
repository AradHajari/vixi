"""Release guard (build-mac-release.sh): computer use must ask for Accessibility / Screen Recording once, as "Vixi AI Computer Use".

macOS lists whichever process it holds responsible. cua-driver run outside embedded mode re-execs itself with responsibility
disclaimed and becomes its own identity ("cua-driver", the vendor's signature): a second entry and a second prompt. Fails (exit 1)
when any driver process the node starts on macOS would not be embedded, when the frozen node would start the driver while not
running as the helper, when the helper launcher does not force embedded mode on its children, or when the app itself launches the
driver.
    check-driver-attribution.py <repo root> <VixiHelper binary>
"""
import asyncio
import plistlib
import re
import sys
import tempfile
from pathlib import Path

root, helper_bin = Path(sys.argv[1]), Path(sys.argv[2])
sys.path.insert(0, str(root / "python/hermes_node/src"))
sys.platform = "darwin"     # the macOS branches, whatever this runs on

from hermes_node.tools.computer import driver as d  # noqa: E402

bad: list[str] = []
helper_id = plistlib.loads((root / "apps/macos/Resources-Helper-Info.plist").read_bytes())["CFBundleIdentifier"]
if d.HOST_BUNDLE_ID != helper_id:
    bad.append(f"node names host {d.HOST_BUNDLE_ID}, the helper app is {helper_id}")
data = helper_bin.read_bytes()
if b"CUA_DRIVER_EMBEDDED" not in data or b"CUA_DRIVER_HOST_BUNDLE_ID" not in data:
    bad.append("VixiHelper does not force embedded mode on the programs it starts")

# Every process the node starts from the driver binary: the daemon, per-call CLI runs and the stdio links.
spawned: list[tuple[list[str], dict]] = []


class Stop(Exception):
    pass


async def fake_exec(*argv, **kw):
    spawned.append(([str(a) for a in argv], kw.get("env") or {}))
    raise Stop


async def run() -> None:
    d.asyncio.create_subprocess_exec = fake_exec
    tmp = Path(tempfile.mkdtemp())
    drv = d.LocalDriver(Path("/x/cua-driver"), tmp / "cua.sock")

    async def no_stale() -> None:
        return None
    drv._kill_stale = no_stale
    for step in (lambda: drv.start(tmp / "m.yaml"), lambda: drv._run(["permissions", "status"], 1.0, daemon=False)):
        try:
            await step()
        except Stop:
            pass
    spawned.append((drv._argv(), d._driver_env()))


asyncio.run(run())
for argv, env in spawned:
    if argv[0] != "/x/cua-driver":
        continue
    if env.get("CUA_DRIVER_EMBEDDED") != "1" or env.get("CUA_DRIVER_HOST_BUNDLE_ID") != helper_id:
        bad.append(f"not embedded (env): {' '.join(argv[:3])}")
    if argv[1] in ("serve", "mcp") and "--embedded" not in argv:
        bad.append(f"not embedded (flag): {' '.join(argv[:3])}")
if not any(a[1] == "serve" for a, _ in spawned):
    bad.append("could not see how the daemon is started")

sys.frozen = True
if not d.helper_host_problem("/Applications/Vixi AI.app/Contents/MacOS/vixi-ai"):
    bad.append("the release node would start the driver under Vixi AI itself")
if not d.helper_host_problem("/bin/zsh"):
    bad.append("the release node would start the driver from a terminal")

# The app never runs the driver itself (it only unpacks it); everything goes through the helper's node.
for f in (root / "apps/desktop/src-tauri/src").glob("*.rs"):
    for n, line in enumerate(f.read_text().splitlines(), 1):
        if re.search(r"Command::new\([^)]*(driver|cua)", line, re.I):
            bad.append(f"{f.name}:{n} launches the driver outside the helper")

if bad:
    print("driver attribution check FAILED:\n  " + "\n  ".join(bad), file=sys.stderr)
    sys.exit(1)
print(f"driver attribution: every driver process runs embedded in {helper_id}")
