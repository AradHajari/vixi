"""hermes-files CLI. Every subcommand prints exactly ONE JSON object on stdout; failures are
{"ok": false, "error": {"code", "message"}} with exit status 1."""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
import traceback
from pathlib import Path
from typing import Any

from .util import TMP_ROOT, ToolError, check_jail, jail_root

DEFAULT_TIMEOUT = 300


class _Parser(argparse.ArgumentParser):
    def error(self, message: str):  # never print usage to stdout/stderr as non-JSON
        raise ToolError("bad_args", message)


def build_parser() -> argparse.ArgumentParser:
    p = _Parser(prog="hermes-files", description="Vixi AI file toolkit (JSON in/out).")
    p.add_argument("--timeout", type=float, default=float(os.environ.get("HERMES_FILES_TIMEOUT", DEFAULT_TIMEOUT)),
                   help="wall-clock cap for the whole command (seconds)")
    sub = p.add_subparsers(dest="cmd", parser_class=_Parser)

    s = sub.add_parser("info")
    s.add_argument("path")

    s = sub.add_parser("inspect")
    s.add_argument("path")
    s.add_argument("--pages")
    s.add_argument("--max-chars", type=int, default=60000)
    s.add_argument("--render", action="store_true")
    s.add_argument("--max-images", type=int, default=8)
    s.add_argument("--out-dir")
    s.add_argument("--no-ocr", action="store_true")

    s = sub.add_parser("thumb")
    s.add_argument("path")
    s.add_argument("out")
    s.add_argument("--size", type=int, default=512)

    s = sub.add_parser("convert")
    s.add_argument("path")
    s.add_argument("--to", required=True)
    s.add_argument("--out")
    s.add_argument("--max-pages", type=int, default=None, help="spreadsheets to PDF: export only the first N pages (previews)")

    s = sub.add_parser("create-document")
    s.add_argument("--format", required=True, choices=["pdf", "docx", "html", "odt", "epub", "pptx", "md"])
    s.add_argument("--spec", required=True)
    s.add_argument("--out", required=True)

    s = sub.add_parser("create-spreadsheet")
    s.add_argument("--spec", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--format", choices=["xlsx", "ods", "csv"])

    s = sub.add_parser("edit-office")
    s.add_argument("path")
    s.add_argument("--spec", required=True)
    s.add_argument("--out", required=True)

    s = sub.add_parser("create-chart")
    s.add_argument("--spec", required=True)
    s.add_argument("--out", required=True)

    s = sub.add_parser("archive")
    asub = s.add_subparsers(dest="action", parser_class=_Parser)
    a = asub.add_parser("create")
    a.add_argument("--out", required=True)
    a.add_argument("files", nargs="+")
    a = asub.add_parser("extract")
    a.add_argument("path")
    a.add_argument("--out", required=True)
    a.add_argument("--max-bytes", type=int, default=2 * 1024 * 1024 * 1024)
    a = asub.add_parser("list")
    a.add_argument("path")

    s = sub.add_parser("render3d")
    s.add_argument("path")
    s.add_argument("out")
    s.add_argument("--views", type=int, default=1)
    s.add_argument("--size", type=int, default=800)

    s = sub.add_parser("transcribe")
    s.add_argument("path")
    s.add_argument("--language")
    s.add_argument("--max-seconds", type=float)

    s = sub.add_parser("speak")
    s.add_argument("--text-file", required=True)
    s.add_argument("--voice")
    s.add_argument("--out", required=True)

    s = sub.add_parser("edu")
    s.add_argument("op", choices=["math", "verify", "graph-check", "plot", "pdf", "audio"])
    s.add_argument("--spec", required=True)
    s.add_argument("--out")
    return p


# Every argument that names a file or directory, by argparse dest: "in" = read, "out" = written. The files service
# (server.py) accepts a path only in these places, and a jailed job (HERMES_FILES_JAIL) re-checks them here.
PATH_ARGS = {"path": "in", "spec": "in", "text_file": "in", "files": "in", "out": "out", "out_dir": "out"}
JAIL_MAX_EXTRACT = 2 * 1024 * 1024 * 1024


def enforce_jail(args: argparse.Namespace) -> None:
    """In a jailed job every path argument must resolve (symlinks followed) inside the job's scratch directory."""
    if jail_root() is None:
        return
    for dest in PATH_ARGS:
        v = getattr(args, dest, None)
        for one in v if isinstance(v, list) else [v]:
            if one is None:
                continue
            if one == "-":
                raise ToolError("forbidden", "stdin is not available here")
            check_jail(one, f"{dest.replace('_', '-')} {one!r}")
    if getattr(args, "max_bytes", None) is not None:
        args.max_bytes = max(0, min(args.max_bytes, JAIL_MAX_EXTRACT))


def _load_spec(path: str) -> dict[str, Any]:
    try:
        if path == "-":
            data = sys.stdin.buffer.read(64 * 1024 * 1024)
        else:
            with open(path, "rb") as f:
                data = f.read(64 * 1024 * 1024)
        spec = json.loads(data)
    except FileNotFoundError as e:
        raise ToolError("not_found", f"spec {path} not found") from e
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        raise ToolError("bad_args", f"spec is not valid JSON: {e}") from e
    if not isinstance(spec, dict):
        raise ToolError("bad_args", "spec must be a JSON object")
    return spec


def run_command(args: argparse.Namespace) -> dict[str, Any]:
    from . import ops

    cmd = args.cmd
    if cmd == "info":
        return ops.info(args.path)
    if cmd == "inspect":
        from .core import Opts

        opts = Opts(pages=args.pages, max_chars=max(1000, min(args.max_chars, 2_000_000)), render=args.render,
                    max_images=max(0, min(args.max_images, 64)), out_dir=Path(args.out_dir) if args.out_dir else None,
                    ocr=not args.no_ocr, deadline=time.monotonic() + args.timeout - 5)
        return ops.inspect(args.path, opts)
    if cmd == "thumb":
        return ops.thumb(args.path, args.out, args.size)
    if cmd == "convert":
        from .convert import convert

        return convert(args.path, args.to, args.out, args.max_pages)
    if cmd == "create-document":
        from .create import create_document

        return create_document(args.format, _load_spec(args.spec), Path(args.out))
    if cmd == "create-spreadsheet":
        from .create import create_spreadsheet

        return create_spreadsheet(_load_spec(args.spec), Path(args.out), args.format)
    if cmd == "edit-office":
        from .office_edit import edit_office

        return edit_office(args.path, _load_spec(args.spec), Path(args.out))
    if cmd == "create-chart":
        from .charts import create_chart

        return create_chart(_load_spec(args.spec), Path(args.out))
    if cmd == "archive":
        from . import archives

        if args.action == "create":
            return {"ok": True, **archives.create_archive(Path(args.out), args.files)}
        if args.action == "extract":
            ops.check_input(args.path)
            return {"ok": True, **archives.extract_archive(Path(args.path), Path(args.out), args.max_bytes)}
        if args.action == "list":
            p = ops.check_input(args.path)
            return {"ok": True, **archives.list_archive(p)}
        raise ToolError("bad_args", "archive needs create, extract or list")
    if cmd == "render3d":
        from .mesh import render3d
        from .sniff import detect

        p = ops.check_input(args.path)
        det = detect(p)
        if det.kind != "model3d":
            raise ToolError("unsupported", f"not a 3D model ({det.kind})")
        return {"ok": True, **render3d(p, det, Path(args.out), max(1, min(args.views, 4)), max(200, min(args.size, 2000)))}
    if cmd == "transcribe":
        from .media import transcribe
        from .sniff import detect

        p = ops.check_input(args.path)
        det = detect(p)
        if det.kind not in ("audio", "video"):
            raise ToolError("unsupported", f"not audio/video ({det.kind})")
        r = transcribe(p, language=args.language, max_s=args.max_seconds, deadline=time.monotonic() + args.timeout - 10)
        return {"ok": True, **r}
    if cmd == "speak":
        from .tts import speak

        return speak(args.text_file, args.out, args.voice)
    if cmd == "edu":
        from .edu import run as edu_run

        return edu_run(args.op, _load_spec(args.spec), args.out)
    raise ToolError("bad_args", "missing subcommand (info, inspect, thumb, convert, create-document, "
                                "create-spreadsheet, edit-office, create-chart, archive, render3d, transcribe, speak, edu)")


def _on_alarm(signum, frame):
    raise ToolError("timeout", "command exceeded its time limit")


def main(argv: list[str] | None = None) -> int:
    os.environ.setdefault("MPLBACKEND", "Agg")
    os.environ.setdefault("MPLCONFIGDIR", str(TMP_ROOT / "mpl"))  # per job in the service: a shared one could be planted
    # Libraries (and native code) sometimes print; keep fd 1 for our single JSON object.
    sys.stdout.flush()
    saved_fd = os.dup(1)
    os.dup2(2, 1)
    real_stdout = os.fdopen(saved_fd, "w", encoding="utf-8")
    py_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        try:
            args = build_parser().parse_args(argv)
            enforce_jail(args)
            signal.signal(signal.SIGALRM, _on_alarm)
            signal.alarm(max(1, int(args.timeout)))
            result = run_command(args)
            signal.alarm(0)
            code = 0
        except ToolError as e:
            result, code = {"ok": False, "error": {"code": e.code, "message": e.message}}, 1
        except MemoryError:
            result, code = {"ok": False, "error": {"code": "too_large", "message": "out of memory"}}, 1
        except RecursionError:
            result, code = {"ok": False, "error": {"code": "corrupt", "message": "input nests too deeply"}}, 1
        except KeyboardInterrupt:
            result, code = {"ok": False, "error": {"code": "interrupted", "message": "interrupted"}}, 1
        except Exception as e:  # never crash without JSON
            if os.environ.get("HERMES_FILES_DEBUG"):
                traceback.print_exc()
            result, code = {"ok": False, "error": {"code": "internal", "message": f"{type(e).__name__}: {e}"[:1000]}}, 1
        finally:
            signal.alarm(0)
    finally:
        sys.stdout = py_stdout
        try:
            sys.stderr.flush()
        except Exception:
            pass
    real_stdout.write(json.dumps(result, ensure_ascii=False, default=str) + "\n")
    real_stdout.flush()
    os.dup2(saved_fd, 1)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
