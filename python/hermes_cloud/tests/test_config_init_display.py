"""config_init turns off upstream's live-only reply advisories (QA 2026-10-29 UX-CHAT-2): the file-mutation footer and
the turn-completion explainer were appended to the streamed reply only, in upstream's words, so live and reloaded
answers differed. Source-level, like test_floors.py (config_init imports Hermes' own yaml editor)."""
import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py"


def test_live_only_advisories_are_managed_off():
    src = SRC.read_text(encoding="utf-8")
    tree = ast.parse(src)
    consts = {t.id: ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
              for t in n.targets if isinstance(t, ast.Name) and t.id == "LIVE_ONLY_ADVISORIES"}
    assert set(consts["LIVE_ONLY_ADVISORIES"]) == {"file_mutation_verifier", "turn_completion_explainer"}
    # Managed (every boot), in the display map, set to False.
    assert 'display = ensure_map(cfg, "display")' in src
    assert "for key in LIVE_ONLY_ADVISORIES:\n        display[key] = False" in src
    assert "LIVE_ONLY_ADVISORIES" in src.split('"""', 2)[1] or "display.*" in src.split('"""', 2)[1]


def test_approval_cards_wait_ten_minutes():
    """QA-012: upstream's approvals.timeout default (5 min) ended a card's wait while the person was still on the way to
    it, and the next tap said "expired". The wait is managed to 10 minutes (the answer timer still answers ordinary cards
    after 20 s; this is how long floored cards and helpers' asks wait for the person)."""
    src = SRC.read_text(encoding="utf-8")
    tree = ast.parse(src)
    consts = {t.id: ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
              for t in n.targets if isinstance(t, ast.Name) and t.id == "APPROVAL_WAIT_S"}
    assert consts["APPROVAL_WAIT_S"] == 600
    assert 'approvals_cfg["timeout"] = APPROVAL_WAIT_S' in src


def test_headed_browser_is_an_opt_in_without_a_user_agent_override():
    """Web-access study: HERMES_CLOUD_BROWSER_HEADED=1 launches a windowed Chrome on a virtual display (benchmarks/web_lib/headed).
    Off by default (the headless shell with its identity args stays the product's cloud browser); when on, no UA override."""
    src = SRC.read_text(encoding="utf-8")
    assert 'if os.environ.get("HERMES_CLOUD_BROWSER_HEADED") == "1":' in src
    on, off = src.split('if os.environ.get("HERMES_CLOUD_BROWSER_HEADED") == "1":', 1)[1].split("    else:", 1)
    assert 'browser_cfg["headed"] = True' in on and "chrome_identity_args" not in on
    assert 'list(CHROMIUM_ARGS) + chrome_identity_args()' in off.split("\n")[1] and "headed" not in off.split("\n\n")[0]
