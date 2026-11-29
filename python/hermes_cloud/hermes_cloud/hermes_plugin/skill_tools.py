"""Tools the agent writes for itself: ``skill_tool(action=create|update|run)``.

A learned tool is a skill leaf with code. When the agent solves a new kind of task with code it expects to need again
(a file format, a calculation, an API's quirks), it saves the code as a tool:

    skill_tool(action="create", path="personal/invoice-totals", description="...", code="def run(args): ...",
               input_schema={...}, egress=[], triggers=[...], notes="...")

1. a ``vixi-package/1`` manifest is built (publisher ``agent:local``: no other programs, no secrets, workspace only;
   egress hosts only as declared), every file pinned by sha256 (skill_manifest.py);
2. the review runs (skill_review.py): validation + static scan (secrets, dangerous calls, undeclared egress, prompt
   injection) and then the model review on the Fast model. A rejection comes back with its reasons and saves nothing.
   When the reviewer is unreachable the tool is saved as ``pending``: it shows on the page but never runs until a
   later review approves it (``run`` retries the review first). Nothing runs on the static scan alone;
3. the leaf is written with the existing skill_edit Editor (same validation, embedding, locks), its body ending in a
   generated "Tool" section the user reads on the What Vixi knows page: what it does, how it is called, what it may
   reach, and the review verdict. The package goes to ``<leaf>/scripts/`` (``tool.py``, ``vixi.json``) and the review
   record, sealed with an instance key, to ``<leaf>/scripts/review.json``;
4. ``run`` re-checks the pins and the seal (a tool changed by any other path refuses to run until re-saved and
   re-reviewed) and runs the function in the sandbox (skill_sandbox.py).

The user sees every learned tool as a learned skill and revokes it by deleting it (or locks it so the agent cannot
change it) on the What Vixi knows page; ``knowledge.leaf`` returns the code, permissions and review alongside.
Design: docs/SKILLS-REGISTRY.md "Agent-made skills and tools".
"""
from __future__ import annotations

import ast
import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from typing import Any, Callable

try:
    from . import skill_manifest as mf
    from . import skill_review as rv
    from . import skill_sandbox as sandbox
    from . import skills as sk
except ImportError:
    import skill_manifest as mf  # type: ignore
    import skill_review as rv  # type: ignore
    import skill_sandbox as sandbox  # type: ignore
    import skills as sk  # type: ignore

PKG_DIR = "scripts"
TOOL_FILE = "tool.py"
REVIEW_FILE = "review.json"
CODE_MAX = 24000
NOTES_MAX = 1200
RESULT_MAX_CHARS = 12000
PUBLISHER = "agent:local"
TOOL_SECTION = "## Tool (saved code)"

# set by tests and the eval harness; None -> skill_review.default_reviewer()
_reviewer: Callable | None = None


def set_reviewer(fn: Callable | None) -> None:
    global _reviewer
    _reviewer = fn


def _reviewer_now() -> Callable:
    return _reviewer if _reviewer is not None else rv.default_reviewer()


# ----------------------------------------------------------------------------------------------- the seal
def _key_file() -> Path:
    home = os.environ.get("HERMES_HOME")
    base = Path(home) / ".hermes-cloud" if home else Path(sk.live().root).parent / ".hermes-cloud"
    return base / "skill-tools.key"


def _key() -> bytes:
    f = _key_file()
    try:
        return bytes.fromhex(f.read_text().strip())
    except (OSError, ValueError):
        f.parent.mkdir(parents=True, exist_ok=True)
        k = secrets.token_bytes(32)
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(k.hex())
        return k


def _seal(digest: str, verdict: str) -> str:
    return hmac.new(_key(), f"{digest}|{verdict}".encode(), hashlib.sha256).hexdigest()


def _audit(event: str, **fields: Any) -> None:
    try:
        f = _key_file().with_name("skill-tools-audit.jsonl")
        f.parent.mkdir(parents=True, exist_ok=True)
        with open(f, "a", encoding="utf-8") as fh:
            fh.write(json.dumps({"at": time.time(), "event": event, **fields}, ensure_ascii=False)[:4000] + "\n")
    except OSError:
        pass


# ----------------------------------------------------------------------------------------------- building
def _check_code(code: str) -> str | None:
    if not code.strip():
        return "code is empty"
    if len(code) > CODE_MAX:
        return f"code is {len(code)} chars (max {CODE_MAX}); keep a tool to one job"
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return f"code does not parse: line {exc.lineno}: {exc.msg}"
    for n in tree.body:
        if isinstance(n, ast.FunctionDef) and n.name == "run":
            if len(n.args.args) != 1:
                return "run() takes exactly one argument: the args dict"
            return None
    return "define def run(args): ... returning a JSON-serialisable result"


def build_manifest(name: str, description: str, code: str, input_schema: dict | None, egress: list[str] | None,
                   version: str = "1.0.0", timeout_s: int = 30) -> tuple[dict[str, Any], dict[str, bytes]]:
    files = {TOOL_FILE: code.encode("utf-8")}
    m = {"schema": mf.SCHEMA, "kind": "tool", "name": name, "version": version, "publisher": PUBLISHER,
         "description": " ".join((description or "").split())[: mf.DESC_MAX],
         "permissions": {"network": {"egress": sorted({h.lower().strip() for h in egress or [] if h.strip()})},
                         "filesystem": {"read": [], "write": []}, "exec": False, "secrets": [], "tools": []},
         "entrypoints": {"tool": {"file": TOOL_FILE, "function": "run",
                                  "input_schema": input_schema or {"type": "object"}, "timeout_s": timeout_s}}}
    return mf.pin_files(m, files), files


def _fit(text: str, limit: int) -> str:
    """Whitespace-normalised and cut at a word boundary: a long description is shortened, not refused (the eval found
    16 saves lost to 'description <= 160 chars' AFTER the review had run, each costing the model another turn)."""
    t = " ".join((text or "").split())
    if len(t) <= limit:
        return t
    cut = t[: limit - 1].rsplit(" ", 1)[0].rstrip(",;:-")
    return cut + "…"


def _fit_triggers(triggers) -> list[str]:
    return [_fit(str(x), 120) for x in list(triggers or [])[:16] if str(x).strip()]


def _pkg_name(path: str) -> str:
    n = path.replace("/", "-")[:64].strip("-")
    return n if len(n) >= 3 else f"{n}-tool"


def _args_line(schema: dict[str, Any]) -> str:
    props = schema.get("properties") or {}
    if not props:
        return "{...}"
    req = set(schema.get("required") or [])
    return "{" + ", ".join(f"{k}{'' if k in req else '?'}: {(v or {}).get('type', 'any')}" for k, v in props.items()) + "}"


def _state(review: rv.Review) -> str:
    """approved | pending (reviewer unreachable: saved, not runnable) | rejected."""
    return "pending" if review.verdict == "needs_user" else review.verdict


def tool_section(path: str, m: dict[str, Any], review: rv.Review) -> str:
    ep = m["entrypoints"]["tool"]
    if _state(review) == "pending":
        status = ("Waiting for its security review (the reviewer was unreachable). It will not run until the review "
                  "approves it; the next run retries the review.")
    else:
        status = (f"Reviewed {time.strftime('%Y-%m-%d', time.gmtime(review.at))}: approved by static scan + model "
                  f"review ({(review.model or {}).get('model', 'model')}).")
    lines = [TOOL_SECTION,
             f'Call: `skill_tool(action="run", path="{path}", args={_args_line(ep.get("input_schema") or {})})`.',
             f"Version {m['version']}. " + ". ".join(mf.summarize_permissions(m)) + ". No other programs, no secrets.",
             status,
             f"Code: {PKG_DIR}/{TOOL_FILE}. To change it use skill_tool update (direct edits stop it from running)."]
    return "\n".join(lines)


def _body(notes: str, section: str) -> str:
    notes = (notes or "").strip()
    room = sk.LEAF_BODY_MAX - len(section) - 2
    if len(notes) > room:
        notes = notes[: max(0, room - 3)].rstrip() + "..."
    return (notes + "\n\n" + section).strip() if notes else section


def _split_body(body: str) -> str:
    i = body.find(TOOL_SECTION)
    return body[:i].strip() if i >= 0 else body.strip()


def _write_pkg(leaf_dir: Path, m: dict[str, Any], files: dict[str, bytes], review: rv.Review) -> None:
    d = leaf_dir / PKG_DIR
    d.mkdir(parents=True, exist_ok=True)
    for rel, data in files.items():
        sk._write_atomic(d / rel, data.decode("utf-8"))
    mf.write(d, m)
    rec = review.as_dict()
    rec["verdict"] = _state(review)
    rec["seal"] = _seal(review.digest, rec["verdict"])
    sk._write_atomic(d / REVIEW_FILE, json.dumps(rec, indent=1, ensure_ascii=False, default=str))


def load_tool(leaf_dir: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """(manifest, review record) of a learned tool, or raises SkillError with what is wrong."""
    d = leaf_dir / PKG_DIR
    try:
        m = json.loads((d / mf.MANIFEST_NAME).read_text(encoding="utf-8"))
        rec = json.loads((d / REVIEW_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise sk.SkillError("this skill has no saved tool (create one with skill_tool create)") from None
    return m, rec


def verify_tool(leaf_dir: Path, allow_pending: bool = False) -> tuple[dict[str, Any], dict[str, Any]]:
    """Pins and seal intact, and approved (or, with ``allow_pending``, sealed as waiting for its review)."""
    m, rec = load_tool(leaf_dir)
    d = leaf_dir / PKG_DIR
    files = {}
    for rel in m.get("files") or {}:
        try:
            files[rel] = (d / rel).read_bytes()
        except OSError:
            raise sk.SkillError(f"{rel} is missing; re-save the tool with skill_tool update") from None
    if mf.validate(m, files=files):
        raise sk.SkillError("the tool's files changed outside skill_tool; re-save it with skill_tool update so it is reviewed again")
    digest = mf.package_digest(m)
    states = ("approved", "pending") if allow_pending else ("approved",)
    verdict = rec.get("verdict")
    if rec.get("digest") != digest or verdict not in states \
            or not hmac.compare_digest(str(rec.get("seal", "")), _seal(digest, str(verdict))):
        if verdict == "pending":
            raise sk.SkillError("the tool is waiting for its security review and cannot run yet")
        raise sk.SkillError("the tool has no valid review for this exact code; re-save it with skill_tool update")
    return m, rec


# ----------------------------------------------------------------------------------------------- actions
def create(path: str, description: str, code: str, input_schema: dict | None = None, egress=None, triggers=None,
           notes: str = "", **_: Any) -> dict[str, Any]:
    ed = sk.Editor()
    path = sk._check_path(path)
    if len(path.split("/")) < 2:
        raise sk.SkillError("a tool lives inside a branch: path like '<branch>/<tool-name>'")
    if (ed.root / path).exists():
        raise sk.SkillError(f"{path} exists; use skill_tool update")
    bad = _check_code(code or "")
    if bad:
        raise sk.SkillError(bad)
    description = _fit(description, sk.DESC_MAX)
    triggers = _fit_triggers(triggers)
    if not description:
        raise sk.SkillError("description is required: one line saying when to use the tool")
    m, files = build_manifest(_pkg_name(path), description, code, input_schema, egress)
    review = rv.review(m, files, _reviewer_now())
    _audit("review", path=path, version=m["version"], verdict=review.verdict, reasons=review.reasons[:4],
           scan=review.scan.get("verdict"), model=(review.model or {}).get("model"), usage=(review.model or {}).get("usage"))
    if review.verdict == "rejected":
        return {"ok": False, "error": {"code": "review_" + review.verdict,
                                       "message": "the tool was not saved: " + "; ".join(review.reasons[:6])},
                "review": {"verdict": review.verdict, "reasons": review.reasons, "scan": review.scan.get("findings", [])[:8]}}
    section = tool_section(path, m, review)
    res = ed.create(path, description=description, body=_body(notes, section), triggers=list(triggers or []),
                    tools=["skill_tool"])
    _write_pkg(ed.root / path, m, files, review)
    sk._embed_after_edit(res)
    out = {"ok": True, "created": path, "version": m["version"], "review": _state(review),
           "permissions": mf.summarize_permissions(m), "run": f'skill_tool(action="run", path="{path}", args={{...}})'}
    if _state(review) == "pending":
        out["note"] = ("saved, but the security reviewer is unreachable: the tool will not run until a review approves "
                       "it (run retries the review). Solve the current task without it.")
    return out


def update(path: str, code: str | None = None, description: str | None = None, input_schema: dict | None = None,
           egress=None, triggers=None, notes: str | None = None, **_: Any) -> dict[str, Any]:
    ed = sk.Editor()
    t = ed.live.tree()
    p = t.resolve(path)
    if p is None or t.nodes[p]["kind"] != "leaf":
        raise sk.SkillError(f"no tool {path!r}")
    refusal = sk.lock_refusal("update", {"path": p}, t)
    if refusal:
        return {"ok": False, "error": {"code": "locked", "message": refusal}}
    leaf_dir = ed.root / p
    old, _ = load_tool(leaf_dir)
    old_ep = old["entrypoints"]["tool"]
    old_code = (leaf_dir / PKG_DIR / TOOL_FILE).read_text(encoding="utf-8") if code is None else code
    bad = _check_code(old_code)
    if bad:
        raise sk.SkillError(bad)
    eg = mf.permissions_of(old)["egress"] if egress is None else egress
    description = None if description is None else (_fit(description, sk.DESC_MAX) or None)
    triggers = None if triggers is None else _fit_triggers(triggers)
    m, files = build_manifest(old["name"], description if description is not None else old["description"], old_code,
                              input_schema if input_schema is not None else old_ep.get("input_schema"), eg)
    diff = mf.permission_diff(old, m)
    m["version"] = mf.bump(old["version"], "minor" if diff["escalation"] else "patch")
    m = mf.pin_files(m, files)
    review = rv.review(m, files, _reviewer_now())
    _audit("review", path=p, version=m["version"], verdict=review.verdict, reasons=review.reasons[:4],
           escalation=diff["added"], model=(review.model or {}).get("model"), usage=(review.model or {}).get("usage"))
    if review.verdict == "rejected":
        return {"ok": False, "error": {"code": "review_" + review.verdict,
                                       "message": "the tool was not changed: " + "; ".join(review.reasons[:6])},
                "review": {"verdict": review.verdict, "reasons": review.reasons}}
    node = t.nodes[p]
    keep_notes = _split_body(node.get("text") or "") if notes is None else notes
    res = ed.update(p, description=description, body=_body(keep_notes, tool_section(p, m, review)), triggers=triggers)
    _write_pkg(leaf_dir, m, files, review)
    sk._embed_after_edit(res)
    return {"ok": True, "updated": p, "version": m["version"], "review": _state(review),
            "new_permissions": diff["added"] or None}


def run_tool(path: str, args: Any = None, session_id: str = "", **_: Any) -> dict[str, Any]:
    t = sk.live().tree()
    p = t.resolve(path)
    if p is None or t.nodes[p]["kind"] != "leaf":
        raise sk.SkillError(f"no tool {path!r} (skill_find to look for one)")
    leaf_dir = sk.live().root / p
    m, rec = verify_tool(leaf_dir, allow_pending=True)
    if rec.get("verdict") == "pending":
        blocked = _retry_review(p, leaf_dir, m)
        if blocked:
            return blocked
    ep = m["entrypoints"]["tool"]
    if args is not None and not isinstance(args, dict):
        raise sk.SkillError("args: an object")
    res = sandbox.run(leaf_dir / PKG_DIR / ep["file"], ep.get("function", "run"), args or {},
                      egress=mf.permissions_of(m)["egress"], timeout_s=int(ep.get("timeout_s", 30)))
    if sk.skill_usage is not None:
        try:
            sk.skill_usage.record(p, session_id=session_id, via="tool")
        except Exception:  # noqa: BLE001 - usage is a ranking hint only
            pass
    out = {"ok": bool(res.get("ok")), "path": p, "version": m["version"], "wall_s": res.get("wall_s")}
    if res.get("ok"):
        text = json.dumps(res.get("result"), ensure_ascii=False, default=str)
        out["result"] = res.get("result") if len(text) <= RESULT_MAX_CHARS else text[:RESULT_MAX_CHARS] + "...[truncated]"
    else:
        out["error"] = {"code": "tool_failed", "message": str(res.get("error"))[:1000]}
    if res.get("log"):
        out["log"] = res["log"][-1500:]
    return out


def _retry_review(p: str, leaf_dir: Path, m: dict[str, Any]) -> dict[str, Any] | None:
    """A pending tool: review it now. None when approved (and re-sealed), else the refusal to return."""
    d = leaf_dir / PKG_DIR
    files = {rel: (d / rel).read_bytes() for rel in m.get("files") or {}}
    review = rv.review(m, files, _reviewer_now())
    _audit("review", path=p, version=m["version"], verdict=review.verdict, retry=True, reasons=review.reasons[:4],
           model=(review.model or {}).get("model"), usage=(review.model or {}).get("usage"))
    if review.verdict == "needs_user":
        return {"ok": False, "path": p, "error": {"code": "review_pending", "message": (
            "this tool is still waiting for its security review (the reviewer is unreachable), so it cannot run; "
            "solve the task without it for now")}}
    _write_pkg(leaf_dir, m, files, review)
    ed = sk.Editor()
    t = ed.live.tree()
    if review.ok and not sk.lock_refusal("update", {"path": p}, t):
        try:
            body = _body(_split_body(t.nodes[p].get("text") or ""), tool_section(p, m, review))
            sk._embed_after_edit(ed.update(p, body=body))
        except sk.SkillError:
            pass   # the Tool section text is informational; review.json is the record
    if not review.ok:
        return {"ok": False, "path": p, "error": {"code": "review_rejected", "message": (
            "the security review rejected this tool, so it will not run: " + "; ".join(review.reasons[:4]))}}
    return None


SCHEMA = {
    "name": "skill_tool",
    "description": (
        "Save code you wrote as a reusable tool, or run a saved one. create: path '<branch>/<name>', description (when "
        "to use it), code defining def run(args) -> JSON result (Python stdlib; no other programs, no secrets), "
        "input_schema, egress (internet hosts it needs, else none), triggers, notes. Saving runs a security review; a "
        "refusal says why. run: path + args. update: path + changed fields. Find tools with skill_find."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["create", "update", "run"]},
            "path": {"type": "string", "description": "e.g. \"personal/invoice-totals\"."},
            "description": {"type": "string"},
            "code": {"type": "string", "description": "Python: def run(args): ... return result"},
            "input_schema": {"type": "object", "description": "JSON schema of args."},
            "egress": {"type": "array", "items": {"type": "string"}, "description": "Host names it calls, e.g. api.example.com."},
            "triggers": {"type": "array", "items": {"type": "string"}},
            "notes": {"type": "string", "description": "When and how to use it; pitfalls."},
            "args": {"type": "object", "description": "run: the arguments."},
        },
        "required": ["action", "path"],
    },
}


def handle(params, session_id: str = "", **kwargs) -> str:
    del kwargs
    p = dict(params or {})
    action = str(p.pop("action", "") or "").lower()
    fn = {"create": create, "update": update, "run": run_tool}.get(action)
    if fn is None:
        return json.dumps({"ok": False, "error": {"code": "bad_action", "message": "action: create, update or run"}})
    try:
        if action == "run":
            res = run_tool(str(p.get("path") or ""), p.get("args"), session_id=str(session_id or ""))
        else:
            res = fn(**p)
        return json.dumps(res, ensure_ascii=False, default=str)
    except sk.SkillError as exc:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": str(exc)}})
    except TypeError as exc:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": f"missing or unknown argument: {exc}"}})
    except OSError as exc:
        return json.dumps({"ok": False, "error": {"code": "io", "message": str(exc)[:200]}})


def describe(leaf_dir: Path) -> dict[str, Any] | None:
    """For the What Vixi knows page (knowledge.leaf): code, permissions and review of a learned tool, or None."""
    try:
        m, rec = load_tool(leaf_dir)
    except sk.SkillError:
        return None
    try:
        verify_tool(leaf_dir)
        valid = True
    except sk.SkillError:
        valid = False
    try:
        verify_tool(leaf_dir, allow_pending=True)
        intact = True
    except sk.SkillError:
        intact = False
    try:
        code = (leaf_dir / PKG_DIR / m["entrypoints"]["tool"]["file"]).read_text(encoding="utf-8")
    except (OSError, KeyError):
        code = ""
    return {"version": m.get("version"), "permissions": mf.summarize_permissions(m), "code": code[:CODE_MAX],
            "review": {"verdict": rec.get("verdict") if intact else "changed", "reasons": rec.get("reasons", [])[:6],
                       "at": rec.get("at"), "model": (rec.get("model") or {}).get("model"),
                       "risk": (rec.get("model") or {}).get("risk"),
                       "warnings": [f.get("rule") for f in (rec.get("scan") or {}).get("findings", [])][:8]},
            "runnable": valid}


def register(ctx) -> None:
    ctx.register_tool(name="skill_tool", toolset="hermes_cloud", schema=SCHEMA, handler=handle)
