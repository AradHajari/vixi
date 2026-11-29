"""Spreadsheets: XLSX/XLSM (openpyxl, formulas + cached values), XLS (xlrd), ODS/Numbers (LibreOffice -> XLSX),
CSV/TSV. Each sheet becomes a Markdown table with column letters and row numbers."""

from __future__ import annotations

import csv
import datetime as _dt
import io
from pathlib import Path
from typing import Any

from .core import Result, zip_guard
from .sniff import Detected
from .util import ToolError, libreoffice_convert, md_table, read_text, tmp_dir

MAX_ROWS = 200
MAX_COLS = 30
MAX_SHEETS = 30


def col_letter(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _fmt(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, float):
        if v.is_integer() and abs(v) < 1e15:
            return str(int(v))
        return repr(round(v, 10))
    if isinstance(v, (_dt.datetime, _dt.date, _dt.time)):
        return v.isoformat()
    s = str(v)
    return s if len(s) <= 300 else s[:300] + "…"


def _emit_sheet(res: Result, title: str, grid: list[list[str]], total_rows: int, total_cols: int,
                first_row: int = 1) -> bool:
    ncols = min(max((len(r) for r in grid), default=0), MAX_COLS)
    total_cols = max(total_cols, ncols)
    header = ["#"] + [col_letter(c) for c in range(ncols)]
    rows = [[str(first_row + k)] + (r + [""] * ncols)[:ncols] for k, r in enumerate(grid)]
    dims = f"{total_rows} rows × {total_cols} cols"
    body = md_table(rows, header) if rows else "(empty sheet)"
    notes = []
    if total_rows > len(grid):
        notes.append(f"showing first {len(grid)} of {total_rows} rows")
    if total_cols > ncols:
        notes.append(f"showing first {ncols} of {total_cols} columns")
    tail = ("\n_" + "; ".join(notes) + "_") if notes else ""
    return res.add(f"\n## Sheet: {title} ({dims})\n\n{body}{tail}")


def _xlsx(path: Path, res: Result, label_fmt: str = "xlsx") -> None:
    import openpyxl

    zip_guard(path)
    try:
        wb_f = openpyxl.load_workbook(str(path), read_only=True, data_only=False)
        wb_v = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    except Exception as e:
        raise ToolError("corrupt", f"cannot read workbook: {e}") from e
    try:
        names = wb_f.sheetnames
        res.meta["sheets"] = names[:200]
        try:
            dn = list(wb_f.defined_names.keys())[:50]
            if dn:
                res.meta["definedNames"] = dn
        except Exception:
            pass
        formulas = 0
        for si, name in enumerate(names):
            if si >= MAX_SHEETS:
                res.note(f"showing first {MAX_SHEETS} of {len(names)} sheets")
                break
            wf, wv = wb_f[name], wb_v[name]
            if getattr(wf, "sheet_state", "visible") != "visible":
                name = f"{name} [hidden]"
            try:
                max_r, max_c = wf.max_row or 0, wf.max_column or 0
            except Exception:
                max_r = max_c = 0
            if not hasattr(wf, "iter_rows"):  # chartsheet
                res.add(f"\n## Sheet: {name} (chart sheet)")
                continue
            grid: list[list[str]] = []
            it_v = wv.iter_rows(max_row=MAX_ROWS, max_col=MAX_COLS, values_only=True)
            for row_f in wf.iter_rows(max_row=MAX_ROWS, max_col=MAX_COLS, values_only=True):
                row_v = next(it_v, ())
                out = []
                for k, f in enumerate(row_f):
                    if isinstance(f, str) and f.startswith("="):
                        formulas += 1
                        cached = row_v[k] if k < len(row_v) else None
                        out.append(f"{f} → {_fmt(cached)}" if cached is not None else f)
                    elif f is not None and type(f).__name__ == "ArrayFormula":
                        formulas += 1
                        out.append(f"{{={getattr(f, 'text', '')}}}")
                    else:
                        out.append(_fmt(f))
                grid.append(out)
            while grid and not any(grid[-1]):
                grid.pop()
            used = max((max((k + 1 for k, v in enumerate(r) if v != ""), default=0) for r in grid), default=0)
            grid = [r[:used] for r in grid]
            if not _emit_sheet(res, name, grid, max(max_r, len(grid)), max_c):
                res.note("text budget reached; later sheets omitted")
                break
        res.meta["formulas"] = formulas
        if label_fmt == "xlsm" or _has_vba(path):
            res.meta["macros"] = True
            res.note("workbook contains VBA macros (not executed)")
    finally:
        wb_f.close()
        wb_v.close()


def _has_vba(path: Path) -> bool:
    import zipfile

    try:
        with zipfile.ZipFile(path) as z:
            return "xl/vbaProject.bin" in z.namelist()
    except Exception:
        return False


def _xls(path: Path, res: Result) -> None:
    import xlrd

    try:
        book = xlrd.open_workbook(str(path), on_demand=True)
    except Exception as e:
        raise ToolError("corrupt", f"cannot read XLS: {e}") from e
    try:
        names = book.sheet_names()
        res.meta["sheets"] = names[:200]
        for si, name in enumerate(names[:MAX_SHEETS]):
            sh = book.sheet_by_index(si)
            grid = []
            for r in range(min(sh.nrows, MAX_ROWS)):
                row = []
                for c in range(min(sh.ncols, MAX_COLS)):
                    cell = sh.cell(r, c)
                    v = cell.value
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        try:
                            v = xlrd.xldate.xldate_as_datetime(v, book.datemode)
                        except Exception:
                            pass
                    row.append(_fmt(v) if cell.ctype != xlrd.XL_CELL_EMPTY else "")
                grid.append(row)
            if not _emit_sheet(res, name, grid, sh.nrows, sh.ncols):
                break
        res.note(".xls shows cell values (formulas are not available in this format reader)")
    finally:
        book.release_resources()


def _delimited(path: Path, det: Detected, res: Result) -> None:
    text, enc, truncated = read_text(path, 20 * 1024 * 1024)
    res.meta["encoding"] = enc
    delim = "\t" if det.fmt == "tsv" else None
    if delim is None:
        try:
            delim = csv.Sniffer().sniff(text[:20000], delimiters=",;\t|").delimiter
        except csv.Error:
            delim = ","
    res.meta["delimiter"] = delim
    reader = csv.reader(io.StringIO(text), delimiter=delim)
    grid: list[list[str]] = []
    total = 0
    max_cols = 0
    try:
        for row in reader:
            total += 1
            max_cols = max(max_cols, len(row))
            if len(grid) < MAX_ROWS:
                grid.append([c if len(c) <= 300 else c[:300] + "…" for c in row[:MAX_COLS]])
    except csv.Error as e:
        res.note(f"CSV parse stopped: {e}")
    if truncated:
        res.note("file larger than 20 MB; row count covers the first 20 MB only")
    res.meta["rows"] = total
    res.meta["columns"] = max_cols
    _emit_sheet(res, path.name, grid, total, max_cols)


def inspect_spreadsheet(path: Path, det: Detected, res: Result) -> None:
    fmt = det.fmt
    if fmt in ("xlsx", "xlsm"):
        _xlsx(path, res, fmt)
    elif fmt == "xls":
        _xls(path, res)
    elif fmt in ("csv", "tsv"):
        _delimited(path, det, res)
    elif fmt in ("ods", "numbers"):
        try:
            conv = libreoffice_convert(path, "xlsx", tmp_dir("lo-xlsx"), timeout=max(30, min(120, res.opts.time_left() - 20)))
        except ToolError as e:
            if fmt == "ods":
                _ods_pandas(path, res)
                res.note(f"LibreOffice unavailable ({e.message}); values only")
                return
            raise
        _xlsx(conv, res)
    else:
        raise ToolError("unsupported", f"unsupported spreadsheet format {fmt}")
    if res.opts.render and fmt not in ("csv", "tsv"):
        from .documents import render_via_pdf

        render_via_pdf(path, res, label="page")


def _ods_pandas(path: Path, res: Result) -> None:
    import pandas as pd

    zip_guard(path)
    sheets = pd.read_excel(str(path), engine="odf", sheet_name=None, header=None, nrows=MAX_ROWS)
    res.meta["sheets"] = list(sheets)[:200]
    for name, df in list(sheets.items())[:MAX_SHEETS]:
        grid = [[_fmt(None if (isinstance(v, float) and v != v) else v) for v in row[:MAX_COLS]]
                for row in df.itertuples(index=False)]
        if not _emit_sheet(res, str(name), grid, len(df), df.shape[1]):
            break
