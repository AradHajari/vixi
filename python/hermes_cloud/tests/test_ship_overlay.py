"""Deploy guard (native retest C1): the user-image overlay must refresh the plugin copy the gateway loads
(/opt/hermes-cloud/plugin, copied into the data dir at boot), not only the hermes_cloud package. Before this, every
approval-floor fix lived in the repo but not on any instance (the live hook returned None for a curl upload)."""
import json
import os
import re
import subprocess
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def test_overlay_carries_the_plugin_and_hermes_files():
    src = (ROOT / "scripts" / "ship_overlay.py").read_text()
    assert 'PLUGIN_DIR = "opt/hermes-cloud/plugin"' in src
    assert "hermes_plugin" in src and 'f.endswith(".py") or f == "plugin.yaml"' in src
    assert 'FILES_SITE' not in src and '010-vixi' in src  # hermes_files runs as the per-worker service now


def test_dockerfile_plugin_copy_matches_the_overlay():
    dockerfile = (ROOT / "images" / "hermes-user" / "Dockerfile").read_text()
    assert "/opt/hermes-cloud/plugin/" in dockerfile  # the path the overlay must keep in sync
    assert "venv/lib/python3.14/site-packages" in (ROOT / "scripts" / "ship_overlay.py").read_text()  # sidecar venv interpreter


def test_ship_fingerprints_python_code_into_the_overlay_part():
    ship = (ROOT / "scripts" / "ship").read_text()
    # hermes_files is its own image: fingerprinted under [files], not the user overlay
    assert '[user]="python/hermes_cloud images/hermes-user/rootfs"' in ship
    assert '[files]="python/hermes_files images/hermes-files"' in ship
    assert 'BUILD_TAG2=current build files hermes-files' in ship


def test_overlay_layer_executable_modes_and_skills_manifest(tmp_path):
    """INF-01 + AGT-01: overlay tar enforces 0755 on cont-init, s6 run/finish, and usr/local/bin/*,
    and ships precomputed opt/hermes-cloud/skills-manifest.json."""
    out = tmp_path / "layer.tar"
    env = {**os.environ, "SHIP_REPO": str(ROOT)}
    r = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "ship_overlay.py"), "--layer-out", str(out), "--allow-no-pyc"],
        env=env, capture_output=True, text=True, cwd=ROOT,
    )
    assert r.returncode == 0, r.stdout + r.stderr
    with tarfile.open(out, "r") as tf:
        names = set(tf.getnames())
        required_exec = [
            "etc/cont-init.d/010-vixi",
            "etc/s6-overlay/s6-rc.d/gateway/run",
            "etc/s6-overlay/s6-rc.d/gateway/finish",
            "etc/s6-overlay/s6-rc.d/hermes-cloud-agent/run",
            "etc/s6-overlay/s6-rc.d/hermes-cloud-agent/finish",
        ]
        bin_entries = [m.name for m in tf.getmembers() if m.isfile() and m.name.startswith("usr/local/bin/")]
        assert "usr/local/bin/hermes-backup" in bin_entries
        assert "usr/local/bin/hermes-restore" in bin_entries
        for name in required_exec + bin_entries:
            m = tf.getmember(name)
            assert m.mode & 0o111 == 0o111, f"{name} mode={oct(m.mode)}"
            assert m.mode == 0o755, f"{name} expected 0o755, got {oct(m.mode)}"
        assert "opt/hermes-cloud/skills-manifest.json" in names
        manifest = json.loads(tf.extractfile("opt/hermes-cloud/skills-manifest.json").read().decode("utf-8"))
        assert isinstance(manifest.get("tree_sha256"), str) and len(manifest["tree_sha256"]) == 64
        assert isinstance(manifest.get("files"), dict) and len(manifest["files"]) > 0


def test_overlay_fails_closed_without_python314_unless_allowed(tmp_path):
    """AGT-03: ship_overlay.py must fail closed when python3.14 bytecode compiler is missing unless --allow-no-pyc."""
    out = tmp_path / "nop.tar"
    env = {**os.environ, "SHIP_REPO": str(ROOT), "SHIP_PYC_PYTHON": "/nonexistent/python3.14"}
    r = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "ship_overlay.py"), "--layer-out", str(out)],
        env=env, capture_output=True, text=True, cwd=ROOT,
    )
    assert r.returncode != 0
    assert not out.exists()
    r2 = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "ship_overlay.py"), "--layer-out", str(out), "--allow-no-pyc"],
        env=env, capture_output=True, text=True, cwd=ROOT,
    )
    assert r2.returncode == 0, r2.stdout + r2.stderr
    assert out.is_file()


def _logged_in(home):
    """The registry login is already done in this HOME, so ship never reads the real Keychain (hermetic under any user)."""
    reg = re.search(r"^R=(\S+?);", (ROOT / "scripts" / "ship").read_text(), re.M).group(1)
    (home / ".docker").mkdir()
    (home / ".docker" / "config.json").write_text('{"auths": {"%s": {}}}' % reg)


def test_ship_files_builds_and_swaps_the_sidecar(tmp_path):
    """Runs `ship files` against stubbed ssh/rsync/docker: the image is built on the build host, then the worker swaps to its digest."""
    bin_dir, home, log = tmp_path / "bin", tmp_path / "home", tmp_path / "calls.log"
    bin_dir.mkdir(); home.mkdir()
    _logged_in(home)
    for c in ("ssh", "rsync", "docker"):
        f = bin_dir / c
        f.write_text(f'#!/bin/sh\necho "{c} $*" >> {log}\n'
                     'case "$*" in *"container inspect"*) exit 1;; *RepoDigests*) echo "reg/hermes-files@sha256:abc";; esac\nexit 0\n')
        f.chmod(0o755)
    env = {**os.environ, "HOME": str(home), "PATH": f"{bin_dir}:{os.environ['PATH']}", "SHIP_REPO": str(ROOT)}
    run = lambda *a: subprocess.run([str(ROOT / "scripts" / "ship"), *a], env=env, capture_output=True, text=True, cwd=ROOT)
    assert run("--mark-shipped").returncode == 0
    r = run("files")
    assert r.returncode == 0, r.stdout + r.stderr
    calls = log.read_text()
    assert "-f images/hermes-files/Dockerfile" in calls and "hermes-files:current" in calls  # built + pushed
    assert "--context worker1 run -d --name hermes-files" in calls  # swapped on the worker
    assert "hermes-user" not in calls  # the user overlay is not touched by a files-only ship


_PUSHED_SHA = re.compile(r"ship_overlay\.py (?:--\S+ \S+ )*--tags sha-")  # any flags (--base ...) before --tags


def _stubbed_ship(tmp_path, *, control_commit):
    """A `ship` runner with stubbed ssh/rsync/docker/python3/curl that logs every call in order. curl answers /healthz with 200 and
    /version with control_commit (None = the commit this ship tagged, i.e. the control rollout finished)."""
    bin_dir, home, log = tmp_path / "bin", tmp_path / "home", tmp_path / "calls.log"
    bin_dir.mkdir(); home.mkdir()
    _logged_in(home)
    for c in ("ssh", "rsync", "docker", "python3"):
        f = bin_dir / c
        f.write_text(f'#!/bin/sh\necho "{c} $*" >> {log}\nexit 0\n'); f.chmod(0o755)
    # `ship` passes other flags (e.g. --base) before --tags, so match the sha tag anywhere on a ship_overlay.py line.
    last_tag = f"grep 'ship_overlay.py .*--tags sha-' {log} | grep -o -- '--tags sha-[^ ]*' | tail -1 | sed 's/.*--tags sha-//'"
    version = f'echo "{{\\"service\\":\\"control\\",\\"commit\\":\\"$({last_tag})\\"}}"' if control_commit is None \
        else f'echo \'{{"service":"control","commit":"{control_commit}"}}\''
    curl = bin_dir / "curl"
    curl.write_text(f'#!/bin/sh\necho "curl $*" >> {log}\n'
                    'case "$*" in *"%{http_code}"*) echo 200; exit 0;; esac\n'
                    f'case "$*" in */version*) {version};; *) echo \'{{"ok":true}}\';; esac\nexit 0\n'); curl.chmod(0o755)
    env = {**os.environ, "HOME": str(home), "PATH": f"{bin_dir}:{os.environ['PATH']}", "SHIP_REPO": str(ROOT),
           "SHIP_ROLLOUT_TRIES": "2", "SHIP_POLL_SLEEP": "0",
           # the stubbed ssh can't answer the box host-files gate (install-host.sh --check); this test is about rollout order
           "SHIP_ALLOW_UNVERIFIED": "1"}
    run = lambda *a: subprocess.run([str(ROOT / "scripts" / "ship"), *a], env=env, capture_output=True, text=True, cwd=ROOT)
    assert run("--mark-shipped").returncode == 0
    return run, log


def test_ship_releases_the_user_image_only_after_control_is_rolled_out(tmp_path):
    """Recheck F3-ship-order: `ship control user` used to move hermes-user:staging at ~28 s and deploy control ~2 minutes later, so a freshly
    woken instance could talk to the old control (payments v2: no `reference` -> 400). Now the image is pushed under its sha tag only, control
    deploys and must report the ship's sha on /version, and only then is :staging moved and the idle instances recycled."""
    run, log = _stubbed_ship(tmp_path, control_commit=None)
    r = run("--staging", "control", "user")
    assert r.returncode == 0, r.stdout + r.stderr
    calls = log.read_text().splitlines()
    idx = lambda needle: next(i for i, c in enumerate(calls) if needle in c)
    built = next(i for i, c in enumerate(calls) if _PUSHED_SHA.search(c))
    assert "staging" not in calls[built] and "latest" not in calls[built]  # pushed, not live
    deployed = idx("dokploy.py deploy control staging")
    polled = next(i for i, c in enumerate(calls) if "/version" in c)
    released = idx("ship_overlay.py --retag sha-")
    assert "--tags staging" in calls[released] and "latest" not in calls[released]  # --staging never touches :latest
    recycled = idx("recycle-stale.py staging")
    assert built < deployed < polled < released < recycled
    assert "user image live: staging" in r.stdout


def test_ship_does_not_release_the_user_image_when_control_never_reports_the_new_build(tmp_path):
    run, log = _stubbed_ship(tmp_path, control_commit="0000000")
    r = run("--staging", "control", "user")
    assert r.returncode != 0
    calls = log.read_text()
    assert _PUSHED_SHA.search(calls)  # the image was pushed under its sha tag ...
    assert "--retag" not in calls and "recycle-stale" not in calls  # ... but never made live
    assert "NOT released" in r.stdout


def test_ship_user_only_releases_straight_away(tmp_path):
    run, log = _stubbed_ship(tmp_path, control_commit="0000000")  # control is not part of this ship: its version is irrelevant
    r = run("--staging", "user")
    assert r.returncode == 0, r.stdout + r.stderr
    calls = log.read_text()
    assert "/version" not in calls and "--retag sha-" in calls and "recycle-stale.py staging" in calls


def test_ship_stamps_the_commit_on_every_service_whose_version_reports_it():
    """Prod QA (6d83105): edge /version said commit "unknown" while control named it: only control got GIT_SHA."""
    ship = (ROOT / "scripts" / "ship").read_text()
    for svc, img in (("control", "hermes-control"), ("edge", "hermes-edge")):
        assert "ARG GIT_SHA" in (ROOT / "services" / svc / "Dockerfile").read_text(), svc
        builds = re.findall(rf"build {svc} {img} services/{svc}/Dockerfile ([^|&\n]*)", ship)
        assert len(builds) == 2 and all('--build-arg "GIT_SHA=$SHA"' in b for b in builds), (svc, builds)
