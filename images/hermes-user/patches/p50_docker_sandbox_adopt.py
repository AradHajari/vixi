"""Docker sandbox lifecycle: adopt a pinned container, adopt a late ``docker run`` instead of multiplying, short errors.

Seen on a saturated daemon (benchmarks round 3, 2026-11-20): ``docker run -d`` hit the client's 120 s timeout while the
daemon still created the container; ``_docker_run`` then tried a 10 s ``rm -f`` that also timed out (that exception
replaced the real one), and the next tool call retried under a fresh ``hermes-<uuid>`` name -> 8 containers per session,
edits spread over them, and after a failed recovery every later call died on ``assert self._container_id, "Container
not started"``. Each failure also showed the user (and the model) the whole ~8 KB ``docker run`` argv.

Seams (``terminal_backends/docker.py``, ``hermes_cli/config.py``):
- ``terminal.docker_container_name`` (env ``TERMINAL_DOCKER_CONTAINER_NAME``): when set, the environment adopts the
  existing container of that name (``docker start`` if stopped) instead of creating one; when it does not exist, the
  environment creates it under that exact name. Recovery re-adopts the same name. Lets an owner (an IDE, a benchmark
  harness, a pre-warmed pool) hand the agent one specific sandbox.
- ``_docker_run`` on a failed/timed-out ``docker run``: inspect the container by name and adopt it if it is running (the
  daemon finished after the client gave up); otherwise ``rm -f`` it with a 60 s bound whose own failure never masks the
  original error. The re-raised error carries a one-line argv (``docker run --name <n> ... <image>``).
- ``cleanup`` / ``stop_idle`` / a failed start never stop or remove a pinned container (a session teardown removed the
  harness's sandbox mid-attempt in the first R4-1 wiring run); the owner does.
- ``_run_bash`` with no container (a failed start or recovery left ``_container_id`` None): try one recovery, then
  raise a one-line error instead of ``AssertionError: Container not started`` forever.
- The cgroup-limit probe (``docker run --rm ... sleep 0``, re-run on every env init until it gives a definitive answer)
  is skipped for a pinned sandbox (the owner created it with its own limits), and a probe that times out is named and
  removed: a client timeout left it ``Created`` forever, 2+ leaked probe containers per agent session.
"""
from pathlib import Path

from install import edit, must_contain

DOCKER = "terminal_backends/docker.py"  # was tools/environments/docker.py
CONFIG = "hermes_cli/config.py"

HELPERS_OLD = "def _docker_unavailable(log_msg: str, *log_args, error: str, hint: str, exc_info: bool = False):\n"
HELPERS_NEW = '''def _vixi_pinned_container_name() -> str:
    """Vixi p50: ``terminal.docker_container_name`` (scope-aware env, then the config file); "" when unset."""
    name = ""
    try:
        from terminal_backends.terminal_scope import terminal_env
        name = terminal_env("TERMINAL_DOCKER_CONTAINER_NAME", "")
    except Exception:
        name = os.environ.get("TERMINAL_DOCKER_CONTAINER_NAME", "")
    if not name:
        try:
            from hermes_cli.config import load_config_readonly
            name = str(((load_config_readonly() or {}).get("terminal") or {}).get("docker_container_name") or "")
        except Exception:
            name = ""
    name = name.strip()
    return name if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", name) else ""


def _vixi_short_docker_error(e, name: str, image: str):
    """Vixi p50: replace the full ``docker run`` argv (~8 KB of labels/mounts/env names) in a failure with one line."""
    try:
        e.cmd = ["docker", "run", "--name", name, "...", image]
        for attr in ("stdout", "stderr", "output"):
            val = getattr(e, attr, None)
            if isinstance(val, (str, bytes)) and len(val) > 400:
                setattr(e, attr, val[-400:])
    except Exception:
        pass
    return e


''' + HELPERS_OLD

INIT_OLD = ("        reused = persist_across_processes and self._attach_existing_container(\n"
            "            task_label, profile_name, egress_label, network)\n")
INIT_NEW = ("        # Vixi p50: an owner-pinned sandbox (terminal.docker_container_name) is adopted by name first\n"
            "        self._pinned_name = _vixi_pinned_container_name()\n"
            "        adopted = self._vixi_adopt_by_name(self._pinned_name) if self._pinned_name else None\n"
            "        if adopted:\n"
            "            self._container_id = adopted\n"
            "            logger.info(\"Adopted pinned container %s (%s)\", self._pinned_name, adopted[:12])\n"
            "        reused = bool(adopted) or (not self._pinned_name and persist_across_processes\n"
            "                                   and self._attach_existing_container(\n"
            "            task_label, profile_name, egress_label, network))\n")

RUN_OLD = '''        container_name = f"hermes-{uuid.uuid4().hex[:8]}"
        run_cmd = self._run_command(container_name, cwd)
        logger.debug("Starting container: %s", ' '.join(run_cmd))
        try:
            result = run_capture(
                run_cmd, timeout=120, check=True,  # image pull may take a while
                env=self._docker_client_env(self._run_env_values))
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
            logger.warning("docker run failed for %s, cleaning up orphaned container: %s", container_name, e)
            subprocess.run(
                [self._docker_exe, "rm", "-f", container_name],
                capture_output=True, timeout=10, stdin=subprocess.DEVNULL, check=False)
            raise
'''
RUN_NEW = '''        container_name = getattr(self, "_pinned_name", "") or f"hermes-{uuid.uuid4().hex[:8]}"  # Vixi p50
        run_cmd = self._run_command(container_name, cwd)
        logger.debug("Starting container: %s", ' '.join(run_cmd))
        try:
            result = run_capture(
                run_cmd, timeout=120, check=True,  # image pull may take a while
                env=self._docker_client_env(self._run_env_values))
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
            # Vixi p50: the daemon may have finished the start after the client gave up: adopt it, never multiply
            late = self._vixi_adopt_by_name(container_name)
            if late:
                logger.warning("docker run for %s returned late (%s); adopted the running container %s",
                               container_name, type(e).__name__, late[:12])
                return late
            _vixi_short_docker_error(e, container_name, self._image)
            if getattr(self, "_pinned_name", ""):  # the owner's sandbox: never removed by the agent
                logger.warning("docker run of pinned container %s failed: %s", container_name, e)
                raise
            logger.warning("docker run failed for %s, cleaning up orphaned container: %s", container_name, e)
            try:
                subprocess.run(
                    [self._docker_exe, "rm", "-f", container_name],
                    capture_output=True, timeout=60, stdin=subprocess.DEVNULL, check=False)
            except (subprocess.TimeoutExpired, OSError) as rm_err:  # never masks the start failure
                logger.warning("docker rm -f %s after a failed start: %s", container_name, type(rm_err).__name__)
            raise
'''

ADOPT_ANCHOR = "    def _docker_run(self, cwd: str) -> str:\n"
ADOPT_NEW = '''    def _vixi_adopt_by_name(self, name: str) -> Optional[str]:
        """Vixi p50: the id of container *name* once it is running (``docker start`` if it exists stopped), else None."""
        if not name:
            return None
        parts: list = []
        for attempt in range(3):  # a busy daemon can take minutes to answer; a timeout is not "no such container"
            try:
                r = run_capture([self._docker_exe, "inspect", "--format", "{{.Id}} {{.State.Status}}", name],
                                timeout=120)
            except (subprocess.SubprocessError, OSError) as e:
                logger.warning("docker inspect %s failed (try %d): %s", name, attempt + 1, type(e).__name__)
                continue
            if r.returncode != 0:
                return None  # the daemon answered: no such container
            parts = (r.stdout or "").split()
            break
        if len(parts) < 2:
            return None
        cid, state = parts[0], parts[1]
        if state != "running":
            # a busy daemon can take minutes to start a container; the client timeout is not the outcome
            try:
                run_capture([self._docker_exe, "start", cid], timeout=180)
            except (subprocess.SubprocessError, OSError) as e:
                logger.warning("docker start %s: %s", name, type(e).__name__)
            try:
                r = run_capture([self._docker_exe, "inspect", "--format", "{{.State.Status}}", cid], timeout=60)
                state = (r.stdout or "").strip()
            except (subprocess.SubprocessError, OSError):
                state = "unknown"
            if state != "running":
                logger.warning("Container %s exists but is not running (state=%s)", name, state)
                return None
        return cid

''' + ADOPT_ANCHOR

BASH_OLD = '        assert self._container_id, "Container not started"\n'
BASH_NEW = ('        if not self._container_id and not self._recreate_container():  # Vixi p50: recover, never a dead assert\n'
            '            raise RuntimeError("sandbox container is not running and could not be started")\n')

RECOVER_OLD = '''        if not self._container_id:
            if not self._image:
                logger.error("Recovery: no saved image name, cannot recreate container")
                return False
            try:
                new_name = f"hermes-{uuid.uuid4().hex[:8]}"
'''
RECOVER_NEW = '''        pinned = getattr(self, "_pinned_name", "")  # Vixi p50: a pinned sandbox is re-adopted under its own name
        if not self._container_id and pinned:
            self._container_id = self._vixi_adopt_by_name(pinned)
        if not self._container_id:
            if not self._image:
                logger.error("Recovery: no saved image name, cannot recreate container")
                return False
            try:
                new_name = pinned or f"hermes-{uuid.uuid4().hex[:8]}"
'''
RECOVER_LOG_OLD = '''            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as e:
                logger.error("Recovery: failed to create new container: %s", e)
                return False
'''
RECOVER_LOG_NEW = '''            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as e:
                # Vixi p50: a pinned name that now exists (a slow start finished meanwhile) is adopted, not lost
                self._container_id = self._vixi_adopt_by_name(pinned) if pinned else None
                if not self._container_id:
                    logger.error("Recovery: failed to create new container: %s",
                                 _vixi_short_docker_error(e, new_name, self._image))
                    return False
'''

CLEAN_OLD = """        container_id = self._container_id
        if not container_id:
            # Bind-mount dirs are still dropped in non-persistent mode.
"""
CLEAN_NEW = """        if getattr(self, "_pinned_name", "") and self._container_id:  # Vixi p50: the owner stops/removes it
            self._container_id = None
            return
""" + CLEAN_OLD
IDLE_OLD = """        container_id = self._container_id
        if not container_id:
            return
        docker_exe, log_id = self._docker_exe, container_id[:12]
"""
IDLE_NEW = """        if getattr(self, "_pinned_name", ""):  # Vixi p50: a pinned sandbox is never stopped by the agent
            self._container_id = None
            return
""" + IDLE_OLD

PROBE_OLD = '''    docker_exe = find_docker()
    if not docker_exe or not image:
        return False  # not cached: docker may appear later in this process

    try:
        result = run_capture(
            [docker_exe, "run", "--rm", "--cpus", "0.5", "--memory", "64m", "--pids-limit", "32",
             image, "sleep", "0"],
            timeout=60)
    except Exception as e:
'''
PROBE_NEW = '''    docker_exe = find_docker()
    if not docker_exe or not image:
        return False  # not cached: docker may appear later in this process
    if _vixi_pinned_container_name():  # Vixi p50: the owner's pinned sandbox carries its own limits; no probe
        return False  # not cached: a later unpinned env still probes

    probe_name = f"hermes-cgprobe-{uuid.uuid4().hex[:8]}"  # Vixi p50: named, so a timed-out probe can be removed
    try:
        result = run_capture(
            [docker_exe, "run", "--rm", "--name", probe_name, "--cpus", "0.5", "--memory", "64m",
             "--pids-limit", "32", image, "sleep", "0"],
            timeout=60)
    except Exception as e:
        try:  # Vixi p50: a client timeout leaves the probe Created forever (--rm never fires)
            subprocess.Popen([docker_exe, "rm", "-f", probe_name], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, start_new_session=True)
        except OSError:
            pass
'''

CFG_OLD = '            "docker_persist_across_processes", "docker_shared_container_key",\n'
CFG_NEW = '            "docker_persist_across_processes", "docker_shared_container_key", "docker_container_name",\n'


def apply(root: Path) -> list[Path]:
    return [edit(root / DOCKER, (PROBE_OLD, PROBE_NEW), (HELPERS_OLD, HELPERS_NEW), (INIT_OLD, INIT_NEW), (RUN_OLD, RUN_NEW),
                 (ADOPT_ANCHOR, ADOPT_NEW), (BASH_OLD, BASH_NEW), (RECOVER_OLD, RECOVER_NEW),
                 (RECOVER_LOG_OLD, RECOVER_LOG_NEW), (CLEAN_OLD, CLEAN_NEW), (IDLE_OLD, IDLE_NEW)),
            edit(root / CONFIG, (CFG_OLD, CFG_NEW))]


def verify(root: Path) -> None:
    must_contain(root / DOCKER, "def _vixi_pinned_container_name", "def _vixi_adopt_by_name", "Vixi p50: recover",
                 "adopted the running container", "new_name = pinned or", "the owner stops/removes it",
                 "never stopped by the agent", "never removed by the agent", "timeout=60, stdin=subprocess.DEVNULL",
                 "hermes-cgprobe-", "pinned sandbox carries its own limits")
    must_contain(root / CONFIG, '"docker_container_name"')
