"""One interpreter for the two boot steps that need Python (each extra Python start costs ~0.9 s under gVisor):
config_init (fatal on failure: no config, no gateway) then skills_sync (a failure keeps the existing skills)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ablation  # noqa: E402
import config_init  # noqa: E402
import skills_sync  # noqa: E402

if config_init.main() != 0:
    print("[vixi] config_init.py failed", file=sys.stderr)
    raise SystemExit(1)
import approval_config  # noqa: E402

if not approval_config.pin_boot():
    print("[vixi] approvals not pinned in the managed layer (no descriptor)", file=sys.stderr)
try:
    if ablation.NO_SKILLS in ablation.active():   # benchmark ablation: no capability tree is shipped into the volume
        print("[vixi] ablation no-skills: skills_sync skipped", file=sys.stderr)
    else:
        skills_sync.main(["skills_sync.py"])
except Exception as exc:  # noqa: BLE001
    print(f"[vixi] Warning: skills_sync failed ({exc}); continuing with the existing skills", file=sys.stderr)
