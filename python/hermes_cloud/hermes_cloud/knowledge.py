"""What Vixi knows: the user's own view and control of the memory tree and the skills tree (contract:
docs/handoffs/knowledge-api-2026-10-29.md).

* Memory: the same ``MemoryTree`` the gateway's memory tool uses (vixi-memory/store.py, loaded from the image or the
  repo), so validation, the secret scan and the cross-process lock are shared.
* Skills: ``$HERMES_HOME/skills`` through hermes_plugin/skills.py (``Tree`` for the nesting and learned flags,
  ``Editor`` for edits). Only learned leaves (agent-made or agent-edited) can change; an edited shipped leaf can be
  reverted to the image's version.
* Every change is journaled (store.append_edit) so a chat that is already open sees it on its next turn. A change
  that can alter the frozen system prompt (the skills index) also pokes ``on_prompt_change`` (prompt_sources.py: open
  chats rebuild their prompt once, upstream's ``hermes sessions refresh-prompts``).
* Lock: a learned leaf the user locks cannot be changed by the agent. The record is upstream's (``locked`` in
  ``skills/.usage.json``, keyed by the leaf's directory name), written through upstream's own API by ``upstream_ops.py``
  in Hermes' venv (this sidecar has no upstream to import); upstream's write guards and the plugin's skill_edit enforce it.
* Memory review (F3, vixi-memory/sweep.py): about every 3 months the app offers a review; Vixi proposes merges,
  corrections and removals (rules + one Fast-model call through the instance's model proxy) and the user approves each.
  Approved removals go to the archive (restorable), never deleted.
* Reset moves ``memories/`` (and, with scope memory+skills, every non-shipped or changed skill file) into
  ``.hermes-cloud/trash/<id>/``: outside both trees, so no memory or skill tool reads it. One undo within 7 days.
"""
from __future__ import annotations

import contextlib
import importlib
import json
import logging
import os
import shutil
import sys
import threading
import time
import types
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs

from .hermes_plugin import skills as sk
from .hermes_plugin.fast_model import fast_model

log = logging.getLogger("hermes_cloud.knowledge")

TRASH_DAYS = 7
IMPORT_MAX_FACTS = 5000      # one import file: more is refused, not half-read silently
# what the memory keeps beside the tree (in <home>/.hermes-cloud): moved with it on a reset, back with it on an undo
MEMORY_SIDE_FILES = ("memory-graph.json", "memory-vectors.json", "memory-superseded.json")
PROMPT_OPS = ("skill_", "reset", "undo_reset", "import")  # journal ops that can change the skills index in the prompt
UpstreamOps = Callable[[list[str]], "tuple[int, str]"]
CONFIRM = "RESET"
SCOPES = ("memory", "memory+skills")
_SKIP = {"__pycache__", ".DS_Store", "INDEX.md", "index.json"}


def _plugin_dir() -> Path:
    env = os.environ.get("HERMES_CLOUD_MEMORY_PLUGIN")
    for c in ([Path(env)] if env else []) + [Path(os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")) / "plugins/vixi-memory",
                                              Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory"]:
        if (c / "store.py").is_file():
            return c
    raise RuntimeError("vixi-memory store.py not found")


def load_store():
    """store.py as ``vixi_memory_pkg.store`` (a bare package, so its relative textsearch import works and the plugin's
    gateway-only ``__init__`` is never run here)."""
    if "vixi_memory_pkg.store" in sys.modules:
        return sys.modules["vixi_memory_pkg.store"]
    pkg = types.ModuleType("vixi_memory_pkg")
    pkg.__path__ = [str(_plugin_dir())]
    sys.modules["vixi_memory_pkg"] = pkg
    return importlib.import_module("vixi_memory_pkg.store")


class KnowledgeError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _files(root: Path) -> dict[str, Path]:
    """Skill files by relative path, as skills_sync sees them (dot paths and caches skipped)."""
    out: dict[str, Path] = {}
    if not root.is_dir():
        return out
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if p.is_file() and not any(x in _SKIP or x.startswith(".") for x in rel.parts):
            out[rel.as_posix()] = p
    return out


def _same(a: Path, b: Path) -> bool:
    try:
        return a.read_bytes() == b.read_bytes()
    except OSError:
        return False


def _copy(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.kn-new")
    shutil.copy2(src, tmp)
    os.replace(tmp, dest)


class Knowledge:
    def __init__(self, home: Path, shipped: Path | None = None, on_activity=None, upstream: UpstreamOps | None = None,
                 on_prompt_change: Callable[[], None] | None = None) -> None:
        self.home = Path(home)
        self.upstream = upstream
        self.on_prompt_change = on_prompt_change or (lambda: None)
        self.store = load_store()
        self.tree = self.store.MemoryTree(self.home / "memories")
        self.shipped = Path(shipped) if shipped else sk.shipped_root()
        self.live = sk.Live(self.home / "skills")
        self.on_activity = on_activity or (lambda: None)

    # ------------------------------------------------------------------ helpers
    @property
    def trash(self) -> Path:
        return self.home / ".hermes-cloud" / "trash"

    def _journal(self, op: str, **fields: Any) -> None:
        try:
            self.store.append_edit(self.home, {"op": op, **fields})
        except OSError as exc:
            log.warning("knowledge journal write failed: %s", exc)
        if op.startswith(PROMPT_OPS):
            try:
                self.on_prompt_change()
            except Exception:  # noqa: BLE001 - the edit landed; open chats still get the journal note
                log.warning("knowledge: prompt refresh poke failed", exc_info=True)

    def _mem(self, fn, *a, **kw):
        try:
            return fn(*a, **kw)
        except self.store.MemoryError as exc:
            raise KnowledgeError(404 if exc.code == "not_found" else 400, exc.code, exc.message) from None

    def _skill(self, fn, *a, **kw):
        try:
            return fn(*a, **kw)
        except sk.SkillError as exc:
            msg = str(exc)
            raise KnowledgeError(404 if msg.startswith("no ") else 400, "invalid", msg) from None

    def _rows(self, path: str = "") -> dict[str, list[dict[str, Any]]]:
        """node -> its facts as the API shows them: date, text, plain source, and the memory metadata (id, tier,
        sensitivity, until, mention_count, last_edited_at, last_used_at, links ...). One pass over the tree
        (MemoryTree.rows); old clients ignore the extra keys."""
        out: dict[str, list[dict[str, Any]]] = {}
        for r in self.tree.rows(path):
            out.setdefault(r["path"], []).append({k: v for k, v in r.items() if k != "path"})
        return out

    def _facts_under(self, path: str) -> list[str]:
        return [r["text"] for r in self.tree.rows(path)]

    # ------------------------------------------------------------------ memory: read
    def mem_node(self, path: str, rows: dict[str, list[dict[str, Any]]] | None = None) -> dict[str, Any]:
        t = self.tree
        rows = self._rows(path) if rows is None else rows
        f = t.file(path)
        kids = [self.mem_node(k, rows) for k in t.children(path)]
        facts = rows.get(path, [])
        return {"path": path, "name": path.rsplit("/", 1)[-1], "summary": t.summary_of(t._read(f)) if f.is_file() else "",
                "facts": facts, "count": len(facts) + sum(k["count"] for k in kids), "children": kids}

    def memory(self) -> dict[str, Any]:
        outline = self.tree.outline()      # first: the day's consolidation runs here, the rows below are what it left
        rows = self._rows()
        tree = [self.mem_node(p, rows) for p in self.tree.children("")]
        return {"tree": tree, "outline": outline, "facts": sum(n["count"] for n in tree), "undo": self.undo_state(),
                "archived": len(self.tree.archive.rows())}

    def node(self, path: str) -> dict[str, Any]:
        path = self._mem(self.store.check_path, path)
        if not self.tree.file(path).is_file() and not (self.tree.root / path).is_dir():
            raise KnowledgeError(404, "not_found", f"no memory node {path!r}")
        return {"node": self.mem_node(path)}

    def search(self, q: str) -> dict[str, Any]:
        return {"results": [{"path": r["path"], "text": r["fact"], "date": r.get("date", ""),
                             **({"archived": r["archived"]} if r.get("archived") else {})}
                            for r in self.tree.search(q, k=20)["facts"]]}

    # ------------------------------------------------------------------ memory: what is no longer current
    def archive(self) -> dict[str, Any]:
        """Facts that left the live memory by themselves (expired, replaced by a newer value, merged, an idle project):
        the user can read them, bring one back or delete it for good."""
        return {"archived": self.tree.archived()}

    def restore_fact(self, key: str) -> dict[str, Any]:
        if not (key or "").strip():
            raise KnowledgeError(400, "invalid", "id is required")
        res = self._mem(self.tree.restore, key)
        self._journal("fact_add", path=res["path"], text=res["fact"])
        return {"node": self.mem_node(res["path"]), "archived": self.tree.archived()}

    def delete_archived(self, key: str) -> dict[str, Any]:
        row = self.tree.archive.take(key or "")
        if row is None:
            raise KnowledgeError(404, "not_found", "no archived fact with that id")
        return {"ok": True, "archived": self.tree.archived()}

    def fact_meta(self, path: str, text: str, sensitivity: str, until: Any, keep: Any) -> dict[str, Any]:
        """The user's settings for one fact: sensitivity, the day it is for, keep for good."""
        if keep is not None and not isinstance(keep, bool):
            raise KnowledgeError(400, "invalid", "keep: true or false")
        if until is not None and not isinstance(until, str):
            raise KnowledgeError(400, "invalid", "until: YYYY-MM-DD or an empty string")
        res = self._mem(self.tree.set_meta, path, text, sensitivity or "", until, keep)
        return {"node": self.mem_node(res["path"])}

    # ------------------------------------------------------------------ memory: review (sweep.py)
    @property
    def sweep(self):
        return importlib.import_module(self.store.__name__.rsplit(".", 1)[0] + ".sweep")

    def review_status(self) -> dict[str, Any]:
        return self.sweep.status(self.tree, self.home)

    def review_run(self, wait: bool = False) -> dict[str, Any]:
        """Start a review (proposals only; nothing changes). In the background unless ``wait``: one model call per
        ~120 facts can take a while. A second start while one runs returns the running status."""
        if not self.sweep.set_running(self.home, True):     # one is running (a stale flag does not count: sweep.running)
            return self.sweep.status(self.tree, self.home)

        def go() -> None:
            try:
                self.sweep.run(self.tree, self.home, complete=review_model())
            except Exception:  # noqa: BLE001 - the review is a nicety: log, clear the flag
                log.warning("memory review failed", exc_info=True)
            finally:
                if self.sweep.load(self.home).get("running"):
                    self.sweep.set_running(self.home, False)
        if wait:
            go()
        else:
            threading.Thread(target=go, name="memory-review", daemon=True).start()
        return self.sweep.status(self.tree, self.home)

    def review_apply(self, approve: Any, dismiss: Any) -> dict[str, Any]:
        if not isinstance(approve or [], list) or not isinstance(dismiss or [], list):
            raise KnowledgeError(400, "invalid", "approve and dismiss: lists of proposal ids")
        res = self._mem(self.sweep.apply, self.tree, self.home, [str(x) for x in approve or []],
                        [str(x) for x in dismiss or []])
        for e in res["edits"]:
            self._journal(e.pop("op"), **e)
        return {**self.sweep.status(self.tree, self.home), "applied": len(res["edits"])}

    def review_snooze(self, days: Any) -> dict[str, Any]:
        try:
            n = int(days or 30)
        except (TypeError, ValueError):
            raise KnowledgeError(400, "invalid", "days: a number") from None
        self.sweep.snooze(self.home, n)
        return self.sweep.status(self.tree, self.home)

    def review_swap(self, pid: str) -> dict[str, Any]:
        self._mem(self.sweep.swap_resolve, self.home, pid)
        return self.sweep.status(self.tree, self.home)

    # ------------------------------------------------------------------ memory: edit
    def add_fact(self, path: str, text: str) -> dict[str, Any]:
        if not (path or "").strip():
            raise KnowledgeError(400, "bad_path", "path is required")
        # exact: the user's own words into the node they chose; never dedups across nodes or replaces another fact
        res = self._mem(self.tree.remember, text, path, source="user", exact=True)
        self._journal("fact_add", path=res["path"], text=" ".join(text.split()))
        return {"node": self.mem_node(res["path"])}

    def edit_fact(self, path: str, text: str, new_text: str) -> dict[str, Any]:
        if not " ".join((new_text or "").split()):
            raise KnowledgeError(400, "empty", "new_text is required (delete the fact instead)")
        res = self._mem(self.tree.update, path, text, new_text, source="user", exact=True)
        self._journal("fact_edit", path=res["path"], text=text, new=" ".join(new_text.split()))
        return {"node": self.mem_node(res["path"])}

    def delete_fact(self, path: str, text: str) -> dict[str, Any]:
        if not (text or "").strip():
            raise KnowledgeError(400, "empty", "text is required")
        res = self._mem(self.tree.forget, path, text)
        self._journal("fact_delete", path=res["path"], text=text)
        return {"node": self.mem_node(res["path"])}

    def move_fact(self, path: str, text: str, to_path: str) -> dict[str, Any]:
        res = self._mem(self.tree.move, path, to_path, text)
        self._journal("fact_move", path=self.store.check_path(path), to=res["to"], text=text)
        return {"ok": True, "to": res["to"]}

    def edit_node(self, path: str, summary: str) -> dict[str, Any]:
        res = self._mem(self.tree.describe, path, summary)
        self._journal("node_edit", path=res["path"], summary=res["summary"])
        return {"node": self.mem_node(res["path"])}

    def delete_node(self, path: str) -> dict[str, Any]:
        path = self._mem(self.store.check_path, path)
        facts = self._facts_under(path)
        res = self._mem(self.tree.forget, path, "", recursive=True)
        self._journal("node_delete", path=path, facts=facts[:200])
        return {"ok": True, "deleted": res["deleted"]}

    def move_node(self, path: str, to_path: str) -> dict[str, Any]:
        res = self._mem(self.tree.move, path, to_path)
        self._journal("node_move", path=res["moved"], to=res["to"])
        return {"ok": True, "to": res["to"]}

    def merge(self, path: str, into: str) -> dict[str, Any]:
        res = self._mem(self.tree.merge, path, into)
        self._journal("merge", path=res["merged"], to=res["into"])
        return {"node": self.mem_node(res["into"])}

    # ------------------------------------------------------------------ export / import
    def export(self, fmt: str) -> tuple[str, bytes, str]:
        day = date.today().isoformat()
        t = self.tree
        nodes = []
        rows = self._rows()
        for n in t.nodes():
            nodes.append({"path": n, "summary": t.summary_of(t._read(t.file(n))), "facts": rows.get(n, [])})
        tree = self.live.tree()
        learned = [{"path": p, "text": sk._read(Path(tree.nodes[p]["file"]))} for p in tree.leaves if tree.nodes[p].get("learned")]
        if fmt == "json":
            body = json.dumps({"format": "vixi-memory", "version": 2, "exported": _iso(time.time()), "memory": nodes,
                               "archived": t.archived(), "skills": learned}, ensure_ascii=False, indent=1)
            return f"vixi-memory-{day}.json", body.encode(), "application/json"
        lines = ["# What Vixi knows about you", f"Exported {day} from Vixi AI.", "", "## Memory", ""]
        if not nodes:
            lines.append("(nothing remembered)")
        for n in nodes:
            lines.append(f"### {n['path']}")
            if n["summary"]:
                lines.append(f"_{n['summary']}_")
            for f in n["facts"]:
                where = " (added by you)" if f["source"] == "user" else f" (learned in chat {f['source']})" if f["source"] else ""
                lines.append(f"- {f['date']} {f['text']}{where}")
            lines.append("")
        lines += ["## Skills learned with you", ""]
        if not learned:
            lines.append("(none)")
        for s in learned:
            lines += [f"### {s['path']}", "```markdown", s["text"].rstrip(), "```", ""]
        return f"vixi-memory-{day}.md", ("\n".join(lines) + "\n").encode(), "text/markdown; charset=utf-8"

    def import_(self, data: Any) -> dict[str, Any]:
        if not isinstance(data, dict) or data.get("format") != "vixi-memory":
            raise KnowledgeError(400, "invalid", "not a Vixi memory export (JSON with format: vixi-memory)")
        added, skills_added, skipped = 0, 0, []
        for n in data.get("memory") or []:
            if not isinstance(n, dict):
                continue
            path = str(n.get("path") or "")
            for f in n.get("facts") or []:
                if not isinstance(f, dict):
                    continue
                if added >= IMPORT_MAX_FACTS:
                    skipped.append(f"more than {IMPORT_MAX_FACTS} facts: the rest was not imported")
                    break
                try:
                    day = str(f.get("date") or "")
                    try:
                        date.fromisoformat(day)
                    except ValueError:
                        day = ""
                    # what an export carries comes back: how private the fact is, the day it is for, its English
                    # rendering (the source label is cleaned by the store: a file cannot write metadata fields)
                    r = self.tree.remember(str(f.get("text") or ""), path, source=str(f.get("source") or "import"),
                                           today=day or None, exact=True, sensitivity=str(f.get("sensitivity") or ""),
                                           until=str(f.get("until") or ""), english=str(f.get("english") or ""))
                    added += 0 if r.get("duplicate") else 1
                except self.store.MemoryError as exc:
                    skipped.append(f"{path}: {exc.message}"[:200])
            try:
                if n.get("summary") and not self.tree.summary_of(self.tree._read(self.tree.file(path))):
                    self.tree.describe(path, str(n["summary"]))
            except self.store.MemoryError:
                pass
        # the archive of an export comes back as an archive (history stays history: it is not turned into live facts)
        back = []
        for r in (data.get("archived") or [])[:1000]:
            if not isinstance(r, dict) or not str(r.get("text") or "").strip():
                continue
            text = " ".join(str(r["text"]).split())[:self.store.FACT_MAX_CHARS]
            if self.store.scan_secret(text) or self.store.scan_secret(str(r.get("replaced_by") or "")):
                skipped.append("archived fact refused (looks like a secret or an instruction)")
                continue
            try:
                node = self.store.check_path(str(r.get("path") or "about"))
            except self.store.MemoryError:
                node = "about"
            back.append({"id": "", "n": node, "f": text, "d": str(r.get("date") or "")[:10],
                         "why": r.get("why") if r.get("why") in ("expired", "replaced", "merged", "project") else "expired",
                         "by": " ".join(str(r.get("replaced_by") or "").split())[:self.store.FACT_MAX_CHARS]})
        if back:
            with self._mem_lock():
                self.tree.archive.add(back)
        ed = sk.Editor(self.live)
        for s in data.get("skills") or []:
            if not isinstance(s, dict):
                continue
            path = str(s.get("path") or "")
            try:
                fm, body = sk.parse_frontmatter(str(s.get("text") or ""), path, strict=False)
                ed.create(path, str(fm.get("description") or ""), body, name=str(fm.get("name") or ""),
                          triggers=fm.get("triggers"), tools=fm.get("tools"), related=fm.get("related"))
                skills_added += 1
            except sk.SkillError as exc:
                skipped.append(f"skill {path}: {exc}"[:200])
        self._journal("import", facts=added, skills=skills_added)
        return {"ok": True, "facts": added, "skills": skills_added, "skipped": skipped[:50]}

    # ------------------------------------------------------------------ reset / undo
    def purge(self) -> None:
        if not self.trash.is_dir():
            return
        cutoff = time.time() - TRASH_DAYS * 86400
        for d in self.trash.iterdir():
            try:
                at = json.loads((d / "manifest.json").read_text(encoding="utf-8")).get("at", 0)
            except (OSError, ValueError):
                at = d.stat().st_mtime
            if at < cutoff:
                shutil.rmtree(d, ignore_errors=True)

    def undo_state(self) -> dict[str, Any] | None:
        self.purge()
        best = None
        for d in self.trash.glob("reset-*") if self.trash.is_dir() else []:
            try:
                m = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if best is None or m["at"] > best["at"]:
                best = m
        if best is None:
            return None
        return {"id": best["id"], "at": _iso(best["at"]), "scope": best["scope"], "expires": _iso(best["at"] + TRASH_DAYS * 86400)}

    def reset(self, scope: str, confirm: str) -> dict[str, Any]:
        if scope not in SCOPES:
            raise KnowledgeError(400, "invalid", "scope: memory or memory+skills")
        if confirm != CONFIRM:
            raise KnowledgeError(400, "confirm", f"type {CONFIRM} to confirm")
        now = time.time()
        rid = f"reset-{int(now * 1000)}"
        dest = self.trash / rid
        dest.mkdir(parents=True, exist_ok=False)
        os.chmod(self.trash, 0o700)
        manifest: dict[str, Any] = {"id": rid, "at": now, "scope": scope, "memory": False,
                                    "skills": {"removed": [], "replaced": [], "restored": []}}
        facts = self._facts_under_all()
        mem = self.home / "memories"
        with self._mem_lock():
            if mem.is_dir():
                os.replace(mem, dest / "memories")      # the facts and their archive (memories/.archive.jsonl)
                manifest["memory"] = True
            mem.mkdir(parents=True, exist_ok=True)
            # what the memory learned beside the facts goes with them: links and usage, vectors, and the previous
            # release's replaced values (plain text): a reset leaves nothing of the old memory in place
            for name in MEMORY_SIDE_FILES:
                side = self.home / ".hermes-cloud" / name
                if side.is_file():
                    (dest / "side").mkdir(exist_ok=True)
                    os.replace(side, dest / "side" / name)
        if scope == "memory+skills":
            manifest["skills"] = self._reset_skills(dest / "skills")
        (dest / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        self._journal("reset", id=rid, scope=scope, facts=facts[:200])
        log.info("knowledge reset %s: %d facts, skills %s", scope, len(facts), {k: len(v) for k, v in manifest["skills"].items()})
        return {"ok": True, "undo": self.undo_state()}

    def _facts_under_all(self) -> list[str]:
        t = self.tree
        return [f for n in t.nodes() for _, f, _ in t.facts_of(t._read(t.file(n)))] + [r["f"] for r in t.archive.rows()]

    @contextlib.contextmanager
    def _mem_lock(self):
        """The store's flock, held around a whole-directory swap."""
        lock = self.tree.lock_file()
        lock.parent.mkdir(parents=True, exist_ok=True)
        with open(lock, "a") as fh:
            try:
                import fcntl
                fcntl.flock(fh, fcntl.LOCK_EX)
            except (ImportError, OSError):
                pass
            yield

    def _reset_skills(self, dest: Path) -> dict[str, list[str]]:
        """Live tree back to exactly what the image ships; whatever differs goes to ``dest``."""
        root = self.live.root
        live, shipped = _files(root), _files(self.shipped)
        out: dict[str, list[str]] = {"removed": [], "replaced": [], "restored": []}
        for rel, p in live.items():
            if rel not in shipped and sk.is_bundled(rel):
                continue  # upstream's own catalogue, never learned with the user
            if rel not in shipped:
                _copy(p, dest / rel)
                p.unlink()
                out["removed"].append(rel)
            elif not _same(p, shipped[rel]):
                _copy(p, dest / rel)
                _copy(shipped[rel], p)
                out["replaced"].append(rel)
        for rel, src in shipped.items():
            if rel not in live:
                _copy(src, root / rel)
                out["restored"].append(rel)
        for d in sorted((x for x in root.rglob("*") if x.is_dir()), key=lambda x: len(x.parts), reverse=True):
            try:
                names = [n for n in os.listdir(d) if not n.startswith(".")]
                if names in ([], ["DESCRIPTION.md"]) and not (self.shipped / d.relative_to(root)).is_dir():
                    shutil.rmtree(d)
            except OSError:
                pass
        self.live.invalidate()
        return out

    def undo_reset(self, rid: str) -> dict[str, Any]:
        d = self.trash / str(rid or "")
        if not rid or "/" in rid or not (d / "manifest.json").is_file():
            raise KnowledgeError(409, "no_undo", "nothing to undo (it was undone already or is older than 7 days)")
        m = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
        mem = self.home / "memories"
        if m.get("memory") and (d / "memories").is_dir():
            since = d / "since-reset"
            with self._mem_lock():
                if mem.is_dir():
                    os.replace(mem, since)
                os.replace(d / "memories", mem)
                for name in MEMORY_SIDE_FILES:
                    if (d / "side" / name).is_file():
                        os.replace(d / "side" / name, self.home / ".hermes-cloud" / name)
            if since.is_dir():  # facts learned after the reset join the restored tree
                newer = self.store.MemoryTree(since)
                for n in newer.nodes():
                    for day, text, src in newer.facts_of(newer._read(newer.file(n))):
                        try:
                            self.tree.remember(text, n, source=self.store.tiering.unpack(src)[0], today=day, exact=True)
                        except self.store.MemoryError:
                            pass
        s = m.get("skills") or {}
        root = self.live.root
        for rel in s.get("restored", []):
            (root / rel).unlink(missing_ok=True)
        for rel in s.get("removed", []) + s.get("replaced", []):
            if (d / "skills" / rel).is_file():
                _copy(d / "skills" / rel, root / rel)
        if s.get("restored"):
            for rel in s["restored"]:
                sk._prune_empty(root, (root / rel).parent)
        self.live.invalidate()
        shutil.rmtree(d, ignore_errors=True)
        self._journal("undo_reset", id=rid)
        return {"ok": True}

    # ------------------------------------------------------------------ skills
    def _skill_node(self, tree: sk.Tree, path: str, shipped: dict[str, Path], locks: frozenset[str]) -> dict[str, Any]:
        n = tree.nodes[path]
        if n["kind"] == "leaf":
            edited = bool(n.get("learned")) and f"{path}/SKILL.md" in shipped
            return {"path": path, "kind": "leaf", "name": n["name"], "description": n["description"], "tools": n["tools"],
                    "learned": bool(n.get("learned")), "edited": edited, "locked": sk.is_locked(path, locks), "children": [],
                    **(sk.skill_usage.info(path) if sk.skill_usage else {})}
        kids = [self._skill_node(tree, c, shipped, locks) for c in n["children"] if c in tree.nodes]
        return {"path": path, "kind": "branch", "name": n["name"], "description": n["description"], "tools": n["tools"],
                "learned": any(k["learned"] for k in kids), "edited": False, "locked": False, "children": kids}

    def skills_tree(self) -> dict[str, Any]:
        tree = self.live.tree()
        shipped = _files(self.shipped)
        locks = sk.locked_names(self.live.root)
        top = [self._skill_node(tree, n["path"], shipped, locks) for n in tree.top()]
        return {"tree": top, "learned": sum(1 for p in tree.leaves if tree.nodes[p].get("learned"))}

    def _leaf(self, path: str) -> tuple[sk.Tree, str, dict]:
        tree = self.live.tree()
        p = tree.resolve(path or "")
        if p is None or tree.nodes[p]["kind"] != "leaf":
            raise KnowledgeError(404, "not_found", f"no skill {path!r}")
        return tree, p, tree.nodes[p]

    def leaf(self, path: str) -> dict[str, Any]:
        tree, p, n = self._leaf(path)
        fm, body = sk.parse_frontmatter(sk._read(Path(n["file"])), p, strict=False)
        orig = self.shipped / p / "SKILL.md"
        edited = bool(n.get("learned")) and orig.is_file()
        out = {"path": p, "name": n["name"], "description": n["description"], "tools": n["tools"], "triggers": n["triggers"],
               "related": n["related"], "body": body.strip(), "learned": bool(n.get("learned")), "edited": edited,
               "locked": sk.is_locked(p, root=self.live.root)}
        if edited:
            out["original"] = sk.parse_frontmatter(sk._read(orig), p, strict=False)[1].strip()
        if n.get("learned"):  # a tool the agent saved: its code, what it may reach, and its review (skill_tools.py)
            try:
                from .hermes_plugin import skill_tools
                tool = skill_tools.describe(Path(n["file"]).parent)
            except Exception:  # noqa: BLE001 - the leaf itself still shows
                tool = None
            if tool:
                out["tool"] = tool
        return {"leaf": out}

    def _learned(self, path: str) -> str:
        _, p, n = self._leaf(path)
        if not n.get("learned"):
            raise KnowledgeError(400, "read_only", "this skill ships with Vixi and is read-only; only skills learned with you can change")
        return p

    def edit_skill(self, path: str, body: Any = None, description: Any = None, name: Any = None) -> dict[str, Any]:
        p = self._learned(path)
        self._skill(sk.Editor(self.live).update, p, description=description, body=body, name=name or None)
        self._journal("skill_edit", path=p)
        return self.leaf(p)

    def move_skill(self, path: str, to_path: str) -> dict[str, Any]:
        p = self._learned(path)
        locked = sk.is_locked(p, root=self.live.root)
        res = self._skill(sk.Editor(self.live).move, p, to_path)
        old, new = _key(p), _key(res["to"])
        if locked and old != new:  # the lock is keyed by directory name: it follows the leaf to its new name
            self._upstream_ok("lock", new)
            self._release(old)
        self._journal("skill_move", path=p, to=res["to"])
        return {"ok": True, "to": res["to"]}

    def delete_skill(self, path: str) -> dict[str, Any]:
        p = self._learned(path)
        locked = sk.is_locked(p, root=self.live.root)
        self._skill(sk.Editor(self.live).delete, p)
        if locked:
            self._release(_key(p), verb="forget")
        self._journal("skill_delete", path=p)
        return {"ok": True}

    # ------------------------------------------------------------------ skills: lock (upstream `hermes curator lock`)
    def _upstream_ok(self, verb: str, name: str) -> dict[str, Any]:
        if self.upstream is None:
            raise KnowledgeError(503, "unavailable", "locking is not available right now")
        code, out = self.upstream([verb, name])
        try:
            res = json.loads(out.strip().splitlines()[-1]) if out.strip() else {}
        except (ValueError, IndexError):
            res = {}
        if code != 0 or not res.get("ok"):
            log.warning("knowledge: upstream %s %s failed (%s): %s", verb, name, code, out[-300:])
            raise KnowledgeError(503, "unavailable", "the lock could not be saved; try again in a moment")
        return res

    def _release(self, name: str, verb: str = "unlock") -> None:
        """Drop the lock on directory name ``name`` unless another leaf still carries that name (locks are per name)."""
        if any(_key(lp) == name for lp in self.live.tree().leaves):
            return
        try:
            self._upstream_ok(verb, name)
        except KnowledgeError:
            pass  # the leaf is gone or renamed either way; a stale record only matters if the name comes back

    def lock_skill(self, path: str, locked: bool) -> dict[str, Any]:
        """Lock a learned leaf, or unlock any leaf (a reverted or reset leaf keeps its lock until the user lifts it)."""
        p = self._learned(path) if locked else self._leaf(path)[1]
        if sk.is_locked(p, root=self.live.root) != bool(locked):
            self._upstream_ok("lock" if locked else "unlock", _key(p))
            self._journal("skill_lock" if locked else "skill_unlock", path=p)
        return self.leaf(p)

    def revert_skill(self, path: str) -> dict[str, Any]:
        p = self._learned(path)
        src = self.shipped / p
        if not (src / "SKILL.md").is_file():
            raise KnowledgeError(400, "invalid", "this skill was made with you, not shipped: there is no original to revert to (delete it instead)")
        live = self.live.root / p
        for rel, f in _files(live).items():
            if not (src / rel).is_file():
                f.unlink()
        for rel, f in _files(src).items():
            _copy(f, live / rel)
        self.live.invalidate()
        self._journal("skill_revert", path=p)
        return self.leaf(p)

    # ------------------------------------------------------------------ HTTP
    def handle(self, method: str, path: str, body: bytes) -> tuple[int, dict[str, str], bytes]:
        p = path.split("?", 1)[0].rstrip("/")
        q = {k: v[0] for k, v in parse_qs(path.split("?", 1)[1]).items()} if "?" in path else {}
        try:
            data = json.loads(body) if body else {}
        except ValueError:
            return _resp(400, {"error": {"code": "invalid", "message": "invalid JSON"}})
        if not isinstance(data, dict):
            data = {}
        g = lambda k: data.get(k) if data.get(k) is not None else q.get(k)  # noqa: E731
        s = lambda k: str(g(k) or "")  # noqa: E731
        if method != "GET":
            self.on_activity()
        try:
            r = self._route(method, p, g, s, data)
        except KnowledgeError as exc:
            return _resp(exc.status, {"error": {"code": exc.code, "message": exc.message}})
        except OSError as exc:
            log.warning("knowledge %s %s: %s", method, p, exc)
            return _resp(500, {"error": {"code": "io", "message": str(exc)[:200]}})
        except (ValueError, KeyError, TypeError, AttributeError) as exc:   # a malformed file or manifest: an answer, not a crash
            log.warning("knowledge %s %s: bad data: %r", method, p, exc)
            return _resp(400, {"error": {"code": "invalid", "message": "that could not be read"}})
        if isinstance(r, tuple):
            name, payload, ctype = r
            return 200, {"content-type": ctype, "content-disposition": f'attachment; filename="{name}"'}, payload
        return _resp(200, r)

    def _route(self, method: str, p: str, g, s, data: dict):
        M = method
        if p == "/hermes-cloud/memory" and M == "GET":
            return self.memory()
        if p == "/hermes-cloud/memory/node":
            if M == "GET":
                return self.node(s("path"))
            if M == "PATCH":
                return self.edit_node(s("path"), s("summary"))
            if M == "DELETE":
                return self.delete_node(s("path"))
        if p == "/hermes-cloud/memory/search" and M == "GET":
            return self.search(s("q"))
        if p == "/hermes-cloud/memory/fact":
            if M == "POST":
                return self.add_fact(s("path"), s("text"))
            if M == "PATCH":
                return self.edit_fact(s("path"), s("text"), s("new_text"))
            if M == "DELETE":
                return self.delete_fact(s("path"), s("text"))
        if p == "/hermes-cloud/memory/fact/meta" and M == "PATCH":
            return self.fact_meta(s("path"), s("text"), s("sensitivity"), g("until"), g("keep"))
        if p == "/hermes-cloud/memory/archive":
            if M == "GET":
                return self.archive()
            if M == "DELETE":
                return self.delete_archived(s("id"))
        if p == "/hermes-cloud/memory/archive/restore" and M == "POST":
            return self.restore_fact(s("id"))
        if p == "/hermes-cloud/memory/fact/move" and M == "POST":
            return self.move_fact(s("path"), s("text"), s("to_path"))
        if p == "/hermes-cloud/memory/move" and M == "POST":
            return self.move_node(s("path"), s("to_path"))
        if p == "/hermes-cloud/memory/merge" and M == "POST":
            return self.merge(s("path"), s("into"))
        if p == "/hermes-cloud/memory/export" and M == "GET":
            return self.export("json" if s("format") == "json" else "md")
        if p == "/hermes-cloud/memory/import" and M == "POST":
            return self.import_(data)
        if p == "/hermes-cloud/memory/review":
            if M == "GET":
                return self.review_status()
            if M == "POST":
                return self.review_run(wait=g("wait") is True)
        if p == "/hermes-cloud/memory/review/apply" and M == "POST":
            return self.review_apply(g("approve"), g("dismiss"))
        if p == "/hermes-cloud/memory/review/snooze" and M == "POST":
            return self.review_snooze(g("days"))
        if p == "/hermes-cloud/memory/review/swap" and M == "POST":
            return self.review_swap(s("id"))
        if p == "/hermes-cloud/memory/reset" and M == "POST":
            return self.reset(s("scope"), s("confirm"))
        if p == "/hermes-cloud/memory/reset/undo" and M == "POST":
            return self.undo_reset(s("id"))
        if p == "/hermes-cloud/skills/tree" and M == "GET":
            return self.skills_tree()
        if p == "/hermes-cloud/skills/leaf":
            if M == "GET":
                return self.leaf(s("path"))
            if M == "PATCH":
                return self.edit_skill(s("path"), body=g("body"), description=g("description"), name=g("name"))
            if M == "DELETE":
                return self.delete_skill(s("path"))
        if p == "/hermes-cloud/skills/move" and M == "POST":
            return self.move_skill(s("path"), s("to_path"))
        if p == "/hermes-cloud/skills/revert" and M == "POST":
            return self.revert_skill(s("path"))
        if p == "/hermes-cloud/skills/lock" and M == "POST":
            flag = g("locked")
            if not isinstance(flag, bool):
                raise KnowledgeError(400, "invalid", "locked: true or false")
            return self.lock_skill(s("path"), flag)
        raise KnowledgeError(404, "not_found", f"{M} {p}")


REVIEW_MODEL = "gemini-3.8-flash"


def review_model():
    """``complete(system, user)`` on the instance's own model proxy (the plan's Fast model: the same
    route edu.py's guard uses), or None when the proxy is not configured (the review then has the rule proposals)."""
    url = os.environ.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/")
    key = os.environ.get("HERMES_MODEL_KEY", "").strip()
    if not url or not key:
        return None
    import urllib.error  # noqa: PLC0415
    import urllib.request  # noqa: PLC0415
    model = os.environ.get("HERMES_MEMORY_REVIEW_MODEL", "").strip() or fast_model(REVIEW_MODEL)

    def complete(system: str, user: str) -> tuple[str, dict[str, int]]:
        body = {"model": model, "max_tokens": 1500, "system": system, "messages": [{"role": "user", "content": user}],
                "thinking": {"type": "disabled"}}
        for attempt in range(2):
            req = urllib.request.Request(url + "/v1/messages", json.dumps(body).encode(), {
                "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json",
                "x-vixi-task": "memory_review"})
            try:
                with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310 - the instance's own proxy
                    out = json.loads(r.read().decode())
                u = out.get("usage") or {}
                return ("".join(c.get("text", "") for c in out.get("content") or [] if c.get("type") == "text"),
                        {"input": int(u.get("input_tokens") or 0), "output": int(u.get("output_tokens") or 0)})
            except urllib.error.HTTPError as exc:
                if exc.code == 400 and attempt == 0:      # a route that does not take "thinking": ask without it
                    body.pop("thinking", None)
                    continue
                raise
        raise RuntimeError("unreachable")
    return complete


def _key(path: str) -> str:
    """A leaf's lock key: its directory name (upstream keys skill records by directory name)."""
    return path.rstrip("/").rsplit("/", 1)[-1]


def _resp(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload, ensure_ascii=False).encode()
