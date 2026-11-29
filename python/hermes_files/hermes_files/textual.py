"""Text, code, structured data, HTML, email (.eml/.msg), SQLite and unknown binaries."""

from __future__ import annotations

import json
import math
import re
import sqlite3
import time
from pathlib import Path
from typing import Any

from .core import Result
from .sniff import Detected
from .util import ToolError, human_size, md_table, read_text, run, which


def _count_lines(path: Path, cap: int = 512 * 1024 * 1024) -> int:
    n = 0
    read = 0
    last = b"\n"
    with open(path, "rb") as f:
        while read < cap:
            b = f.read(1 << 20)
            if not b:
                break
            n += b.count(b"\n")
            read += len(b)
            last = b[-1:]
    return n + (0 if last == b"\n" else 1)


def inspect_text(path: Path, det: Detected, res: Result) -> None:
    budget = res.opts.max_chars * 4 + 4096
    text, enc, truncated = read_text(path, budget)
    res.meta["encoding"] = enc
    res.meta["lines"] = _count_lines(path)
    if det.kind == "code":
        res.meta["language"] = det.ext or "text"
    fmt = det.fmt
    if fmt == "html":
        from .htmltext import html_to_text

        raw, _, _ = read_text(path, 8 * 1024 * 1024)
        body, title = html_to_text(raw)
        if title:
            res.meta["title"] = title
        res.add(body)
        return
    if fmt == "json" or det.ext == "ipynb":
        _json_meta(path, res, det)
        if det.ext == "ipynb" and res.meta.get("notebook"):
            return
    elif fmt == "yaml":
        _yaml_meta(path, res)
    elif fmt == "xml":
        _xml_meta(path, res)
    res.add(text)
    if truncated:
        res.note("file is larger than the text budget; only the beginning is shown")


def _json_meta(path: Path, res: Result, det: Detected) -> None:
    if path.stat().st_size > 50 * 1024 * 1024:
        return
    try:
        with open(path, "rb") as f:
            data = json.loads(f.read())
    except Exception as e:
        res.meta["valid"] = False
        res.note(f"invalid JSON: {str(e)[:200]}")
        return
    res.meta["valid"] = True
    res.meta["topLevel"] = type(data).__name__
    if isinstance(data, dict):
        res.meta["keys"] = list(data)[:40]
    elif isinstance(data, list):
        res.meta["items"] = len(data)
    if det.ext == "ipynb" and isinstance(data, dict) and isinstance(data.get("cells"), list):
        res.meta["notebook"] = True
        res.meta["cells"] = len(data["cells"])
        for k, cell in enumerate(data["cells"]):
            src = cell.get("source", "")
            src = "".join(src) if isinstance(src, list) else str(src)
            ct = cell.get("cell_type", "")
            block = f"--- cell {k + 1} ({ct}) ---\n" + (f"```\n{src}\n```" if ct == "code" else src)
            outs = []
            for o in cell.get("outputs", [])[:5] if ct == "code" else []:
                t = o.get("text") or (o.get("data") or {}).get("text/plain") or ""
                t = "".join(t) if isinstance(t, list) else str(t)
                if t:
                    outs.append(t[:2000])
                if "image/png" in (o.get("data") or {}):
                    outs.append("[image output]")
            if outs:
                block += "\nOutput:\n" + "\n".join(outs)
            if not res.add(block):
                break


def _yaml_meta(path: Path, res: Result) -> None:
    if path.stat().st_size > 5 * 1024 * 1024:
        return
    try:
        import yaml

        with open(path, "rb") as f:
            docs = list(yaml.safe_load_all(f.read()))
        res.meta["valid"] = True
        res.meta["documents"] = len(docs)
        if docs and isinstance(docs[0], dict):
            res.meta["keys"] = [str(k) for k in list(docs[0])[:40]]
    except Exception as e:
        res.meta["valid"] = False
        res.note(f"invalid YAML: {str(e)[:200]}")


def _xml_meta(path: Path, res: Result) -> None:
    if path.stat().st_size > 20 * 1024 * 1024:
        return
    try:
        from defusedxml import ElementTree as ET

        root = ET.parse(str(path)).getroot()
        res.meta["valid"] = True
        res.meta["root"] = root.tag[:200]
    except Exception as e:
        res.meta["valid"] = False
        res.note(f"XML not parsed: {str(e)[:200]}")


# ---------------------------------------------------------------- email

def inspect_email(path: Path, det: Detected, res: Result) -> None:
    if det.fmt == "msg":
        _msg(path, res)
    else:
        _eml(path, res)


def _eml(path: Path, res: Result) -> None:
    from email import policy
    from email.parser import BytesParser

    from .htmltext import html_to_text

    with open(path, "rb") as f:
        data = f.read(64 * 1024 * 1024)
    try:
        msg = BytesParser(policy=policy.default).parsebytes(data)
    except Exception as e:
        raise ToolError("corrupt", f"cannot parse email: {e}") from e
    hdr = {}
    for k in ("From", "To", "Cc", "Date", "Subject", "Reply-To", "Message-ID"):
        try:
            v = msg.get(k)
        except Exception:
            v = None
        if v:
            hdr[k] = str(v)[:500]
    res.meta["headers"] = hdr
    body = ""
    try:
        part = msg.get_body(preferencelist=("plain", "html"))
        if part is not None:
            content = part.get_content()
            body = html_to_text(content)[0] if part.get_content_subtype() == "html" else content
    except Exception as e:
        res.note(f"body not decoded: {e}")
    atts = []
    try:
        for a in msg.iter_attachments():
            payload = a.get_payload(decode=True) or b""
            atts.append({"name": a.get_filename() or "(unnamed)", "mime": a.get_content_type(), "size": len(payload)})
            if len(atts) >= 200:
                break
    except Exception:
        pass
    res.meta["attachments"] = atts
    head = "\n".join(f"{k}: {v}" for k, v in hdr.items())
    att = ("\n\nAttachments:\n" + "\n".join(f"- {a['name']} ({a['mime']}, {human_size(a['size'])})" for a in atts)) if atts else ""
    res.add(f"{head}\n\n{body.strip()}{att}")


def _msg(path: Path, res: Result) -> None:
    import logging

    logging.getLogger("extract_msg").setLevel(logging.CRITICAL)
    try:
        import extract_msg

        m = extract_msg.openMsg(str(path))
    except Exception as e:
        raise ToolError("corrupt", f"cannot read Outlook message: {e}") from e
    try:
        hdr = {}
        for k, attr in (("From", "sender"), ("To", "to"), ("Cc", "cc"), ("Date", "date"), ("Subject", "subject")):
            try:
                v = getattr(m, attr, None)
            except Exception:
                v = None
            if v:
                hdr[k] = str(v)[:500]
        res.meta["headers"] = hdr
        body = ""
        try:
            body = m.body or ""
        except Exception:
            pass
        if not body.strip():
            try:
                html = m.htmlBody
                if html:
                    from .htmltext import html_to_text

                    body = html_to_text(html)[0]
            except Exception:
                pass
        atts = []
        for a in getattr(m, "attachments", [])[:200]:
            try:
                name = getattr(a, "longFilename", None) or getattr(a, "shortFilename", None) or getattr(a, "name", None) or "(unnamed)"
                data = getattr(a, "data", None)
                size = len(data) if isinstance(data, (bytes, bytearray)) else 0
                atts.append({"name": str(name), "mime": str(getattr(a, "mimetype", None) or ""), "size": size})
            except Exception:
                continue
        res.meta["attachments"] = atts
        head = "\n".join(f"{k}: {v}" for k, v in hdr.items())
        att = ("\n\nAttachments:\n" + "\n".join(f"- {a['name']} ({human_size(a['size'])})" for a in atts)) if atts else ""
        res.add(f"{head}\n\n{body.strip()}{att}")
    finally:
        try:
            m.close()
        except Exception:
            pass


# ---------------------------------------------------------------- SQLite

def inspect_sqlite(path: Path, res: Result) -> None:
    uri = "file:" + str(path.resolve()).replace("?", "%3F").replace("#", "%23") + "?mode=ro&immutable=1"
    try:
        con = sqlite3.connect(uri, uri=True, timeout=1)
    except sqlite3.Error as e:
        raise ToolError("corrupt", f"cannot open SQLite database: {e}") from e
    deadline = time.monotonic() + 30
    con.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 10000)
    try:
        try:
            objs = con.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' "
                               "ORDER BY type, name").fetchall()
        except sqlite3.DatabaseError as e:
            raise ToolError("corrupt", f"not a readable SQLite database: {e}") from e
        tables = [o for o in objs if o[0] == "table"]
        res.meta["tables"] = [t[1] for t in tables][:200]
        res.meta["views"] = [o[1] for o in objs if o[0] == "view"][:200]
        res.meta["indexes"] = sum(1 for o in objs if o[0] == "index")
        for t, name, sql in tables[:40]:
            q = '"' + name.replace('"', '""') + '"'
            try:
                count = con.execute(f"SELECT count(*) FROM {q}").fetchone()[0]
            except sqlite3.Error:
                count = "?"
            block = f"\n## Table {name} ({count} rows)\n```sql\n{(sql or '')[:4000]}\n```"
            try:
                cur = con.execute(f"SELECT * FROM {q} LIMIT 5")
                cols = [d[0] for d in cur.description]
                rows = [[_cell(v) for v in r] for r in cur.fetchall()]
                if rows:
                    block += "\n" + md_table(rows, cols)
            except sqlite3.Error as e:
                block += f"\n(rows not readable: {e})"
            if not res.add(block):
                break
        if len(tables) > 40:
            res.note(f"showing 40 of {len(tables)} tables")
    finally:
        con.close()


def _cell(v: Any) -> str:
    if isinstance(v, bytes):
        return f"<blob {len(v)} bytes>"
    s = "NULL" if v is None else str(v)
    return s if len(s) <= 120 else s[:120] + "…"


# ---------------------------------------------------------------- unknown binary

def inspect_binary(path: Path, det: Detected, res: Result) -> None:
    size = path.stat().st_size
    if size == 0:
        res.note("empty file")
        return
    with open(path, "rb") as f:
        head = f.read(1 << 20)
    if which("file"):
        try:
            desc = run(["file", "-b", "--", str(path)], 10, tool="file").stdout.decode("utf-8", "replace").strip()
            mime = run(["file", "-b", "--mime-type", "--", str(path)], 10, tool="file").stdout.decode().strip()
            res.meta["fileDescription"] = desc[:300]
            res.meta["libmagicMime"] = mime[:100]
        except ToolError:
            pass
    try:
        import puremagic

        guesses = puremagic.magic_string(head[:8192])[:3]
        if guesses:
            res.meta["guesses"] = [{"ext": g.extension, "name": g.name, "mime": g.mime_type} for g in guesses]
    except Exception:
        pass
    res.meta["entropy"] = round(_entropy(head), 3)
    strings = re.findall(rb"[\x20-\x7e]{6,}", head)
    sample = "\n".join(s.decode("ascii")[:200] for s in strings[:300])
    res.meta["head"] = head[:64].hex(" ")
    if sample:
        res.add("Printable strings (first 1 MB):\n" + sample[:8000])
    res.note("binary file of unknown type: showing a type sniff and printable strings")


def _entropy(b: bytes) -> float:
    if not b:
        return 0.0
    counts = [0] * 256
    for x in b:
        counts[x] += 1
    n = len(b)
    return -sum(c / n * math.log2(c / n) for c in counts if c)
