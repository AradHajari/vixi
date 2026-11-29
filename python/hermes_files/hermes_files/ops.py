"""info / inspect / thumb dispatchers."""

from __future__ import annotations

import re
import zipfile
from pathlib import Path
from typing import Any

from .core import Opts, Result
from .sniff import Detected, detect
from .util import ToolError, ensure_dir, save_thumb, sha256_file, tmp_dir

OFFICE_FMTS = {"docx", "doc", "odt", "rtf", "pages", "xlsx", "xlsm", "xls", "ods", "numbers", "pptx", "ppt", "odp", "key"}


def check_input(path: str) -> Path:
    p = Path(path)
    if not p.exists():
        raise ToolError("not_found", f"{path} does not exist")
    if p.is_dir():
        raise ToolError("bad_args", f"{path} is a directory")
    if not p.is_file():
        raise ToolError("bad_args", f"{path} is not a regular file")
    try:
        with open(p, "rb"):
            pass
    except OSError as e:
        raise ToolError("not_found", f"cannot read {path}: {e.strerror}") from e
    return p


# ---------------------------------------------------------------- info

def info(path: str) -> dict[str, Any]:
    p = check_input(path)
    det = detect(p)
    out: dict[str, Any] = {"ok": True, "kind": det.kind, "mime": det.mime, "size": p.stat().st_size, "format": det.fmt}
    try:
        out.update(_fast_dims(p, det))
    except ToolError:
        pass
    except Exception:
        pass
    out["sha256"] = sha256_file(p)
    return out


def _fast_dims(p: Path, det: Detected) -> dict[str, Any]:
    if det.kind == "image":
        from .images import header_info

        h = header_info(p, det)
        return {k: v for k, v in h.items() if k in ("width", "height")}
    if det.fmt == "pdf":
        from .pdf import page_count

        n = page_count(p)
        return {"pages": n} if n else {}
    if det.fmt in ("docx",):
        from .documents import docx_meta_pages

        n = docx_meta_pages(p)
        return {"pages": n} if n else {}
    if det.fmt == "pptx":
        try:
            with zipfile.ZipFile(p) as z:
                n = sum(1 for x in z.namelist() if x.startswith("ppt/slides/slide") and x.endswith(".xml"))
            return {"pages": n} if n else {}
        except Exception:
            return {}
    if det.fmt in ("odt", "odp"):
        try:
            from .documents import _ODF, _safe_xml

            with zipfile.ZipFile(p) as z:
                m = _safe_xml(z.read("meta.xml")[:500_000])
            stat = m.find(".//meta:document-statistic", _ODF)
            v = stat.get(f"{{{_ODF['meta']}}}page-count") if stat is not None else None
            return {"pages": int(v)} if v and v.isdigit() else {}
        except Exception:
            return {}
    if det.fmt in ("xlsx", "xlsm", "ods"):
        # Workbooks report their sheet count as `pages` (the cloud summary labels it "N sheets").
        n = _sheet_count(p, det.fmt)
        return {"pages": n} if n else {}
    if det.kind in ("audio", "video"):
        from .media import media_meta

        m = media_meta(p)
        out = {}
        if m.get("durationS") is not None:
            out["durationS"] = m["durationS"]
        if m.get("width"):
            out["width"], out["height"] = m["width"], m["height"]
        return out
    return {}


_XLSX_SHEET = re.compile(rb"<(?:\w+:)?sheet[\s/]")
_ODS_TABLE = re.compile(rb"<table:table[\s/>]")


def _sheet_count(p: Path, fmt: str) -> int:
    """Sheets in an xlsx/xlsm (xl/workbook.xml) or ods (top-level tables in content.xml, streamed); 0 if unreadable."""
    try:
        with zipfile.ZipFile(p) as z:
            if fmt != "ods":
                return len(_XLSX_SHEET.findall(z.read("xl/workbook.xml")[:5_000_000]))
            n, tail, seen = 0, b"", 0
            with z.open("content.xml") as f:
                while seen < 256_000_000:
                    chunk = f.read(1 << 20)
                    if not chunk:
                        break
                    seen += len(chunk)
                    buf = tail + chunk
                    keep = max(0, len(buf) - 16)  # a tag split across chunks is matched next round
                    n += sum(1 for m in _ODS_TABLE.finditer(buf) if m.start() < keep)
                    tail = buf[keep:]
                n += len(_ODS_TABLE.findall(tail))
            return n
    except Exception:  # noqa: BLE001 - a damaged workbook just has no count
        return 0


# ---------------------------------------------------------------- inspect

def inspect(path: str, opts: Opts) -> dict[str, Any]:
    p = check_input(path)
    det = detect(p)
    opts.out_dir = ensure_dir(opts.out_dir, "inspect")
    res = Result(opts)
    size = p.stat().st_size
    if size == 0:
        res.note("empty file (0 bytes)")
    else:
        _dispatch(p, det, res)
    text, truncated = res.text()
    return {"ok": True, "kind": det.kind, "mime": det.mime, "size": size, "format": det.fmt, "meta": res.meta,
            "text": text, "truncated": truncated, "images": res.images, "notes": res.notes}


def _dispatch(p: Path, det: Detected, res: Result) -> None:
    k = det.kind
    if det.fmt in ("eml", "msg"):
        from .textual import inspect_email

        inspect_email(p, det, res)
    elif k == "image":
        from .images import inspect_image

        inspect_image(p, det, res)
    elif k == "pdf":
        from .pdf import inspect_pdf

        inspect_pdf(p, res)
    elif k == "document":
        from .documents import inspect_document

        inspect_document(p, det, res)
    elif k == "spreadsheet":
        from .sheets import inspect_spreadsheet

        inspect_spreadsheet(p, det, res)
    elif k == "presentation":
        from .slides import inspect_presentation

        inspect_presentation(p, det, res)
    elif k == "audio":
        from .media import inspect_audio

        inspect_audio(p, res)
    elif k == "video":
        from .media import inspect_video

        inspect_video(p, res)
    elif k == "archive":
        from .archives import inspect_archive

        inspect_archive(p, det, res)
    elif k == "model3d":
        from .mesh import inspect_model

        inspect_model(p, det, res)
    elif k == "font":
        from .fonts import inspect_font

        inspect_font(p, det, res)
    elif det.fmt == "sqlite":
        from .textual import inspect_sqlite

        inspect_sqlite(p, res)
    elif det.is_text:
        from .textual import inspect_text

        inspect_text(p, det, res)
    else:
        from .textual import inspect_binary

        inspect_binary(p, det, res)


# ---------------------------------------------------------------- thumb

def thumb(path: str, out: str, size: int = 512) -> dict[str, Any]:
    p = check_input(path)
    det = detect(p)
    size = max(16, min(int(size), 2048))
    outp = Path(out)
    img = None
    if p.stat().st_size == 0:
        raise ToolError("no_thumbnail", "empty file")
    try:
        if det.kind == "image":
            from .images import open_image

            img = open_image(p, det, max_edge=max(size * 2, 1024))
        elif det.kind == "pdf":
            from .pdf import first_page_image

            img = first_page_image(p, size * 2)
        elif det.fmt in OFFICE_FMTS:
            from .documents import to_pdf
            from .pdf import first_page_image

            img = first_page_image(to_pdf(p, timeout=60), size * 2)
        elif det.kind == "video":
            from .media import media_meta, video_frame

            m = media_meta(p)
            if "video" not in m:
                raise ToolError("no_thumbnail", "no video stream")
            img = video_frame(p, (m.get("durationS") or 0) * 0.1, max_edge=size * 2)
        elif det.kind == "model3d":
            from .mesh import load_mesh, render_views

            mesh, _ = load_mesh(p, det)
            img = render_views(mesh, 1, size=max(size, 400))[0][1]
        elif det.kind == "font":
            from .fonts import sample_image

            img = sample_image(p)
    except ToolError as e:
        if e.code in ("timeout", "too_large", "corrupt", "tool_failed", "tool_missing", "encrypted", "unsupported"):
            raise ToolError("no_thumbnail", f"no thumbnail: {e.message}") from e
        raise
    if img is None:
        raise ToolError("no_thumbnail", f"no thumbnail for {det.kind} files")
    r = save_thumb(img, outp, size)
    return {"ok": True, "path": str(outp), "width": r["width"], "height": r["height"]}


__all__ = ["info", "inspect", "thumb", "check_input", "tmp_dir"]
