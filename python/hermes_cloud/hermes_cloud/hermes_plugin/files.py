"""File tools (docs/FILES.md §4): read/see any file, convert, create documents/spreadsheets/archives, and hand
files to the user (``share_file``).

Loaded inside the Hermes gateway, so stdlib only: the work is done by the ``hermes-files`` toolkit CLI (its own
venv with LibreOffice/pandoc/PyMuPDF/…), and ``share_file`` goes through the hermes-cloud-agent socket, which owns
the file store.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

from . import client, files_client

TOOLSET = "hermes_cloud"
_FILE_ID_RE = re.compile(r"^f_[a-z2-7]{20}$")
MAX_TOOL_IMAGES = 8  # see MAX_IMAGES_PER_TURN in hermes_cloud/files.py: user images + these must stay within Hermes' 20 per request
MAX_IMAGE_BYTES = 3_500_000
MAX_TEXT = 100_000
INSPECT_DEFAULT_CHARS = 24_000  # TC-5: file_inspect text when the model gives no max_chars (was 60000); up to MAX_TEXT on request


def home() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data"))


def _workspace() -> Path:
    return home() / "workspaces"


def resolve_path(path: Any) -> Path:
    """Absolute path for a tool argument: absolute paths as-is, ``hermes-file:<id>`` (or a bare ``f_…`` id) → the stored
    file, relative paths against the workspace."""
    if not isinstance(path, str) or not path.strip():
        raise ValueError("path is required")
    p = path.strip().removeprefix("MEDIA:").strip()
    if _FILE_ID_RE.match(p):
        p = "hermes-file:" + p
    if p.startswith("hermes-file:"):
        fid = p.split(":", 1)[1].strip()
        if not _FILE_ID_RE.match(fid):
            raise ValueError(f"unknown file {fid}")
        d = home() / "files" / fid
        try:
            name = json.loads((d / "meta.json").read_text(encoding="utf-8"))["name"]
        except (OSError, ValueError, KeyError):
            raise ValueError(f"unknown file {fid}") from None
        return d / name
    q = Path(p[2:] if p.startswith("~/") else p)
    if q.is_absolute():
        return q
    # Models often write paths from the home folder ("workspaces/outputs/x.pptx", "~/files/…"); anything else is
    # relative to the workspace.
    if p.startswith("~/") or (q.parts and q.parts[0] in ("workspaces", "files")):
        return home() / q
    return _workspace() / q


def _default_out(src: Path | None, ext: str, stem: str = "output") -> Path:
    out_dir = _workspace() / "outputs"
    out_dir.mkdir(parents=True, exist_ok=True)
    base = (src.stem if src else stem) or stem
    cand = out_dir / f"{base}.{ext.lstrip('.')}"
    i = 2
    while cand.exists():
        cand = out_dir / f"{base}-{i}.{ext.lstrip('.')}"
        i += 1
    return cand


def run_toolkit(args: list[str], timeout: float = 300) -> dict[str, Any]:
    """Run one hermes-files command on the per-worker files service (files_client: tar over HTTP); same one-object result
    as the CLI, and a model-visible ``unavailable``/``busy`` error when the service cannot be reached."""
    return files_client.run(args, timeout=timeout)


def _err(code: str, message: str) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message}})


def _data_url(path: str) -> str | None:
    try:
        raw = Path(path).read_bytes()
    except OSError:
        return None
    if len(raw) > MAX_IMAGE_BYTES:
        return None
    mime = mimetypes.guess_type(path)[0] or "image/png"
    return f"data:{mime};base64,{base64.b64encode(raw).decode()}"


# ---------------------------------------------------------------------- file_inspect
INSPECT_SCHEMA = {
    "name": "file_inspect",
    "description": (
        "Read and SEE a file (attachment path/hermes-file:<id> or workspace file). Attachments are only shown on the "
        "turn they were sent—call again to re-view/compare; never guess. Returns text (PDF/Office/sheets/email/code/archives) + "
        "images (pictures/PDF pages/video frames; slides with render=true). Long docs: pass `pages`. Formats: files/read."),
    "parameters": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Path or hermes-file:<id>."},
            "pages": {"type": "string", "description": "e.g. '1-5'."},
            "max_chars": {"type": "integer", "minimum": 1000, "maximum": 100000, "description": "Default 24000."},
            "max_images": {"type": "integer", "minimum": 0, "maximum": 8, "description": "Default 8."},
            "render": {"type": "boolean", "description": "Render pages/slides as images."},
        },
        "required": ["path"],
    },
}


def _session_cwd_path(path: Any, task_id: Any) -> Path | None:
    """A relative tool path resolved against the chat's own working directory (the cwd the session was created with,
    e.g. ``hermes chat`` run in a project folder), as read_file/terminal resolve it; None when there is no such record
    or the path is absolute / a stored file id. Upstream's resolver is used inside the gateway; outside it, None."""
    if not isinstance(path, str) or not path.strip() or not task_id:
        return None
    p = path.strip().removeprefix("MEDIA:").strip()
    if p.startswith(("/", "~", "hermes-file:")) or _FILE_ID_RE.match(p):
        return None
    try:
        from tools.file_tools import _resolve_path_for_task  # upstream: the task's recorded cwd
        q = Path(str(_resolve_path_for_task(p, str(task_id))))
    except Exception:  # noqa: BLE001 - not in the gateway, or no cwd record: the workspace rule applies
        return None
    return q if q.is_absolute() else None


_LOCAL_IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
_LOCAL_TEXT_MAX = 2_000_000
# The local image fallback sends the file itself as one base64 image block. MAX_IMAGE_BYTES (3.5 MB raw = about 4.7 MB
# base64) keeps it under the providers' 5 MB-per-image limit, the same cap _data_url uses; a larger image gets a clear
# error instead of failing the whole turn (the files service, when up, downsizes it instead).


def _read_block(src: Path) -> str | None:
    """Upstream's read denylist (agent.file_safety.get_read_block_error: credential stores under HERMES_HOME, skill-hub
    caches, project .env files...), checked on the absolute path before ANY read of a path the model chose, exactly as
    read_file does: file_inspect (the files service and the local fallback alike), file_convert, office edits and
    archives all stage the file on the service, which cannot know it is a secret. Fails closed: if the check cannot
    run, the read is refused."""
    try:
        from agent.file_safety import get_read_block_error
        return get_read_block_error(str(src.expanduser().resolve()))
    except Exception as exc:  # noqa: BLE001 - no denylist available: never read unguarded
        return f"the read safety check is unavailable ({type(exc).__name__}), so this file is not read locally"


def _read_block_tree(src: Path, limit: int = 20000) -> str | None:
    """`_read_block` for a path the toolkit will stage whole: a folder is walked (symlinks followed, as the tar does), so
    archiving a folder that holds a credential file is refused too. Past `limit` entries the folder is refused."""
    blocked = _read_block(src)
    if blocked or not src.is_dir():
        return blocked
    seen = 0
    for root, dirs, names in os.walk(src, followlinks=True):
        for name in [*dirs, *names]:
            seen += 1
            if seen > limit:
                return f"{src} holds too many files to check against the read safety rules"
            blocked = _read_block(Path(root) / name)
            if blocked:
                return blocked
    return None


def _inspect_local(src: Path, why: str, max_chars: int) -> Any:
    """file_inspect without the files service (stopped, unreachable, or absent on this machine): after upstream's read
    denylist, images up to MAX_IMAGE_BYTES are shown directly and plain text is read as UTF-8. Anything that
    needs the toolkit (PDF, Office, video, archives) keeps the service's error so the model knows why."""
    ext = src.suffix.lower()
    note = f"read locally: the file service is unavailable ({why[:120]})"
    blocked = _read_block(src)
    if blocked:
        return _err("denied", blocked)
    try:
        size = src.stat().st_size
    except OSError as exc:
        return _err("not_found", f"No such file: {src} ({exc})")
    if ext in _LOCAL_IMAGE_EXT:
        if size > MAX_IMAGE_BYTES:
            return _err("too_large", f"{src.name} is {size:,} bytes; without the file service an image is shown only up to "
                                     f"{MAX_IMAGE_BYTES:,} bytes. Make a smaller copy (resize or recompress it) and inspect that.")
        try:
            raw = src.read_bytes()
        except OSError as exc:
            return _err("unavailable", f"cannot read {src}: {exc}")
        mime = mimetypes.guess_type(str(src))[0] or "image/png"
        dims = ""
        if raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) >= 24:
            dims = f"{int.from_bytes(raw[16:20], 'big')}x{int.from_bytes(raw[20:24], 'big')}"
        header = {"kind": "image", "mime": mime, "size": size, "path": str(src), "notes": [note]}
        if dims:
            header["meta"] = {"pixels": dims}
        text = json.dumps(header)
        url = f"data:{mime};base64,{base64.b64encode(raw).decode()}"
        return {"_multimodal": True,
                "content": [{"type": "text", "text": text}, {"type": "text", "text": f"[image: {src.name}]"},
                            {"type": "image_url", "image_url": {"url": url}}],
                "text_summary": f"{text}\n[1 image(s) attached for the model]", "meta": {"path": str(src), "images": 1}}
    if size <= _LOCAL_TEXT_MAX:
        try:
            raw = src.read_bytes()
            if b"\x00" not in raw[:8192]:
                body = raw.decode("utf-8")
                header = {"kind": "text", "size": size, "path": str(src), "notes": [note],
                          "truncated": len(body) > max_chars}
                return json.dumps(header) + "\n\n" + body[:max_chars]
        except (OSError, UnicodeDecodeError):
            pass
    return None


def handle_inspect(params: dict[str, Any], **kwargs: Any) -> Any:
    try:
        src = resolve_path(params.get("path"))
    except ValueError as exc:
        return _err("invalid", str(exc))
    # A relative path means the chat's working directory first (where terminal/read_file put and find files), then the
    # workspace (app chats, whose cwd is the workspace anyway).
    alt = _session_cwd_path(params.get("path"), kwargs.get("task_id") or kwargs.get("session_id"))
    if alt is not None and alt.exists():
        src = alt
    blocked = _read_block(src)
    if blocked:
        return _err("denied", blocked)
    if not src.exists():
        return _err("not_found", f"No such file: {src}")
    out_dir = Path(tempfile.mkdtemp(prefix="inspect-", dir=_tmp_root()))
    args = ["inspect", str(src), "--out-dir", str(out_dir),
            "--max-chars", str(_int(params.get("max_chars"), INSPECT_DEFAULT_CHARS, 1000, MAX_TEXT)),
            "--max-images", str(_int(params.get("max_images"), 8, 0, MAX_TOOL_IMAGES))]
    if isinstance(params.get("pages"), str) and params["pages"].strip():
        args += ["--pages", params["pages"].strip()]
    if params.get("render") is True:
        args.append("--render")
    res = run_toolkit(args, timeout=300)
    if res.get("ok") is False:
        err = res.get("error") if isinstance(res.get("error"), dict) else {}
        if err.get("code") == "unavailable":
            shutil.rmtree(out_dir, ignore_errors=True)
            local = _inspect_local(src, str(err.get("message") or ""), _int(params.get("max_chars"), INSPECT_DEFAULT_CHARS, 1000, MAX_TEXT))
            if local is not None:
                return local
        return json.dumps(res)
    header = {k: res.get(k) for k in ("kind", "mime", "size", "meta", "truncated", "notes") if res.get(k) not in (None, [], {})}
    header["path"] = str(src)
    text = str(res.get("text") or "")
    content: list[dict[str, Any]] = [{"type": "text", "text": json.dumps(header, default=str)[:4000] + ("\n\n" + text if text else "")}]
    shown = 0
    for img in res.get("images") or []:
        url = _data_url(str(img.get("path", "")))
        if not url:
            continue
        cap = str(img.get("caption") or Path(str(img.get("path"))).name)
        content.append({"type": "text", "text": f"[image: {cap}]"})
        content.append({"type": "image_url", "image_url": {"url": url}})
        shown += 1
    shutil.rmtree(out_dir, ignore_errors=True)
    if not shown:
        return content[0]["text"]
    return {"_multimodal": True, "content": content,
            "text_summary": f"{content[0]['text'][:2000]}\n[{shown} image(s) attached for the model]",
            "meta": {"path": str(src), "images": shown}}


# ---------------------------------------------------------------------- file_convert
CONVERT_SCHEMA = {
    "name": "file_convert",
    "description": (
        "Convert a file to another format: Office/OpenDocument ↔ PDF (docx, xlsx, pptx, odt, ods, odp, doc, xls, ppt, "
        "rtf), Markdown/HTML → docx/pdf/epub/odt/html, PDF → png/jpg pages (zip when several), txt or docx, images "
        "between png/jpg/webp/gif/bmp/tiff/ico/pdf (HEIC/AVIF/SVG accepted), csv ↔ xlsx ↔ json ↔ ods, audio/video "
        "(mp3, wav, m4a, ogg, flac, mp4, webm, gif), 3D meshes between stl/obj/glb/ply/off. Returns the output path; "
        "call share_file to give it to the user."),
    "parameters": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Source file (absolute, workspace-relative, or hermes-file:<id>)."},
            "to": {"type": "string", "description": "Target format/extension, e.g. pdf, docx, xlsx, csv, png, mp3, stl."},
            "output_path": {"type": "string", "description": "Optional destination path (default: workspaces/outputs/<name>.<to>)."},
        },
        "required": ["path", "to"],
    },
}


def handle_convert(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    try:
        src = resolve_path(params.get("path"))
    except ValueError as exc:
        return _err("invalid", str(exc))
    to = str(params.get("to") or "").strip().lower().lstrip(".")
    if not to or not to.replace("-", "").isalnum() or len(to) > 10:
        return _err("invalid", "to must be a format such as pdf, docx, png")
    blocked = _read_block(src)
    if blocked:
        return _err("denied", blocked)
    if not src.exists():
        return _err("not_found", f"No such file: {src}")
    out = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
        else _default_out(src, to)
    out.parent.mkdir(parents=True, exist_ok=True)
    return json.dumps(run_toolkit(["convert", str(src), "--to", to, "--out", str(out)], timeout=600))


# ---------------------------------------------------------------------- document_create
DOCUMENT_SCHEMA = {
    "name": "document_create",
    "description": (
        "Create pdf/docx/html/odt/epub/pptx/md from Markdown. pptx: 1 slide per '# ' or '---' (no automatic title slide; use "
        "title_slide:true or a body-less '# Title'). Supports tables, code, links, \\pagebreak, images "
        "![alt](path|hermes-file:<id>). Returns path + slides/slide_titles/pages/outline—check against request, then "
        "call share_file."),
    "parameters": {
        "type": "object",
        "properties": {
            "format": {"type": "string", "enum": ["pdf", "docx", "html", "odt", "epub", "pptx", "md"]},
            "markdown": {"type": "string", "description": "Markdown content."},
            "title": {"type": "string", "description": "Title/filename (heading only when the markdown has no '# ' heading)."},
            "title_slide": {"type": "boolean", "description": "pptx: prepend title slide (ignored if '# ' present)."},
            "output_path": {"type": "string", "description": "Default workspaces/outputs/<title>.<format>."},
        },
        "required": ["format", "markdown"],
    },
}


def handle_document(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    fmt = str(params.get("format") or "").lower()
    if fmt not in DOCUMENT_SCHEMA["parameters"]["properties"]["format"]["enum"]:
        return _err("invalid", "format must be one of pdf, docx, html, odt, epub, pptx, md")
    md = params.get("markdown")
    if not isinstance(md, str) or not md.strip():
        return _err("invalid", "markdown is required")
    title = params.get("title") if isinstance(params.get("title"), str) else None
    md = _inline_md_images(_resolve_md_images(md))
    out = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
        else _default_out(None, fmt, _slug(title) or "document")
    out.parent.mkdir(parents=True, exist_ok=True)
    spec = {"title": title, "markdown": md, "images_base_dir": str(_workspace())}
    if params.get("title_slide") is True:
        spec["title_slide"] = True
    with tempfile.NamedTemporaryFile("w", suffix=".json", dir=_tmp_root(), delete=False, encoding="utf-8") as fh:
        json.dump(spec, fh)
    try:
        return json.dumps(run_toolkit(["create-document", "--format", fmt, "--spec", fh.name, "--out", str(out)], timeout=600))
    finally:
        os.unlink(fh.name)


# ---------------------------------------------------------------------- spreadsheet_create
SPREADSHEET_SCHEMA = {
    "name": "spreadsheet_create",
    "description": (
        "Create xlsx/ods/csv workbook. Cells: values or '=FORMULA' strings. Optional per sheet: header (default true), "
        "freeze ('A2'), col_widths, number_formats ({'B':'#,##0.00'}), charts ([{type:bar|line|pie,title,data,categories,"
        "anchor}]). Formulas are evaluated and returned—quote those values, not mental math. Call share_file after."),
    "parameters": {
        "type": "object",
        "properties": {
            "sheets": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "rows": {"type": "array", "items": {"type": "array", "items": {}}},
                        "header": {"type": "boolean"},
                        "freeze": {"type": "string"},
                        "col_widths": {"type": "object"},
                        "number_formats": {"type": "object"},
                        "charts": {"type": "array", "items": {"type": "object"}},
                    },
                    "required": ["name", "rows"],
                },
            },
            "format": {"type": "string", "enum": ["xlsx", "ods", "csv"]},
            "title": {"type": "string"},
            "output_path": {"type": "string"},
        },
        "required": ["sheets"],
    },
}


def handle_spreadsheet(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    sheets = params.get("sheets")
    if not isinstance(sheets, list) or not sheets:
        return _err("invalid", "sheets must be a non-empty list")
    fmt = str(params.get("format") or "xlsx").lower()
    if fmt not in ("xlsx", "ods", "csv"):
        return _err("invalid", "format must be xlsx, ods or csv")
    title = params.get("title") if isinstance(params.get("title"), str) else None
    out = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
        else _default_out(None, fmt, _slug(title) or "spreadsheet")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".json", dir=_tmp_root(), delete=False, encoding="utf-8") as fh:
        json.dump({"sheets": sheets}, fh)
    try:
        return json.dumps(run_toolkit(["create-spreadsheet", "--spec", fh.name, "--out", str(out), "--format", fmt], timeout=300))
    finally:
        os.unlink(fh.name)


# ---------------------------------------------------------------------- office_edit
OFFICE_EDIT_SCHEMA = {
    "name": "office_edit",
    "description": (
        "Edit an existing Word, PowerPoint or Excel file and keep its formatting (create new ones with document_create "
        "/ spreadsheet_create). operations run in order; numbers are 1-based (slide 3, paragraph 2, table 1, Excel row 5). "
        "Word: replace {find, replace}, set_cell {table, row, col, text}, insert_paragraph {text, after|before: n, or "
        "anchor: text in that paragraph; style?}, append_paragraph {text, style?}, delete_paragraph {paragraph|containing}, "
        "add_table_row {table, values, after?}, delete_table_row {table, row}. PowerPoint: replace {find, replace, "
        "notes?}, add_slide {title?, bullets?, layout?, after?, notes?}, duplicate_slide {slide, after?}, delete_slide "
        "{slide}, move_slide {slide, to}, set_notes {slide, text}. Excel: set_cells {sheet?, cells: {\"B2\": 5, \"C9\": "
        "\"=SUM(C2:C8)\"}}, append_rows {sheet?, rows}, insert_rows {sheet?, before, rows|count}, delete_rows {sheet?, "
        "row, count?}, add_sheet {name, rows?, after?}, delete_sheet {sheet}, rename_sheet {sheet, name}, replace {find, "
        "replace, sheet?}; inserted/deleted rows shift every formula and range that points at them. A bad operation "
        "changes nothing. Read the file with file_inspect first. Returns what changed (replace counts, slide titles, "
        "formula values): check it, then share_file. .doc/.ppt/.xls: file_convert to docx/pptx/xlsx first."),
    "parameters": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "The .docx, .pptx or .xlsx (absolute, workspace-relative, or hermes-file:<id>)."},
            "operations": {"type": "array", "items": {"type": "object"}, "description": "[{op: \"replace\", find, replace}, ...]"},
            "output_path": {"type": "string", "description": (
                "Where to save. Default: the same file when it is in the workspace; a copy in workspaces/outputs for an "
                "attachment (the original upload is kept).")},
            "allow_loss": {"type": "boolean", "description": (
                "Excel only, after the user agreed: save even though content this editor cannot keep (pivot tables, "
                "shapes) is dropped. Use with a new output_path.")},
        },
        "required": ["path", "operations"],
    },
}


def handle_office_edit(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    try:
        src = resolve_path(params.get("path"))
    except ValueError as exc:
        return _err("invalid", str(exc))
    ops = params.get("operations")
    if not isinstance(ops, list) or not ops or not all(isinstance(o, dict) for o in ops):
        return _err("invalid", "operations must be a non-empty list of {op: ...} objects")
    blocked = _read_block(src)
    if blocked:
        return _err("denied", blocked)
    if not src.is_file():
        return _err("not_found", f"No such file: {src}")
    if isinstance(params.get("output_path"), str) and params["output_path"].strip():
        out = resolve_path(params["output_path"])
    elif _workspace().resolve() in src.resolve().parents:
        out = src  # a file Vixi made or the user put in the workspace: edited in place
    else:
        out = _default_out(src, src.suffix.lstrip(".") or "docx")  # an attachment stays as uploaded
    out.parent.mkdir(parents=True, exist_ok=True)
    spec = {"operations": ops}
    if params.get("allow_loss") is True:
        spec["allow_loss"] = True
    with tempfile.NamedTemporaryFile("w", suffix=".json", dir=_tmp_root(), delete=False, encoding="utf-8") as fh:
        json.dump(spec, fh)
    try:
        return json.dumps(run_toolkit(["edit-office", str(src), "--spec", fh.name, "--out", str(out)], timeout=300))
    finally:
        os.unlink(fh.name)


# ---------------------------------------------------------------------- chart_create
CHART_SCHEMA = {
    "name": "chart_create",
    "description": (
        "Draw a chart from data as PNG (or svg/pdf/jpg) without writing code: type bar, barh, line, area, pie, scatter or "
        "histogram (one series of raw numbers, optional bins); labels for the x axis/slices; one or more series {name, values} (scatter: {name, x, y}); optional "
        "title, x_label, y_label, stacked, unit ($ € £ ¥ in front, else after), caption. Returns the image path: embed it in document_create markdown "
        "(![chart](path)) or call share_file to give it to the user. For a chart shown in the chat itself, write a "
        "```chart block with these same fields instead (no tool, interactive)."),
    "parameters": {
        "type": "object",
        "properties": {
            "type": {"type": "string", "enum": ["bar", "barh", "line", "area", "pie", "scatter", "histogram"]},
            "title": {"type": "string"},
            "labels": {"type": "array", "items": {"type": "string"}},
            "series": {"type": "array", "items": {"type": "object", "properties": {
                "name": {"type": "string"}, "values": {"type": "array", "items": {"type": "number"}},
                "x": {"type": "array", "items": {"type": "number"}}, "y": {"type": "array", "items": {"type": "number"}}}}},
            "x_label": {"type": "string"}, "y_label": {"type": "string"},
            "stacked": {"type": "boolean"},
            "unit": {"type": "string"}, "caption": {"type": "string"}, "bins": {"type": "integer"},
            "format": {"type": "string", "enum": ["png", "svg", "pdf", "jpg"]},
            "output_path": {"type": "string", "description": "Optional destination (default: workspaces/outputs/<title>.png)."},
        },
        "required": ["type", "series"],
    },
}


def handle_chart(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    fmt = str(params.get("format") or "png").lower()
    if fmt not in ("png", "svg", "pdf", "jpg"):
        return _err("invalid", "format must be png, svg, pdf or jpg")
    title = params.get("title") if isinstance(params.get("title"), str) else None
    out = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
        else _default_out(None, fmt, _slug(title) or "chart")
    out.parent.mkdir(parents=True, exist_ok=True)
    spec = {k: params[k] for k in ("type", "title", "labels", "series", "x_label", "y_label", "stacked") if k in params}
    with tempfile.NamedTemporaryFile("w", suffix=".json", dir=_tmp_root(), delete=False, encoding="utf-8") as fh:
        json.dump(spec, fh)
    try:
        return json.dumps(run_toolkit(["create-chart", "--spec", fh.name, "--out", str(out)], timeout=120))
    finally:
        os.unlink(fh.name)


# ---------------------------------------------------------------------- archive
ARCHIVE_SCHEMA = {
    "name": "archive",
    "description": (
        "Zip/unzip: action=create bundles files/folders into .zip, .tar.gz or .7z; action=extract unpacks zip, tar(.gz/"
        ".bz2/.xz), 7z, rar, gz (safe: no paths outside the target folder, size-capped); action=list shows the "
        "contents. Returns paths; call share_file to give an archive to the user."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["create", "extract", "list"]},
            "path": {"type": "string", "description": "extract/list: the archive. create: optional destination (.zip/.tar.gz/.7z)."},
            "files": {"type": "array", "items": {"type": "string"}, "description": "create: files or folders to include."},
            "output_path": {"type": "string", "description": "extract: target folder (default next to the archive); create: destination."},
        },
        "required": ["action"],
    },
}


def handle_archive(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    action = params.get("action")
    try:
        if action == "create":
            files = params.get("files")
            if not isinstance(files, list) or not files:
                return _err("invalid", "files is required for create")
            srcs = [str(resolve_path(f)) for f in files]
            for f in srcs:
                blocked = _read_block_tree(Path(f))
                if blocked:
                    return _err("denied", blocked)
            dest_arg = params.get("output_path") or params.get("path")
            out = resolve_path(dest_arg) if isinstance(dest_arg, str) and dest_arg.strip() else _default_out(None, "zip", "archive")
            out.parent.mkdir(parents=True, exist_ok=True)
            return json.dumps(run_toolkit(["archive", "create", "--out", str(out), *srcs], timeout=600))
        src = resolve_path(params.get("path"))
        if action in ("list", "extract"):
            blocked = _read_block(src)
            if blocked:
                return _err("denied", blocked)
        if action == "list":
            return json.dumps(run_toolkit(["archive", "list", str(src)], timeout=120))
        if action == "extract":
            dest = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
                else _workspace() / "extracted" / src.name.split(".")[0]
            dest.mkdir(parents=True, exist_ok=True)
            return json.dumps(run_toolkit(["archive", "extract", str(src), "--out", str(dest)], timeout=600))
    except ValueError as exc:
        return _err("invalid", str(exc))
    return _err("invalid", "action must be create, extract or list")


# ---------------------------------------------------------------------- speech_create
SPEECH_SCHEMA = {
    "name": "speech_create",
    "description": (
        "Turn text into a spoken audio file (mp3, wav, ogg or m4a; offline English voice), e.g. to read a summary "
        "aloud or make a voice-over. Returns the output path; call share_file to give it to the user."),
    "parameters": {
        "type": "object",
        "properties": {
            "text": {"type": "string", "description": "What to say (plain text; long text is fine)."},
            "format": {"type": "string", "enum": ["mp3", "wav", "ogg", "m4a"]},
            "output_path": {"type": "string", "description": "Optional destination (default: workspaces/outputs/speech.<format>)."},
        },
        "required": ["text"],
    },
}


def handle_speech(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    text = params.get("text")
    if not isinstance(text, str) or not text.strip():
        return _err("invalid", "text is required")
    fmt = str(params.get("format") or "mp3").lower()
    if fmt not in ("mp3", "wav", "ogg", "m4a"):
        return _err("invalid", "format must be mp3, wav, ogg or m4a")
    out = resolve_path(params["output_path"]) if isinstance(params.get("output_path"), str) and params["output_path"].strip() \
        else _default_out(None, fmt, "speech")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", dir=_tmp_root(), delete=False, encoding="utf-8") as fh:
        fh.write(text)
    try:
        return json.dumps(run_toolkit(["speak", "--text-file", fh.name, "--out", str(out)], timeout=900))
    finally:
        os.unlink(fh.name)


# ---------------------------------------------------------------------- share_file
SHARE_SCHEMA = {
    "name": "share_file",
    "description": (
        "Deliver a file to the user as a download card (images inline). Call for every created/edited file and put "
        "its returned `markdown` in your reply. Multiple files: call per file or zip first. public:true makes a "
        "no-login download link (only when asked for someone else)."),
    "parameters": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path or hermes-file:<id>."},
            "title": {"type": "string", "description": "Optional display filename."},
            "public": {"type": "boolean", "description": "Create public download link (only if asked)."},
            "expires_in_days": {"type": "integer", "enum": [1, 7, 30], "description": "Public link expiry in days (default 7)."},
        },
        "required": ["path"],
    },
}


def handle_share(params: dict[str, Any], **kwargs: Any) -> str:
    try:
        src = resolve_path(params.get("path"))
    except ValueError as exc:
        return _err("invalid", str(exc))
    body: dict[str, Any] = {"path": str(src)}
    if isinstance(params.get("title"), str) and params["title"].strip():
        body["title"] = params["title"].strip()[:180]
    if kwargs.get("session_id"):
        body["sessionId"] = str(kwargs["session_id"])[:200]
    if params.get("public") is True:
        body["public"] = True
        days = params.get("expires_in_days", 7)
        body["expiresInDays"] = days if days in (1, 7, 30) and not isinstance(days, bool) else 7
    try:
        status, res = client.call("POST", "/files/share", body, timeout=120)
    except client.AgentUnavailable as exc:
        return _err("agent_unavailable", str(exc))
    if status != 200 or not isinstance(res, dict):
        err = (res or {}).get("error") if isinstance(res, dict) else None
        return json.dumps({"ok": False, "error": err or {"code": f"http_{status}", "message": "share failed"}})
    out = {"ok": True, "id": res.get("id"), "name": res.get("name"), "kind": res.get("kind"), "size": res.get("size"),
           "markdown": res.get("markdown"), "note": "Include the markdown text in your reply so the user sees the file."}
    if isinstance(res.get("pages"), int) and res["pages"] > 0:
        # Same unit rule as files.summary: confirms what the user received at no extra cost.
        kind = res.get("kind")
        out["slides" if kind == "presentation" else "sheets" if kind == "spreadsheet" else "pages"] = res["pages"]
    link = res.get("link")
    if isinstance(link, dict) and link.get("url"):
        out["link"] = {"id": link.get("id"), "url": link.get("url"), "expiresAt": link.get("expiresAt")}
        out["note"] = (
            "Include the markdown text in your reply so the user sees the file. Give the user the url: anyone with it "
            f"can download the file, no Vixi account needed. Tell them it expires on {str(link.get('expiresAt') or '')[:10]} "
            "and that they can stop it any time: the link button on the file in the Files panel → Stop sharing, or ask "
            "you to stop sharing it.")
        out["stop"] = (f'To stop sharing this link call file_links with action="stop" and link_id="{link.get("id")}" '
                       "(no search needed); never say a share cannot be undone.")
    elif isinstance(res.get("linkError"), dict):
        err = res["linkError"]
        out["link_error"] = {"code": err.get("code"), "message": err.get("message")}
        out["note"] = (
            "Include the markdown text in your reply so the user sees the file. The file was shared, but the public "
            f"link could not be made: {err.get('message') or 'try again in a moment'}. Tell the user in plain words. "
            f"To try again, call share_file with path hermes-file:{res.get('id')} and public: true (it reuses this file); "
            "if the file already has too many links, use file_links to list or stop one first. Never suggest a "
            "third-party upload service instead.")
    if res.get("kind") == "pdf" and res.get("id"):
        # The exact link syntax, ready to copy: the reader jumps to the page when the user taps a citation.
        out["cite"] = f"[p. 4](hermes-file:{res['id']}#page=4)"
        out["note"] += (" When you summarise this PDF, write every page you cite as a link in exactly this form, "
                        f"with the real number: {out['cite']} (never plain \"(p. 4)\"); the figure or table pages too.")
    return json.dumps(out)


# ---------------------------------------------------------------------- file_links
LINKS_SCHEMA = {
    "name": "file_links",
    "description": (
        "List or stop the public links of the user's files (links made with share_file public: true or from the Files "
        "panel). Use list before making another link for the same file; use stop when the user asks to stop sharing "
        "or revoke a link (stop without link_id stops every link of that file)."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list", "stop"]},
            "link_id": {"type": "string", "description": "The link's id (from share_file or list)."},
            "file": {"type": "string", "description": "hermes-file:<id>, a file id or a link URL, to narrow list or stop."},
        },
        "required": ["action"],
    },
}


def _file_id(v: Any) -> str | None:
    if not isinstance(v, str) or not v.strip():
        return None
    m = re.search(r"f_[a-z2-7]{20}", v)
    return m.group(0) if m else None


def _error_of(status: int, res: Any) -> str:
    err = (res or {}).get("error") if isinstance(res, dict) else None
    return json.dumps({"ok": False, "error": err or {"code": f"http_{status}", "message": "request failed"}})


def handle_links(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    action = params.get("action")
    if action not in ("list", "stop"):
        return _err("invalid", "action must be list or stop")
    link_id = params["link_id"].strip() if isinstance(params.get("link_id"), str) and params["link_id"].strip() else None
    file_arg = params["file"].strip() if isinstance(params.get("file"), str) else ""
    url = file_arg.rstrip("/") if "/s/" in file_arg else None
    fid = None if url else _file_id(file_arg)
    try:
        if action == "list" or (not link_id and url):
            status, res = client.call("GET", "/files/links" + (f"?fileId={fid}" if fid else ""), timeout=30)
            if status != 200:
                return _error_of(status, res)
            links = [x for x in (res or {}).get("links", []) if isinstance(x, dict)] if isinstance(res, dict) else []
            if action == "list":
                return json.dumps({"ok": True, "links": links})
            link_id = next((x.get("id") for x in links if x.get("url") == url), None)
            if not link_id:
                return _err("not_found", "No active link with that URL (it may have expired or been stopped already).")
        if link_id:
            status, res = client.call("DELETE", f"/files/links/{link_id}", timeout=30)
        elif fid:
            status, res = client.call("DELETE", f"/files/links?fileId={fid}", timeout=30)
        else:
            return _err("invalid", "stop needs link_id or file")
    except client.AgentUnavailable as exc:
        return _err("agent_unavailable", str(exc))
    if status != 200:
        return _error_of(status, res)
    return json.dumps({"ok": True, **(res if isinstance(res, dict) else {}),
                       "note": "Sharing stopped: the link no longer works for anyone."})


# ---------------------------------------------------------------------- helpers + registration
def _tmp_root() -> str:
    d = Path(tempfile.gettempdir()) / "hermes-files"
    d.mkdir(parents=True, exist_ok=True)
    return str(d)


def _int(v: Any, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def _slug(s: str | None) -> str:
    if not s:
        return ""
    keep = "".join(c if c.isalnum() or c in "-_ " else " " for c in s).strip()
    return "-".join(keep.split())[:80]


_IMG_RE = None
INLINE_IMAGE_MAX = 8_000_000
INLINE_TOTAL_MAX = 40_000_000


def _inline_md_images(md: str) -> str:
    """Local image targets in Markdown -> ``data:`` URIs. The toolkit runs in the per-worker files service and cannot see
    this volume; ``data:image/*`` targets are the one thing it reads straight from the spec."""
    import base64
    import re

    total = [0]

    def sub(m: "re.Match[str]") -> str:
        target = m.group(2).strip().strip("<>")
        if target.startswith(("data:", "http://", "https://", "ftp://")):
            return m.group(0)
        raw = target[7:] if target.startswith("file://") else target
        try:
            p = Path(raw) if os.path.isabs(raw) else _workspace() / raw
            if not p.is_file() or p.stat().st_size > INLINE_IMAGE_MAX or total[0] + p.stat().st_size > INLINE_TOTAL_MAX:
                return m.group(0)
            mime = mimetypes.guess_type(p.name)[0] or "image/png"
            if not mime.startswith("image/"):
                return m.group(0)
            total[0] += p.stat().st_size
            return f"{m.group(1)}<data:{mime};base64,{base64.b64encode(p.read_bytes()).decode()}>{m.group(3)}"
        except OSError:
            return m.group(0)
    return re.sub(r"(!\[[^\]]*\]\()([^)\s]+|<[^>]+>)((?:\s+\"[^\"]*\")?\))", sub, md)


def _resolve_md_images(md: str) -> str:
    """``hermes-file:<id>`` image/link targets → the stored file's absolute path (the toolkit reads local files)."""
    import re

    def sub(m: "re.Match[str]") -> str:
        try:
            return m.group(1) + str(resolve_path("hermes-file:" + m.group(2))) + ")"
        except ValueError:
            return m.group(0)
    return re.sub(r"(\]\()hermes-file:(f_[a-z2-7]{20})\)", sub, md)


TOOLS = (
    ("file_inspect", INSPECT_SCHEMA, handle_inspect),
    ("file_convert", CONVERT_SCHEMA, handle_convert),
    ("document_create", DOCUMENT_SCHEMA, handle_document),
    ("spreadsheet_create", SPREADSHEET_SCHEMA, handle_spreadsheet),
    ("office_edit", OFFICE_EDIT_SCHEMA, handle_office_edit),
    ("chart_create", CHART_SCHEMA, handle_chart),
    ("archive", ARCHIVE_SCHEMA, handle_archive),
    ("speech_create", SPEECH_SCHEMA, handle_speech),
    ("share_file", SHARE_SCHEMA, handle_share),
    ("file_links", LINKS_SCHEMA, handle_links),
)

SECTION_ID = "hermes-cloud.files"
PROMPT_TOOLS = (
    "Files (Vixi AI). The user can attach any file; attachments arrive in an <attachments> block "
    "(name | type | path | hermes-file:<id>) with images shown to you directly and a text preview of documents. "
    "Use file_inspect(path) to read a file in full or to SEE pages, slides, video frames or 3D models. Attachments "
    "of earlier messages stay on disk at the paths in their <attachments> block and are not shown again: to look at "
    "one again, or at an image you were not shown, call file_inspect on that path; never guess or answer from memory. "
    "When the task depends on an attached image (compare, redraw, match, check against), call file_inspect on it again "
    "whenever you need to look at it: you only see attachments on the turn they were sent. "
    "Use file_convert, document_create (PDF/Word/HTML/EPUB/PowerPoint from Markdown with images), spreadsheet_create "
    "(Excel with formulas/charts), office_edit (change an existing Word/PowerPoint/Excel file), chart_create (PNG charts from data, e.g. to embed in a PDF), archive (zip/unzip), "
    "image_generate (pictures) and speech_create (spoken audio) to process or produce files; prefer these tools over "
    "scripts (they need no approval). LibreOffice, pandoc, ffmpeg and tesseract are not installed on this Vixi: "
    "if a file tool answers 'unavailable', say so and ask the user to try again in a moment. Save outputs "
    "under ~/workspaces/outputs.\n"
)
PROMPT_APP = (
    "To give the user ANY file, call share_file(path) and put the returned markdown in your reply (images show "
    "inline, other files as download cards). Never paste file contents or base64 instead, never just say \"saved at "
    "/path\", and don't use MEDIA: tags. A PDF you share opens in the chat as a reader (pages, search, and a Paper "
    "view with title, abstract, sections and references). To get a research paper the user names, download the PDF "
    "(arXiv: https://arxiv.org/pdf/<id>), share_file it, then summarise it from file_inspect. Cite the pages your "
    "summary rests on as links to the page: [p. 4](hermes-file:<id>#page=4); the user taps one and the reader jumps there. "
    "Only cite pages you read. Keep the answer itself in the chat: tables, key points and sources (a list of links) "
    "go in your reply; a PDF or document is an extra export you offer, never the only place the content lives. For "
    "code you wrote to a file, show the main function or the key part in a code block in your reply too."
)
PROMPT_CHAT_PLATFORM = (
    "On this chat platform, send a file by putting MEDIA:/absolute/path on its own line in your reply (the platform "
    "delivers it as an attachment). share_file is for the Vixi app, except share_file {public: true} when the user "
    "asks for a link someone without Vixi can open: give them the url it returns."
)
APP_PLATFORMS = {"", "api_server", "api-server", "api", "cli", "web", "hermes-cloud"}


def prompt(info: Any = None) -> str:
    platform = str((info or {}).get("platform", "") if hasattr(info, "get") else "").strip().lower()
    return PROMPT_TOOLS + (PROMPT_APP if platform in APP_PLATFORMS else PROMPT_CHAT_PLATFORM)


PROMPT = prompt()


def register(ctx: Any) -> None:
    for name, schema, handler in TOOLS:
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler)
    # No prompt section: SOUL.md says attachments -> file_inspect and files -> share_file; the rest is in the files/*
    # leaves of the capability tree. prompt() stays for the leaves' tests and the chat-platform wording.
