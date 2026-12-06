"""Guard: log text people read says Vixi, not Hermes, and names Nous only as Nous Portal.

Unit cases for the log rules (vixi/brand/copy-cases.json ``logs``) and the two Python chokepoints
(vixi/backend/logs.py, installed from the end of ``hermes_logging``), then a real startup: a detached
``gateway run`` and a headless ``serve`` in an isolated HERMES_HOME, whose every log file and stdout/stderr
must be free of the product name.

Allowed in those files, because they are not copy: lowercase ``hermes`` (logger names such as
``hermes_cli.main``, module paths, ``~/.hermes``, plugin ids such as ``hermes-achievements``), ``HERMES_*``
env var names and machine sentinels (``HERMES_BACKEND_READY``), "Nous Portal" (a third-party provider
name), and "Hermes" inside a path or identifier (the patterns below skip those, as the copy rules do).
"""

from __future__ import annotations

import copy
import io
import json
import logging
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

import hermes_logging
from agent.redact import RedactingFormatter
from hermes_logging import DisplayNameFormatter
from vixi.backend import brand
from vixi.backend.logs import rebrand_log_text

REPO = Path(__file__).resolve().parents[2]
CASES = json.loads((brand.RULES_FILE.parent / "copy-cases.json").read_text(encoding="utf-8"))["logs"]

# Same patterns as test_backend_brand_guard: the product word (not the Hermes 3/4 models, identifiers or
# path segments), and any Nous but Nous Portal. Plus the desktop's old line tag.
HERMES = re.compile(r"(?<![\w@./-])Hermes(?![\w-]|\s?-?\d)", re.ASCII)
NOUS = re.compile(r"\bNous\b(?! Portal)|nousresearch\.com", re.ASCII)
TAG = re.compile(r"(?<![\w.\[])\[hermes\] ")


def _offending(text: str) -> list[str]:
    return [line for line in text.splitlines() if HERMES.search(line) or NOUS.search(line) or TAG.search(line)]


# ── rules ────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("text", "expected"), CASES["renamed"] + CASES["python"]["renamed"])
def test_log_rules_rename_the_product_tag_and_provider(text, expected):
    assert rebrand_log_text(text) == expected


@pytest.mark.parametrize("text", CASES["kept"] + CASES["python"]["kept"])
def test_log_rules_keep_paths_identifiers_and_config_values(text):
    assert rebrand_log_text(text) == text


def test_log_rules_stay_out_of_python_copy():
    """Copy outside logs keeps its own rules: a bare Nous in a catalog is not renamed by the log groups."""
    assert brand.rebrand_text("No Nous credentials") == "No Nous credentials"
    assert brand.rebrand_text("[hermes] tag") == "[hermes] tag"


def test_box_rows_keep_their_width_in_the_stdio_log():
    row = "│           ☤ Hermes Gateway Starting...                 │"
    branded = rebrand_log_text(row)
    assert "☤ Vixi Gateway Starting..." in branded and len(branded) == len(row) and branded.endswith("│")


# ── chokepoints ──────────────────────────────────────────────────────────────────────────────────────


def _record(msg: str, *args, name: str = "hermes_agent.gateway.run") -> logging.LogRecord:
    return logging.LogRecord(name, logging.WARNING, __file__, 1, msg, args, None)


@pytest.mark.parametrize("formatter", [
    RedactingFormatter("%(asctime)s %(levelname)s %(name)s: %(message)s"),
    DisplayNameFormatter("%(levelname)s %(name)s: %(message)s"),
], ids=["redacting", "display-name"])
def test_every_hermes_log_format_prints_the_branded_message(formatter):
    record = _record("Another Hermes home's gateway owns this host (%s); see %s", "PID 1", "/Users/x/.hermes/logs")
    line = formatter.format(record)
    assert "Another Vixi home's gateway owns this host (PID 1); see /Users/x/.hermes/logs" in line
    # The logger name is a component filter key and what `hermes logs` parses: canonical, never renamed.
    assert "WARNING gateway.run: " in line


def test_the_record_itself_is_untouched():
    """Other handlers (pytest's caplog, gateway health, third-party sinks) and filters see upstream's text."""
    record = _record("Starting Hermes Gateway...")
    before = copy.copy(record.__dict__)
    RedactingFormatter("%(message)s").format(record)
    assert record.getMessage() == "Starting Hermes Gateway..."
    assert record.name == before["name"] and record.msg == before["msg"]


def test_unbranded_records_are_passed_through_without_a_copy():
    record = _record("No messaging platforms enabled.", name="gateway.run")
    record.message = record.getMessage()
    assert hermes_logging.display_record(record) is record


@pytest.fixture
def isolated_logging(tmp_path, monkeypatch):
    """setup_logging into *tmp_path*, torn down as tests/test_hermes_logging.py does."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    root = logging.getLogger()
    level, handlers = root.level, list(root.handlers)
    hermes_logging._logging_initialized = False
    hermes_logging._reset_queued_handlers()
    root.setLevel(logging.NOTSET)
    yield hermes_logging.setup_logging(hermes_home=tmp_path, force=True)
    hermes_logging._reset_queued_handlers()
    for handler in [h for h in root.handlers if h not in handlers]:
        root.removeHandler(handler)
        handler.close()
    root.setLevel(level)
    hermes_logging._logging_initialized = False


def test_logging_setup_writes_branded_files(isolated_logging):
    """The real handlers: agent.log and errors.log from ``setup_logging``."""
    logging.getLogger("gateway.run").warning("Another Hermes home's gateway owns this host (%s)", "PID 7")
    logging.getLogger("agent.auxiliary_client").warning("No Nous credentials for catalog")
    hermes_logging.flush_log_queue()
    for name in ("agent.log", "errors.log"):
        text = (isolated_logging / name).read_text()
        assert "WARNING gateway.run: Another Vixi home's gateway owns this host (PID 7)" in text, name
        assert "No Nous Portal credentials for catalog" in text, name
        assert _offending(text) == [], name


def test_detached_stdio_is_branded():
    sink = io.StringIO()
    stream = hermes_logging._RedactingStdio(sink)
    print("│           ☤ Hermes Gateway Starting...                 │", file=stream)
    print("Hermes says hi", 7, file=stream)
    assert sink.getvalue().splitlines() == ["│           ☤ Vixi Gateway Starting...                   │", "Vixi says hi 7"]


def test_the_fast_path_is_cheap():
    """Most log lines carry no brand name: they must cost a couple of substring checks, not a rule pass."""
    line = "kanban dispatcher: cap re-read skipped (config.yaml is empty); keeping the current caps"
    start = time.perf_counter()
    for _ in range(100_000):
        rebrand_log_text(line)
    assert (time.perf_counter() - start) / 100_000 < 5e-6


# ── a real startup ───────────────────────────────────────────────────────────────────────────────────


def _env(home: Path) -> dict[str, str]:
    """A child re-homed away from the developer's account: HERMES_HOME and HOME (tests/conftest.py's
    live-system guard admits a gateway child only so)."""
    user = home.parent / "user"
    user.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith("HERMES_")}
    env.update(HERMES_HOME=str(home), HOME=str(user), PYTHONIOENCODING="utf-8", COLUMNS="120")
    return env


def _wait_for(predicate, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.25)
    return False


def _stop(proc: subprocess.Popen) -> None:
    if proc.poll() is None:
        proc.send_signal(signal.SIGTERM if sys.platform != "win32" else signal.CTRL_BREAK_EVENT)
        try:
            proc.wait(timeout=45)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=10)


def _scan(home: Path, *extra: Path) -> dict[str, list[str]]:
    files = [p for p in (home / "logs").rglob("*") if p.is_file()] + list(extra)
    found = {str(p.relative_to(home) if p.is_relative_to(home) else p.name): _offending(p.read_text("utf-8", "replace"))
             for p in files}
    return {name: lines for name, lines in found.items() if lines}


@pytest.mark.skipif(sys.platform == "win32", reason="SIGTERM teardown; the chokepoints are covered above")
def test_gateway_startup_logs_and_stdio_say_vixi(tmp_path):
    """A gateway with its stdout/stderr in logs/gateway-stdio.log, as the desktop starts it. The module
    entry, not ``hermes gateway run``: the live-system guard refuses a CLI gateway spawn from a test. The
    CLI's banner and its detached stdio are covered above and by the next test."""
    home = tmp_path / "home"
    (home / "logs").mkdir(parents=True)
    stdio = home / "logs" / "gateway-stdio.log"
    env = {**_env(home), "HERMES_GATEWAY_DETACHED": "1"}
    with stdio.open("ab", buffering=0) as out:
        proc = subprocess.Popen([sys.executable, "-m", "gateway.run"], cwd=REPO, env=env,
                                stdin=subprocess.DEVNULL, stdout=out, stderr=out)
        try:
            gateway_log = home / "logs" / "gateway.log"
            started = _wait_for(lambda: gateway_log.exists() and "Gateway..." in gateway_log.read_text("utf-8", "replace"),
                                timeout=120)
            time.sleep(2)  # the first lines after "Starting …": platforms, scheduler, dispatcher
        finally:
            _stop(proc)
    assert started, stdio.read_text("utf-8", "replace")[-3000:]
    assert "Starting Vixi Gateway..." in (home / "logs" / "gateway.log").read_text()
    assert _scan(home) == {}


def test_cli_gateway_banner_says_vixi_and_keeps_its_box():
    import inspect

    from hermes_cli.gateway import run_gateway

    upstream = "│           ☤ Hermes Gateway Starting...                 │"
    rows = [line.strip()[len('print("'):-len('")')] for line in inspect.getsource(run_gateway).splitlines()
            if line.strip().startswith('print("│')]
    assert rebrand_log_text(upstream) in rows, rows  # same row the stdio log would carry, same width
    assert not any(_offending(row) for row in rows)


@pytest.mark.skipif(sys.platform == "win32", reason="SIGTERM teardown; the chokepoints are covered above")
def test_backend_startup_output_says_vixi(tmp_path):
    """``hermes serve``, the backend the desktop app spawns: its stdout (ready sentinels, bind line) and logs."""
    home = tmp_path / "home"
    home.mkdir()
    stdout, stderr = tmp_path / "serve.out", tmp_path / "serve.err"
    with stdout.open("wb") as out, stderr.open("wb") as err:
        proc = subprocess.Popen([sys.executable, "-m", "hermes_cli.main", "serve", "--port", "0"], cwd=REPO,
                                env=_env(home), stdin=subprocess.DEVNULL, stdout=out, stderr=err)
        try:
            # The bind line goes to stderr (tui_gateway moves stdout there at import); the sentinels to fd 1.
            ready = _wait_for(lambda: "backend listening on" in stderr.read_text("utf-8", "replace"), timeout=120)
        finally:
            _stop(proc)
    assert ready, stderr.read_text("utf-8", "replace")[-3000:]
    # The ready sentinels are machine tokens the desktop parses: kept verbatim.
    assert "HERMES_BACKEND_READY port=" in stdout.read_text()
    assert "Vixi backend listening on 127.0.0.1:" in stderr.read_text()
    assert _scan(home, stdout, stderr) == {}
