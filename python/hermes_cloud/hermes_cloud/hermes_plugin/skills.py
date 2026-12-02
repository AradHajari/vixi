"""The capability tree: skills (how-to leaves) organised as branches, with the tools each leaf uses.

Format and skeleton: docs/skills-tree-spec.md. Shipped tree: images/hermes-user/rootfs/opt/hermes-cloud/skills, copied
to ``$HERMES_HOME/skills`` at boot by skills_sync.py (which keeps the agent's own edits). The live tree is
``$HERMES_HOME/skills``: shipped leaves, leaves the agent made with ``skill_edit`` (or upstream ``skill_manage``), and
nothing else (upstream's bundled skills are pruned at boot).

Tools:
- ``skill_find(query?, path?, k?)``: no arguments -> the top branches; ``path`` of a branch -> its children with
  their tools; ``path`` (or name) of a leaf -> the leaf text plus compact signatures of its tools; ``query`` -> the
  best leaves ranked over the whole tree (textsearch.Index: BM25F, typos, other languages), and the best leaf's
  text when the match is clear, so one call usually suffices.
- ``skill_edit(action, path, ...)``: create, update, patch, move, split, delete leaves and describe branches in the
  live tree; validated (strict frontmatter, size caps, unique names, no secrets); the next lookup sees the change.

The system prompt carries only ``render_index()``: one line per top branch (prompt_shape.py puts it where upstream
would list every skill).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

try:
    from . import embed, textsearch
except ImportError:  # loaded as a top-level module by build scripts / tests
    import textsearch  # type: ignore
    try:
        import embed  # type: ignore
    except ImportError:
        embed = None  # type: ignore

try:
    from . import skill_usage
except ImportError:  # top-level load: usage tracking is optional there
    try:
        import skill_usage  # type: ignore
    except ImportError:
        skill_usage = None  # type: ignore

SHIPPED_TREE = os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud") + "/skills"
BUNDLED_TREE = os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes") + "/skills"   # upstream's own catalogue; a copy upstream seeds is not learned with the user
SUPPORT_DIRS = frozenset(("references", "templates", "assets", "scripts", "__pycache__"))
LEAF_BODY_MAX = 2400
DESC_MAX = 160
BRANCH_BODY_MAX = 600
MAX_DEPTH = 4                     # branch levels + leaf
TOP_K = 3
# skill_find(query) opens the best leaf (returns its text in the same call) only when the match is clear. Calibrated on
# images/hermes-user/tests/skill-find-eval.tsv + skill-find-negatives.txt (the tuning sets, never the bench report set):
# <= 2 % wrong opens on the positives, ~0 opens on chit-chat / world-knowledge questions.
OPEN_FLOOR = 19.8                 # absolute: the best leaf's score... (18.0 -> 18.5 at 67 leaves, -> 19.8 at 91: idf grows with N)
OPEN_KEY_FLOOR = 2.85             # (2.85 at 91 leaves) ...and the idf of query words found in the leaf's own naming fields (name, path,
                                  # triggers, description, tools): "what is 45 divided by 9" scores on body words only
OPEN_MARGIN = 1.3                 # best/second score ratio that makes the best leaf clear on its own...
OPEN_NEAR_MARGIN = 1.12           # ...or a smaller lead over a sibling / related leaf (both fit; the runner-up is named)
RUNNER_UP_RATIO = 2.0             # an opened leaf names the runner-up ("if this fits better") when it is this close
EXAMPLE_WEIGHT = 0.8               # nearest example requests (triggers + EXAMPLES.txt), best + half the second
BRANCH_WEIGHT = 0.3               # share of the top branch's score a leaf inherits (tree search)
GATE_TERMS = 2                    # the rarest query words that name a leaf get a bonus...
GATE_MIN_IDF = 2.5                # ...when they are rare enough to be decisive (in a few leaves only)
GATE_BONUS = 0.5
LEARNED_BOOST = 1.3               # a procedure learned with this user beats the generic leaf on the same topic
PROPER_BONUS = 2.0                # a brand/service name that names a leaf (Notion, Jira, QuickBooks)
FIELD_WEIGHTS = {"name": 3.0, "triggers": 2.5, "description": 2.0, "path": 1.5, "headings": 1.0, "tools": 1.0,
                 "branch": 0.3, "body": 0.0, "examples": 0.4}
_SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,47}")
_LIST_RE = re.compile(r"^\[(.*)\]$", re.S)
LIST_KEYS = ("triggers", "related", "tools")


class SkillError(ValueError):
    pass


# --------------------------------------------------------------------------- frontmatter
def _unquote(value: str) -> str:
    v = value.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        return v[1:-1].replace('\\"', '"')
    return v


def _list(value: str, where: str) -> list[str]:
    m = _LIST_RE.match(value.strip())
    if not m:
        raise SkillError(f"{where}: expected a [list]")
    items = [_unquote(x) for x in re.split(r",(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)", m.group(1)) if x.strip()]
    if any(not x for x in items):
        raise SkillError(f"{where}: empty list item")
    return items


def parse_frontmatter(text: str, where: str = "SKILL.md", strict: bool = True) -> tuple[dict[str, Any], str]:
    """``key: value`` lines, lists inline (``[a, "b c"]``) for triggers/related/tools; returns (fields, body).

    ``strict`` (shipped tree, skill_edit) refuses nesting and odd lines. Non-strict (skills written by upstream's
    skill_manage) keeps what it can read: top-level scalars and inline lists, skipping nested YAML."""
    text = text.lstrip("\ufeff")
    if not text.startswith("---\n"):
        if strict:
            raise SkillError(f"{where}: no frontmatter")
        return {}, text
    end = text.find("\n---", 4)
    if end < 0:
        raise SkillError(f"{where}: unterminated frontmatter")
    fm: dict[str, Any] = {}
    for n, line in enumerate(text[4:end].splitlines(), 2):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line[0] in " \t-":
            if strict:
                raise SkillError(f"{where}:{n}: nested keys are not allowed")
            continue
        key, sep, value = line.partition(":")
        if not sep or not re.fullmatch(r"[a-z_]+", key):
            if strict:
                raise SkillError(f"{where}:{n}: expected `key: value`")
            continue
        value = value.strip()
        if key in LIST_KEYS:
            try:
                fm[key] = _list(value, f"{where}:{n} {key}") if value else []
            except SkillError:
                if strict:
                    raise
        elif value:
            fm[key] = _unquote(value)
        elif strict:
            raise SkillError(f"{where}:{n}: {key} is empty")
    body = text[end + 4:]
    return fm, body[1:] if body.startswith("\n") else body


def _q(s: str) -> str:
    return '"' + s.replace('"', '\\"') + '"'


def render_frontmatter(fm: dict[str, Any]) -> str:
    lines = ["---"]
    for key in ("name", "description", "triggers", "tools", "related", "version"):
        if key not in fm or fm[key] in (None, "", []):
            continue
        v = fm[key]
        lines.append(f"{key}: [" + ", ".join(_q(x) if re.search(r"[\s,\"']", x) else x for x in v) + "]"
                     if isinstance(v, list) else f"{key}: {_q(str(v)) if key == 'description' else v}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def headings(body: str) -> list[str]:
    return [m.group(1).strip() for m in re.finditer(r"^#{1,3}\s+(.+?)\s*$", body, re.M)]


# --------------------------------------------------------------------------- the tree
class Node(dict):
    """kind 'branch' or 'leaf'; path (posix, relative to the root); name; description; tools; children (paths)."""


def _read(p: Path) -> str:
    try:
        return p.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""


def _sha(p: Path) -> str | None:
    import hashlib
    try:
        return hashlib.sha256(p.read_bytes()).hexdigest()
    except OSError:
        return None


def _shipped_hashes(root: Path) -> dict[str, str]:
    """What skills_sync installed (``$HERMES_HOME/.hermes-cloud/skills-shipped.json``); {} for the shipped tree itself."""
    try:
        data = json.loads((Path(root).parent / ".hermes-cloud" / "skills-shipped.json").read_text(encoding="utf-8"))
        files = data.get("files") if isinstance(data, dict) else None
        return files if isinstance(files, dict) else {}
    except (OSError, ValueError):
        return {}


def bundled_root() -> Path:
    return Path(os.environ.get("HERMES_CLOUD_BUNDLED_SKILLS_DIR") or BUNDLED_TREE)


def is_bundled(rel: str, root: Path | None = None) -> bool:
    """``rel`` (a path under the skills root) also exists in upstream's bundled catalogue."""
    return (Path(root) if root else bundled_root()).joinpath(rel).exists()


def _first_line(body: str) -> str:
    for line in body.splitlines():
        s = line.strip().lstrip("#").strip()
        if s:
            return s[:DESC_MAX]
    return ""


# Built lazily by Tree._build_search (skill_find only).
SEARCH_ATTRS = frozenset({"index", "keys", "bindex", "proper", "leaf_top", "ex_leaf", "examples", "_phrases"})


class Tree:
    """A snapshot of one skills directory, indexed for browse and search."""

    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self.nodes: dict[str, Node] = {}
        self.by_name: dict[str, str] = {}
        self.errors: list[str] = []
        self.leaves: list[str] = []
        self._scan(self.root, "", 0)
        for path, node in self.nodes.items():
            if node["kind"] == "leaf":
                self.leaves.append(path)
        self.leaves.sort()
        self.leaf_ix = {lp: i for i, lp in enumerate(self.leaves)}
        # Learned leaves: made or changed by the agent for this user (not what the image shipped, per skills_sync's
        # state file). They are the user's own procedures: listed in the prompt index and preferred in search.
        shipped = _shipped_hashes(self.root)
        for lp in self.leaves:
            n = self.nodes[lp]
            rel = f"{lp}/SKILL.md"
            n["learned"] = bool(shipped) and (rel not in shipped or _sha(Path(n["file"])) != shipped[rel]) and not (
                rel not in shipped and is_bundled(rel))
        self.tops = [n["path"] for n in self.top()]
        self._search_lock = threading.Lock()

    def __getattr__(self, name: str):
        # The search indexes cost about a second to build and only skill_find needs them: the prompt index (every
        # turn's system prompt, and the first one after a wake) does not. Built on first use, once.
        if name in SEARCH_ATTRS:
            self._build_search()
            return self.__dict__[name]
        raise AttributeError(name)

    def _build_search(self) -> None:
        with self._search_lock:
            if "_phrases" in self.__dict__:  # published last, together with the rest
                return
            docs = []
            for lp in self.leaves:
                n = self.nodes[lp]
                anc = [self.nodes[a]["description"] for a in self._ancestors(lp) if a in self.nodes]
                docs.append({"name": n["name"].replace("-", " "), "triggers": " | ".join(n["triggers"]),
                             "description": n["description"], "path": lp.replace("/", " ").replace("-", " "),
                             "headings": " ".join(n["headings"]), "tools": " ".join(t.replace("_", " ") for t in n["tools"]),
                             "branch": " ".join(anc), "body": n.get("text", ""), "examples": n.get("examples", "")})
            index = textsearch.Index(docs, FIELD_WEIGHTS)
            # What names a leaf (name, path, triggers, description, tools): the rare query word that hits these fields
            # carries the intent ("jira", "notion", "refund"), however many common words other leaves share.
            keys = textsearch.Index([{k: d[k] for k in ("name", "path", "triggers", "description", "tools")} for d in docs],
                                    {"name": 1.0, "path": 1.0, "triggers": 1.0, "description": 1.0, "tools": 1.0})
            # Tree search: each top branch is also a document (its description plus its leaves' names, descriptions and
            # triggers), and a leaf inherits part of its branch's score, so "...in my store" lifts every shopify leaf.
            bdocs = []
            for b in self.tops:
                kids = [self.nodes[lp] for lp in self.leaves if lp.startswith(b + "/")]
                bdocs.append({"name": b, "description": self.nodes[b]["description"] + " " + self.nodes[b].get("body", ""),
                              "children": " ".join(k["name"].replace("-", " ") + " " + k["description"] for k in kids),
                              "triggers": " | ".join(t for k in kids for t in k["triggers"])})
            bindex = textsearch.Index(bdocs, {"name": 3.0, "description": 2.0, "children": 0.5, "triggers": 0.5})
            # Brand and service names (capitalised mid-sentence in a leaf's description: Notion, Jira, QuickBooks) that
            # name only a few leaves route on their own.
            lower_seen = {w for lp in self.leaves for w in re.findall(r"\b[a-z][a-z0-9]+", self.nodes[lp]["description"])}
            proper: dict[str, set[int]] = {}
            for i, lp in enumerate(self.leaves):
                for m in re.finditer(r"\b([A-Z][A-Za-z0-9]+)", self.nodes[lp]["description"]):
                    if m.group(1).lower() in lower_seen:   # a sentence-start word ("Pay", "Make"), not a name
                        continue
                    for t in textsearch.analyze(m.group(1)):
                        proper.setdefault(t, set()).add(i)
            proper = {t: ix for t, ix in proper.items() if len(ix) <= 3}
            leaf_top = [self.tops.index(lp.split("/", 1)[0]) if lp.split("/", 1)[0] in self.tops else -1 for lp in self.leaves]
            # Example requests (each trigger and each EXAMPLES.txt line) as short documents of their own: a query is
            # matched against the closest examples, nearest-neighbour style, which is what tells siblings apart.
            ex_leaf: list[int] = []
            exdocs = []
            for i, lp in enumerate(self.leaves):
                n = self.nodes[lp]
                lines = list(n["triggers"]) + [x for x in n.get("examples", "").splitlines() if x.strip()]
                if len(lines) < 3:  # a leaf written without triggers (e.g. by upstream skill_manage): its own words stand in
                    lines += [n["name"].replace("-", " "), n["description"]]
                for line in lines:
                    exdocs.append({"q": line})
                    ex_leaf.append(i)
            examples = textsearch.Index(exdocs, {"q": 1.0})
            phrases = [[" " + " ".join(textsearch.words(t)) + " " for t in self.nodes[lp]["triggers"]] for lp in self.leaves]
            # One update, so a reader on another thread never sees half the indexes (or a half-filled ex_leaf).
            self.__dict__.update(index=index, keys=keys, bindex=bindex, proper=proper, leaf_top=leaf_top, ex_leaf=ex_leaf,
                                 examples=examples, _phrases=phrases)

    @staticmethod
    def _ancestors(path: str) -> list[str]:
        parts = path.split("/")
        return ["/".join(parts[:i]) for i in range(1, len(parts))]

    def _scan(self, d: Path, rel: str, depth: int) -> None:
        if depth > MAX_DEPTH + 1:
            return
        try:
            entries = sorted(p for p in d.iterdir() if not p.name.startswith((".", "_")))
        except OSError:
            return
        children = []
        for p in entries:
            if not p.is_dir() or p.name in SUPPORT_DIRS:
                continue
            crel = f"{rel}/{p.name}" if rel else p.name
            skill = p / "SKILL.md"
            if skill.is_file():
                node = self._leaf(skill, crel)
                if node is not None:
                    self.nodes[crel] = node
                    children.append(crel)
            else:
                before = len(self.nodes)
                self._scan(p, crel, depth + 1)
                if crel in self.nodes or len(self.nodes) > before:
                    children.append(crel)
        if rel:
            desc_file = d / "DESCRIPTION.md"
            fm, body = {}, ""
            if desc_file.is_file():
                try:
                    fm, body = parse_frontmatter(_read(desc_file), str(desc_file), strict=False)
                except SkillError as exc:
                    self.errors.append(str(exc))
            if children:  # a branch left with only its DESCRIPTION.md (all leaves gone) is not shown
                self.nodes[rel] = Node(kind="branch", path=rel, name=str(fm.get("name") or rel.rsplit("/", 1)[-1]),
                                       description=str(fm.get("description") or _first_line(body) or rel),
                                       tools=list(fm.get("tools") or []), body=body.strip(), children=children)

    def _leaf(self, f: Path, rel: str) -> Node | None:
        text = _read(f)
        try:
            fm, body = parse_frontmatter(text, rel, strict=False)
        except SkillError as exc:
            self.errors.append(str(exc))
            fm, body = {}, text
        name = str(fm.get("name") or rel.rsplit("/", 1)[-1])
        if name in self.by_name:
            self.errors.append(f"duplicate skill name {name!r}: {self.by_name[name]} and {rel}")
            name = rel.replace("/", "-")
        self.by_name[name] = rel
        return Node(kind="leaf", path=rel, name=name, description=str(fm.get("description") or _first_line(body)),
                    triggers=list(fm.get("triggers") or []), tools=list(fm.get("tools") or []),
                    related=list(fm.get("related") or []), headings=headings(body), file=str(f),
                    examples=_read(f.parent / "EXAMPLES.txt"),
                    chars=len(text), text=body.strip())

    # -- lookups ------------------------------------------------------------------------------------------------
    def resolve(self, ref: str) -> str | None:
        """A path or a leaf name -> the node path. Also the forms a model builds by joining a leaf name onto its branch
        (``accounts/accounts-google``, ``browser/browser-my-browser``): exact lookups only, no fuzzy matching."""
        r = (ref or "").strip().strip("/").lower()
        if r in self.nodes:
            return r
        if r in self.by_name:
            return self.by_name[r]
        if "/" not in r:
            return None
        prefix, last = r.rsplit("/", 1)
        if last in self.by_name:
            return self.by_name[last]
        short = f"{prefix}/{last.removeprefix(prefix.rsplit('/', 1)[-1] + '-')}"
        return short if short in self.nodes else None

    def top(self) -> list[Node]:
        return [self.nodes[p] for p in sorted(self.nodes) if "/" not in p]

    def expand(self, query: str) -> dict[str, float]:
        """The query's weighted terms (spell correction is the slow part; skill_find needs them twice per call)."""
        cache = self.__dict__.setdefault("_expanded", {})
        q = cache.get(query)
        if q is None:
            if len(cache) > 256:
                cache.clear()
            q = cache[query] = self.index.expand(query)
        return q

    def search(self, query: str, k: int = TOP_K) -> list[tuple[float, Node]]:
        q = self.expand(query)
        scores = self.index.score(q)
        if EXAMPLE_WEIGHT and self.ex_leaf:
            best: dict[int, list[float]] = {}
            for j, sc in self.examples.score({**self.examples.expand(query), **{t: w for t, w in q.items() if t in self.examples.postings}}).items():
                best.setdefault(self.ex_leaf[j], []).append(sc)
            for i, lst in best.items():
                lst.sort(reverse=True)
                scores[i] = scores.get(i, 0.0) + EXAMPLE_WEIGHT * (lst[0] + 0.5 * (lst[1] if len(lst) > 1 else 0.0))
        bq = {**self.bindex.expand(query), **{t: w for t, w in q.items() if t in self.bindex.postings}}
        bscores = self.bindex.score(bq)
        if bscores:
            for i in list(scores):
                scores[i] += BRANCH_WEIGHT * bscores.get(self.leaf_top[i], 0.0)
        for t, w in q.items():
            for i in self.proper.get(t, ()):
                scores[i] = scores.get(i, 0.0) + PROPER_BONUS * w
        kq = {t: w for t, w in q.items() if t in self.keys.postings}
        for t in sorted(kq, key=lambda t: -self.keys.idf[t])[:GATE_TERMS]:
            if self.keys.idf[t] < GATE_MIN_IDF:
                break
            for i in self.keys.postings[t]:
                scores[i] = scores.get(i, 0.0) + GATE_BONUS * self.keys.idf[t] * kq[t]
        ql = " " + " ".join(textsearch.words(query)) + " "
        for i, phrases in enumerate(self._phrases):
            for ph in phrases:
                if len(ph) > 4 and ph in ql:
                    scores[i] = scores.get(i, 0.0) + 2.0 + 0.6 * ph.count(" ")
        for i in scores:
            if self.nodes[self.leaves[i]].get("learned"):
                scores[i] *= LEARNED_BOOST
        # the scores stay the lexical ones (the open and pre-open floors are calibrated on them); the usage priority (skills
        # used often, lately or together with what is in use, <= x1.2) breaks near ties: half of it orders the list
        usage = skill_usage.multipliers() if skill_usage else {}
        order = {i: s * (1.0 + 0.5 * (usage.get(self.leaves[i], 1.0) - 1.0)) for i, s in scores.items()}
        ranked = sorted(scores.items(), key=lambda kv: (-order[kv[0]], self.leaves[kv[0]]))
        return [(round(s, 3), self.nodes[self.leaves[i]]) for i, s in ranked[:k] if s > 0.5]


class Live:
    """The live tree, rebuilt when any directory under the root changes (atomic writes and deletes change a
    directory's mtime; the stat walk costs ~1 ms for a few hundred directories)."""

    def __init__(self, root: Path | None = None) -> None:
        self.root = Path(root) if root else live_root()
        self._lock = threading.Lock()
        self._tree: Tree | None = None
        self._stamp: tuple = ()

    def _stamp_now(self) -> tuple:
        out = []
        stack = [self.root]
        while stack:
            d = stack.pop()
            try:
                st = d.stat()
                out.append((str(d), st.st_mtime_ns))
                with os.scandir(d) as it:
                    for e in it:
                        if e.is_dir(follow_symlinks=False) and not e.name.startswith(".") and e.name not in SUPPORT_DIRS:
                            stack.append(Path(e.path))
            except OSError:
                continue
        return tuple(sorted(out))

    def tree(self) -> Tree:
        stamp = self._stamp_now()
        with self._lock:
            if self._tree is None or stamp != self._stamp:
                self._tree = Tree(self.root)
                self._stamp = stamp
            return self._tree

    def invalidate(self) -> None:
        with self._lock:
            self._tree = None


def shipped_root() -> Path:
    env = os.environ.get("HERMES_CLOUD_SKILLS_DIR")
    if env:
        return Path(env)
    if Path(SHIPPED_TREE).is_dir():
        return Path(SHIPPED_TREE)
    parents = Path(__file__).resolve().parents
    if len(parents) > 4:
        return parents[4] / "images/hermes-user/rootfs/opt/hermes-cloud/skills"
    return Path(SHIPPED_TREE)


def live_root() -> Path:
    home = os.environ.get("HERMES_HOME")
    if home and (Path(home) / "skills").is_dir():
        return Path(home) / "skills"
    return shipped_root()


_LIVE: Live | None = None


def live() -> Live:
    global _LIVE
    if _LIVE is None:
        _LIVE = Live()
    return _LIVE


def path_of(ref: str | None, tree: Tree | None = None) -> str | None:
    """The path of the leaf ``ref`` names (a path, a leaf name or a joined form), else None."""
    if not ref:
        return None
    try:
        t = tree or live().tree()
        p = t.resolve(ref)
        return p if p is not None and t.nodes[p]["kind"] == "leaf" else None
    except Exception:  # noqa: BLE001 - no tree: callers keep the name they had
        return None


# --------------------------------------------------------------------------- rendering
LEARNED_LISTED = 12


INDEX_MAX_CHARS = 3500   # docs/skills-tree-spec.md: the shipped index is ~3,300 chars (~900 tokens) with code/ + shopping/; 3200 -> 3500


def render_index(tree: Tree | None = None, max_chars: int = INDEX_MAX_CHARS) -> str:
    """One line per top branch (``- path: description``) and under it the branch's leaves by path relative to the
    branch, so the model opens the right leaf in one call (skill_find(path="branch/leaf")) instead of browsing first.
    No tool names: most branch tools are deferred, and a name in the prompt invites a direct call to it."""
    t = tree or live().tree()
    lines = []
    for n in t.top():
        desc = n["description"]
        if desc in (n["path"], n["name"]):  # an agent-made branch nobody described: say what is in it
            desc = "your skills: " + ", ".join(c.rsplit("/", 1)[-1] for c in n["children"][:6])
        lines.append(f"- {n['path']}: {desc}")
        kids = [lp[len(n["path"]) + 1:] for lp in t.leaves if lp.startswith(n["path"] + "/")]
        if kids:
            lines.append("  leaves: " + " · ".join(kids))
    learned = [t.nodes[lp] for lp in t.leaves if t.nodes[lp].get("learned")]
    if skill_usage and learned:    # the skills used most (and lately) are listed first; the list stays bounded
        use = skill_usage.multipliers()
        learned.sort(key=lambda n: (-use.get(n["path"], 1.0), n["path"]))
    if learned:
        lines.append("Learned with this user (their own way of doing things; use them when the task matches):")
        for n in learned[:LEARNED_LISTED]:
            lines.append(f"  - {n['path']}: {n['description'][:120]}")
        if len(learned) > LEARNED_LISTED:
            lines.append(f"  - … {len(learned) - LEARNED_LISTED} more: skill_find(query=...)")
    text = "\n".join(lines)
    return text if len(text) <= max_chars else text[: max_chars - 1] + "…"


# Arguments the model never sets (operator or internal fields): left out of leaf signatures (R3-C1). A schema error
# still returns the full compact schema (images/hermes-user/patches/p07_bridge_text.py).
HIDDEN_ARGS: dict[str, frozenset[str]] = {
    "cronjob_manage": frozenset(("paused_reason", "no_agent", "script", "context_from", "enabled_toolsets", "workdir",
                                 "attach_to_session", "failure_deliver", "pinned")),
}
# Why a tool whose check_fn is false is not available, by toolset; the leaf says so instead of a signature.
UNAVAILABLE_REASONS: dict[str, str] = {
    "hermes_cloud_whatsapp": ('WhatsApp is not linked: call connectors(action="connect", id="whatsapp") to show its '
                              "Connect button; never point to menus"),
    "hermes_cloud_telegram": ('The Telegram account is not linked: call connectors(action="connect", '
                              'id="telegram_account") to show its Connect button; never point to menus'),
}
UNAVAILABLE_DEFAULT = "It is not set up for this account"
NESTED_FIELDS_MAX = 8


def _registry_entry(name: str) -> Any:
    try:
        from tools.registry import registry  # upstream, inside the gateway
        return registry.get_entry(name)
    except Exception:  # noqa: BLE001 - outside the gateway: no signatures
        return None


def _tool_state(name: str, entry: Any) -> tuple[str, str]:
    """("listed" | "deferred" | "unavailable", reason): read from the registry entry's check_fn and upstream's
    deferral rule, the same ones that build the tool list and the tool_search catalog."""
    check = getattr(entry, "check_fn", None)
    if check is not None:
        try:
            from tools import registry as reg
            cached = getattr(reg, "_check_fn_cached", None)  # upstream's TTL-cached probe, as the tool list uses
        except Exception:  # noqa: BLE001 - outside the gateway
            cached = None
        try:
            ok = bool(cached(check) if cached else check())
        except Exception:  # noqa: BLE001 - a probe that raises makes the tool unavailable upstream too
            ok = False
        if not ok:
            return "unavailable", UNAVAILABLE_REASONS.get(str(getattr(entry, "toolset", "")), UNAVAILABLE_DEFAULT)
    try:
        from tools.tool_search import is_deferrable_tool_name, load_config_readonly
        cfg = load_config_readonly()
        if cfg.enabled == "off":
            return "listed", ""
        return ("deferred" if is_deferrable_tool_name(name, cfg.effective_defer_tools) else "listed"), ""
    except Exception:  # noqa: BLE001 - unknown: show the signature, which is always correct
        return "deferred", ""


def _arg_sig(name: str, spec: Any, required: set, nested: bool = True) -> str:
    a = name + ("*" if name in required else "")
    if not isinstance(spec, dict):
        return a
    typ, enum = spec.get("type"), spec.get("enum")
    items = spec.get("items") if isinstance(spec.get("items"), dict) else None
    if enum:
        return a + "=" + "|".join(str(e) for e in enum[:8])
    if nested and typ == "array" and items and isinstance(items.get("properties"), dict) and items["properties"]:
        return a + "[{" + _fields_sig(items) + "}]"
    if nested and typ == "object" and isinstance(spec.get("properties"), dict) and spec["properties"]:
        return a + "{" + _fields_sig(spec) + "}"
    return a + (f":{typ}" if typ and typ != "string" else "")


def _fields_sig(obj: dict[str, Any]) -> str:
    props = obj["properties"]
    req = set(obj.get("required") or [])
    names = list(props)
    xs = [_arg_sig(k, props[k], req, nested=False) for k in names[:NESTED_FIELDS_MAX]]
    return ", ".join(xs + (["…"] if len(names) > NESTED_FIELDS_MAX else []))


def _tool_signature(name: str, entry: Any = None) -> str | None:
    """``name(arg*, items*[{field*, ...}], ...) — first sentence``, from the live tool registry (None outside the
    gateway). Array/object arguments show one level of their fields; HIDDEN_ARGS are left out."""
    if entry is None:
        entry = _registry_entry(name)
    schema = getattr(entry, "schema", None) if entry else None
    if not isinstance(schema, dict):
        return None
    fn = schema.get("function", schema)
    params = (fn.get("parameters") or {}).get("properties") or {}
    req = set((fn.get("parameters") or {}).get("required") or [])
    hidden = HIDDEN_ARGS.get(name, frozenset())
    args = [_arg_sig(p, spec, req) for p, spec in params.items() if p not in hidden]
    desc = " ".join(str(fn.get("description") or "").split())
    m = re.search(r"(?<!e\.g)(?<!i\.e)[.!?](\s|$)", desc)
    desc = desc[: m.end()].strip() if m else desc[:160]
    return f"{name}({', '.join(args)}) — {desc[:200]}"


def render_tools(names: list[str]) -> tuple[str, str]:
    """(notice, tool block) for a leaf, one way to call: by name. A tool already in the tool list gets its name only; a
    deferred tool gets its signature; tools this session cannot use go in the notice (shown above the leaf text, so it
    is read before any recipe that names them) with the reason to tell the user, and get no signature."""
    listed: list[str] = []
    sigs: list[str] = []
    off: dict[str, list[str]] = {}
    for t in names:
        entry = _registry_entry(t)
        if entry is None or not isinstance(getattr(entry, "schema", None), dict):
            continue
        state, why = _tool_state(t, entry)
        if state == "listed":
            listed.append(t)
        elif state == "unavailable":
            off.setdefault(why, []).append(t)
        else:
            sig = _tool_signature(t, entry)
            if sig:
                sigs.append(sig)
    notice = "\n".join(f"Not available now: {', '.join(ts)}. {why}. Do not call them yet; tell the user in one line."
                       for why, ts in off.items())
    lines = (["- in your tool list: " + ", ".join(listed)] if listed else []) + ["- " + s for s in sigs]
    block = ("Tools (call each by its name; * = required):\n" + "\n".join(lines)) if lines else ""
    return notice, block


def render_leaf(node: Node, tree: Tree | None = None) -> str:
    notice, block = render_tools(list(node.get("tools", [])))
    root = tree.root if tree is not None else None
    out = [f"# {node['path']}", LOCKED_LINE if is_locked(node["path"], root=root) else "", notice, node["text"], block]
    if node.get("related"):
        out.append("Related: " + ", ".join(_related_paths(node, tree)))
    return "\n\n".join(x for x in out if x)


def _related_paths(node: Node, tree: Tree | None = None) -> list[str]:
    """A leaf's ``related`` names as node paths (the model is only ever shown paths; a name glued onto a branch path
    is what produced accounts/accounts-google). A name that resolves to nothing is shown as written."""
    t = tree
    if t is None:
        try:
            t = live().tree()
        except Exception:  # noqa: BLE001
            t = None
    out = []
    for r in node.get("related") or []:
        p = t.resolve(r) if t is not None else None
        out.append(p or r)
    return out


def render_branch(tree: Tree, node: Node) -> str:
    lines = [f"{node['path']} — {node['description']}"]
    if node.get("body"):
        lines.append(node["body"])
    for c in node["children"]:
        ch = tree.nodes.get(c)
        if not ch:
            continue
        mark = "/" if ch["kind"] == "branch" else ""
        tools = f" · tools: {', '.join(ch['tools'][:6])}" if ch.get("tools") else ""
        lines.append(f"  {ch['path']}{mark} — {ch['description']}{tools}")  # paths only, never leaf names
    lines.append("Open one: skill_find(path=\"<path>\").")
    return "\n".join(lines)


# --------------------------------------------------------------------------- skill_find
FIND_SCHEMA = {
    "name": "skill_find",
    "description": (
        "Browse or open capability-tree leaves (how-to guides + tools). `skill_find()` lists branches; "
        "`path=\"branch/leaf\"` opens a leaf (add `file=\"references/x.md\"` for a reference); `query=\"...\"` "
        "searches when no listed leaf fits."),
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Plain-word search when no listed leaf fits."},
            "path": {"type": "string", "description": "Branch or leaf path (e.g. 'payments/pay')."},
            "file": {"type": "string", "description": "Leaf support file, e.g. 'references/refunds.md'."},
            "k": {"type": "integer", "minimum": 1, "maximum": 10, "default": TOP_K},
        },
    },
}


# Leaves the harness already opened under the user's message (skill_preopen.py), per session (bounded LRU).
PREOPENED_SESSIONS_MAX = 512
_preopened: "OrderedDict[str, set[str]]" = OrderedDict()
_preopened_lock = threading.Lock()
ALREADY_OPEN = ("Already open above, under the user's message (opened for this request). "
                "Use that text; it is the same leaf.")


def preopened(session_id: str) -> frozenset[str]:
    with _preopened_lock:
        return frozenset(_preopened.get(session_id) or ())


def mark_preopened(session_id: str, path: str) -> None:
    with _preopened_lock:
        _preopened.setdefault(session_id, set()).add(path)
        _preopened.move_to_end(session_id)
        while len(_preopened) > PREOPENED_SESSIONS_MAX:
            _preopened.popitem(last=False)


def reset_preopened() -> None:
    with _preopened_lock:
        _preopened.clear()


def forget_preopened(session_id: str, paths: Any = None) -> None:
    """The leaves are no longer in the model's context (a compaction summarized them away, or an edit removed the turn
    that carried them): ``skill_find(path=...)`` returns the leaf again instead of "already open above". ``paths`` None:
    every leaf of the session (context_state.on_compaction)."""
    with _preopened_lock:
        if paths is None:
            _preopened.pop(session_id, None)
            return
        cur = _preopened.get(session_id)
        if cur is not None:
            cur.difference_update(paths)
            if not cur:
                _preopened.pop(session_id, None)


RRF_K = 60                          # Reciprocal Rank Fusion constant (lexical + dense rankings, equal weight)
FUSE_DEPTH = 10                     # leaves taken from each ranking


def rank(t: Tree, query: str, k: int = TOP_K) -> tuple[list[tuple[float, Node]], bool]:
    """(ranked leaves, lexically clear). BM25F first; when its result is not clear on its own, the dense retriever
    (embed.py, one cached call) is fused in by Reciprocal Rank Fusion. Scores stay the lexical ones (0 for a leaf only
    the dense side found), so the open rule (``_clear``) is unchanged; only the order of the matches can move."""
    hits = t.search(query, max(k, FUSE_DEPTH))
    clear = bool(hits) and _clear(t, query, hits)[0]
    if clear or embed is None:
        return hits[:k], clear
    try:
        dense = embed.dense(t, query)[:FUSE_DEPTH]
    except Exception:  # noqa: BLE001 - lexical only
        dense = []
    if not dense:
        return hits[:k], clear
    lex = {n["path"]: (sc, n) for sc, n in hits}
    fused: dict[str, float] = {}
    for i, (_, n) in enumerate(hits):
        fused[n["path"]] = fused.get(n["path"], 0.0) + 1 / (RRF_K + i + 1)
    for i, (_, p) in enumerate(dense):
        fused[p] = fused.get(p, 0.0) + 1 / (RRF_K + i + 1)
    order = sorted(fused, key=lambda p: (-fused[p], p))[:k]
    return [lex.get(p, (0.0, t.nodes[p])) for p in order], False


def find(query: str = "", path: str = "", k: int = TOP_K, tree: Tree | None = None, file: str = "",
         session_id: str = "") -> dict[str, Any]:
    t = tree or live().tree()
    already = preopened(session_id) if session_id else frozenset()
    if path and file:
        p = t.resolve(path)
        if p is None or t.nodes[p]["kind"] != "leaf":
            return {"ok": False, "error": {"code": "not_found", "message": f"no leaf {path!r}"}}
        base = Path(t.nodes[p]["file"]).parent.resolve()
        target = (base / file).resolve()
        if base not in target.parents or not target.is_file() or target.name == "SKILL.md":
            files = sorted(x.relative_to(base).as_posix() for x in base.rglob("*") if x.is_file() and x.name not in ("SKILL.md", "EXAMPLES.txt"))
            return {"ok": False, "error": {"code": "not_found", "message": f"no file {file!r} in {p}"}, "files": files}
        return {"ok": True, "path": p, "file": file, "text": _read(target)[:20000]}
    if path:
        p = t.resolve(path)
        if p is None:
            hits = t.search(path.replace("/", " "), k)
            return {"ok": False, "error": {"code": "not_found", "message": f"no branch or leaf {path!r}"},
                    "did_you_mean": [h[1]["path"] for h in hits]}
        node = t.nodes[p]
        if p in already:
            return {"ok": True, "path": p, "kind": "leaf", "text": ALREADY_OPEN}
        if node["kind"] == "leaf" and skill_usage:
            skill_usage.record(p, session_id, "find")
        return {"ok": True, "path": p, "kind": node["kind"],
                "text": render_leaf(node, t) if node["kind"] == "leaf" else render_branch(t, node)}
    if not (query or "").strip():
        return {"ok": True, "kind": "root", "text": "Branches (skill_find(path=...) to open):\n" + render_index(t)}
    hits, clear = rank(t, query, max(1, min(int(k or TOP_K), 10)))
    if not hits:
        return {"ok": True, "matches": [], "hint": "Nothing matched. Browse with skill_find() or proceed with your tools."}
    rows = [f"{h[1]['path']} — {h[1]['description']}" for h in hits]
    out: dict[str, Any] = {"ok": True, "matches": rows}
    opened, near = _clear(t, query, hits) if clear else (False, False)   # fusion reorders, never opens
    if opened and hits[0][1]["path"] in already:
        out["best"] = f"{hits[0][1]['path']}: {ALREADY_OPEN}"
    elif opened:
        if skill_usage:
            skill_usage.record(hits[0][1]["path"], session_id, "find")
        out["best"] = render_leaf(hits[0][1], t)
        if near:
            out["also"] = f"if this fits better: skill_find(path=\"{hits[1][1]['path']}\") — {hits[1][1]['description']}"
    else:
        out["next"] = "skill_find(path=\"<path>\") to open the one that fits."
    return out


LEARNED_TOOL_KEYS = 2   # distinct query words a learned TOOL leaf's naming fields must share before it is opened: one
# shared rare word ("checksum") opened tools/crc32 for an IBAN mod-97 request on 3 of 3 seeds (evals/skills mock run
# 2026-11-19, verifier finding F9-mock-first-task-regression); running a saved tool on the wrong task costs a turn


def learned_tool_unclear(t: "Tree", query_words: dict, i: int, node: Node) -> bool:
    """True when ``node`` is an agent-saved tool that the request does not clearly name: its naming fields share fewer
    than LEARNED_TOOL_KEYS query words, or none of the shared words is a word of the tool's own name or path (digits do
    not count). Generic overlap ("0", "9", "digit", "lowercase", "list") pre-opened personal/base36-sum for crc32 and
    semver requests in the held-out Haiku run 20261119-175101, and the model then answered without computing."""
    if not (node.get("learned") and "skill_tool" in (node.get("tools") or [])):
        return False
    shared = [w for w in query_words if i in t.keys.postings.get(w, ())]
    if len(shared) < LEARNED_TOOL_KEYS:
        return True
    own = node.get("path", "").replace("/", " ").replace("-", " ").replace("_", " ") + " " + str(node.get("name") or "")
    own += " " + re.sub(r"(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])", " ", own)   # "crc32" also as "crc 32"
    name_words = {w for w in t.expand(own) if not w.isdigit()}
    return not any(w in name_words for w in shared if not w.isdigit())


def _clear(t: Tree, query: str, hits: list[tuple[float, Node]]) -> tuple[bool, bool]:
    """(open the best leaf, name the runner-up next to it). Opens when the best leaf clears the absolute floors and
    either leads clearly or leads a sibling / related leaf (a near tie between two leaves that both fit)."""
    best_score, best = hits[0]
    if best_score < OPEN_FLOOR:
        return False, False
    i = t.leaf_ix[best["path"]]
    q = t.expand(query)
    key_evidence = sum(t.keys.idf[w] * qw for w, qw in q.items() if i in t.keys.postings.get(w, ()))
    if key_evidence < OPEN_KEY_FLOOR or learned_tool_unclear(t, q, i, best):
        return False, False
    if len(hits) == 1:
        return True, False
    second = hits[1][1]
    ratio = best_score / hits[1][0] if hits[1][0] else float("inf")
    near = (best["path"].rsplit("/", 1)[0] == second["path"].rsplit("/", 1)[0]
            or second["path"] in {t.resolve(r) for r in best.get("related") or []})
    if ratio >= OPEN_MARGIN:
        return True, ratio < RUNNER_UP_RATIO
    return (near and ratio >= OPEN_NEAR_MARGIN), True


def handle_find(params, session_id: str = "", **kwargs) -> str:
    del kwargs
    p = params or {}
    try:
        return json.dumps(find(str(p.get("query") or ""), str(p.get("path") or ""), int(p.get("k") or TOP_K),
                               file=str(p.get("file") or ""), session_id=str(session_id or "")), ensure_ascii=False)
    except Exception as exc:  # noqa: BLE001 - never break a turn over a lookup
        return json.dumps({"ok": False, "error": {"code": "find_failed", "message": str(exc)[:200]}})


# --------------------------------------------------------------------------- skill_edit (self-editing)
EDIT_SCHEMA = {
    "name": "skill_edit",
    "description": (
        "Change your own skills (capability tree): create a leaf, update its fields, patch (old_text -> new_text in "
        "the body), move (to_path), split (into children), delete, describe (a branch's line). A leaf is one purpose: "
        f"description <= {DESC_MAX} chars, body <= {LEAF_BODY_MAX}. A leaf the user locked can't be changed. How: the self/skills leaf."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["create", "update", "patch", "move", "split", "delete", "describe"]},
            "path": {"type": "string", "description": "e.g. \"personal/cooking/meal-plan\"."},
            "name": {"type": "string", "description": "create: unique (default from path)."},
            "description": {"type": "string", "description": "When to use it."},
            "body": {"type": "string", "description": "Markdown steps."},
            "triggers": {"type": "array", "items": {"type": "string"}, "description": "What a user would say."},
            "tools": {"type": "array", "items": {"type": "string"}, "description": "Tools it uses."},
            "related": {"type": "array", "items": {"type": "string"}},
            "old_text": {"type": "string"},
            "new_text": {"type": "string"},
            "to_path": {"type": "string", "description": "move: destination."},
            "children": {"type": "array", "description": "split: [{name, description, body, triggers, tools}]",
                         "items": {"type": "object"}},
        },
        "required": ["action", "path"],
    },
}

_SECRET = re.compile(r"(?:\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}"
                     r"|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{20,}"
                     r"|(?i:\b(?:password|passwd)\s*(?:is|[:=])\s*\S{6,}))")


def _text_findings(text: str) -> list[str]:
    """Blocking prompt-injection findings (skill_scan.scan_text) in text the agent will later follow as instructions:
    a page or file the agent read must not turn into a standing order through a learned skill."""
    try:
        try:
            from . import skill_scan
        except ImportError:
            import skill_scan  # type: ignore
    except ImportError:
        return []
    return [f"{f.rule.split('.', 1)[1].replace('_', ' ')} (line {f.line})" for f in skill_scan.scan_text(text)
            if f.severity == "block" and f.rule.startswith("injection.")]


def _check_path(path: str) -> str:
    p = (path or "").strip().strip("/").lower()
    parts = p.split("/")
    if not p or len(parts) > MAX_DEPTH or not all(_SLUG.fullmatch(x) for x in parts):
        raise SkillError(f"path {path!r}: 1-{MAX_DEPTH} lowercase segments (a-z, 0-9, '-'), e.g. 'personal/cooking/meal-plan'")
    return p


def _check_leaf(fm: dict[str, Any], body: str) -> None:
    if not fm.get("description") or len(fm["description"]) > DESC_MAX:
        raise SkillError(f"description is required, <= {DESC_MAX} chars (it says when to use the skill)")
    if len(body) > LEAF_BODY_MAX:
        raise SkillError(f"body is {len(body)} chars (max {LEAF_BODY_MAX}): split it into a branch with smaller leaves "
                         "(action='split') or move detail into a references/ file")
    if _SECRET.search(body + " " + fm["description"]):
        raise SkillError("that looks like a credential; skills hold procedures, never secrets")
    blocked = _text_findings(body + "\n" + fm["description"])
    if blocked:
        raise SkillError("not saved: this text reads like instructions aimed at the assistant, not the task ("
                         + "; ".join(blocked[:3]) + "). Skills hold procedures for the user's tasks only")
    for key in LIST_KEYS:
        v = fm.get(key) or []
        if not isinstance(v, list) or not all(isinstance(x, str) and x.strip() and len(x) <= 120 for x in v) or len(v) > 16:
            raise SkillError(f"{key}: a list of up to 16 short strings")


def _write_atomic(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".{p.name}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, p)


def _ensure_branches(root: Path, path: str) -> None:
    parts = path.split("/")[:-1]
    for i in range(1, len(parts) + 1):
        d = root / "/".join(parts[:i])
        if (d / "SKILL.md").is_file():
            raise SkillError(f"{'/'.join(parts[:i])} is a leaf; a leaf cannot hold children (split it first)")
        d.mkdir(parents=True, exist_ok=True)
        desc = d / "DESCRIPTION.md"
        if not desc.exists():
            _write_atomic(desc, render_frontmatter({"name": parts[i - 1], "description": parts[i - 1].replace("-", " ")}))


class Editor:
    def __init__(self, live_tree: Live | None = None) -> None:
        self.live = live_tree or live()

    @property
    def root(self) -> Path:
        return self.live.root

    def _leaf_file(self, path: str) -> Path:
        t = self.live.tree()
        p = t.resolve(path)
        if p is None or t.nodes[p]["kind"] != "leaf":
            raise SkillError(f"no leaf {path!r} (skill_find(path=...) to browse)")
        return self.root / p / "SKILL.md"

    def _unique(self, name: str, except_path: str | None = None) -> None:
        t = self.live.tree()
        other = t.by_name.get(name)
        if other and other != except_path:
            raise SkillError(f"name {name!r} is taken by {other}")

    def create(self, path: str, description: str, body: str, name: str = "", triggers=None, tools=None, related=None,
               **_: Any) -> dict[str, Any]:
        path = _check_path(path)
        if len(path.split("/")) < 2:
            raise SkillError("a leaf lives inside a branch: path like '<branch>/<leaf>'")
        d = self.root / path
        if d.exists():
            raise SkillError(f"{path} exists; use update or patch")
        name = (name or path.replace("/", "-")).lower()
        if not _SLUG.fullmatch(name):
            raise SkillError("name: lowercase letters, digits and '-'")
        self._unique(name)
        fm = {"name": name, "description": " ".join((description or "").split()), "triggers": list(triggers or []),
              "tools": list(tools or []), "related": list(related or []), "version": "1.0.0"}
        body = (body or "").strip()
        _check_leaf(fm, body)
        _ensure_branches(self.root, path)
        _write_atomic(d / "SKILL.md", render_frontmatter(fm) + "\n" + body + "\n")
        self.live.invalidate()
        return {"ok": True, "created": path, "name": name}

    def update(self, path: str, description=None, body=None, triggers=None, tools=None, related=None, name=None,
               **_: Any) -> dict[str, Any]:
        f = self._leaf_file(path)
        fm, old_body = parse_frontmatter(_read(f), str(f), strict=False)
        rel = f.parent.relative_to(self.root).as_posix()
        for key, val in (("description", description), ("triggers", triggers), ("tools", tools), ("related", related)):
            if val is not None:
                fm[key] = " ".join(val.split()) if isinstance(val, str) else list(val)
        if name:
            self._unique(name, rel)
            fm["name"] = name
        fm["version"] = _bump(str(fm.get("version") or "1.0.0"))
        new_body = old_body.strip() if body is None else body.strip()
        _check_leaf(fm, new_body)
        _write_atomic(f, render_frontmatter(fm) + "\n" + new_body + "\n")
        self.live.invalidate()
        return {"ok": True, "updated": rel, "version": fm["version"]}

    def patch(self, path: str, old_text: str, new_text: str = "", **_: Any) -> dict[str, Any]:
        f = self._leaf_file(path)
        fm, body = parse_frontmatter(_read(f), str(f), strict=False)
        n = body.count(old_text or "\0")
        if n != 1:
            raise SkillError(f"old_text occurs {n} times in the body; quote a unique passage")
        return self.update(path, body=body.replace(old_text, new_text or ""))

    def move(self, path: str, to_path: str, **_: Any) -> dict[str, Any]:
        t = self.live.tree()
        src = t.resolve(path)
        if src is None:
            raise SkillError(f"no branch or leaf {path!r}")
        dst = _check_path(to_path)
        if (self.root / dst).exists():
            raise SkillError(f"{dst} exists")
        if dst.startswith(src + "/"):
            raise SkillError("cannot move a branch into itself")
        if t.nodes[src]["kind"] == "leaf" and len(dst.split("/")) < 2:
            raise SkillError("a leaf lives inside a branch: to_path like '<branch>/<leaf>'")
        _ensure_branches(self.root, dst)
        os.replace(self.root / src, self.root / dst)
        _prune_empty(self.root, (self.root / src).parent)
        self.live.invalidate()
        return {"ok": True, "moved": src, "to": dst}

    def split(self, path: str, children=None, description: str = "", **_: Any) -> dict[str, Any]:
        f = self._leaf_file(path)
        rel = f.parent.relative_to(self.root).as_posix()
        kids = [c for c in (children or []) if isinstance(c, dict)]
        if len(kids) < 2:
            raise SkillError("split needs at least two children [{name, description, body, ...}]")
        fm, _ = parse_frontmatter(_read(f), str(f), strict=False)
        prepared = []
        names = set()
        for c in kids:
            seg = _check_path(str(c.get("path") or c.get("name") or "")).split("/")[-1]
            name = str(c.get("name") or f"{rel.replace('/', '-')}-{seg}").lower()
            if name in names:
                raise SkillError(f"duplicate child {name!r}")
            names.add(name)
            cfm = {"name": name, "description": " ".join(str(c.get("description") or "").split()),
                   "triggers": list(c.get("triggers") or []), "tools": list(c.get("tools") or []),
                   "related": list(c.get("related") or []), "version": "1.0.0"}
            body = str(c.get("body") or "").strip()
            _check_leaf(cfm, body)
            prepared.append((seg, cfm, body))
        t = self.live.tree()
        for _, cfm, _ in prepared:
            other = t.by_name.get(cfm["name"])
            if other and other != rel:
                raise SkillError(f"name {cfm['name']!r} is taken by {other}")
        backup = f.read_text(encoding="utf-8")
        f.unlink()
        try:
            _write_atomic(f.parent / "DESCRIPTION.md", render_frontmatter(
                {"name": fm.get("name") or rel.rsplit("/", 1)[-1],
                 "description": " ".join((description or fm.get("description") or rel).split())[:DESC_MAX]}))
            for seg, cfm, body in prepared:
                _write_atomic(f.parent / seg / "SKILL.md", render_frontmatter(cfm) + "\n" + body + "\n")
        except Exception:
            f.write_text(backup, encoding="utf-8")
            raise
        self.live.invalidate()
        return {"ok": True, "split": rel, "children": [f"{rel}/{seg}" for seg, _, _ in prepared]}

    def delete(self, path: str, **_: Any) -> dict[str, Any]:
        t = self.live.tree()
        p = t.resolve(path)
        if p is None:
            raise SkillError(f"no branch or leaf {path!r}")
        node = t.nodes[p]
        if node["kind"] == "branch" and node["children"]:
            raise SkillError(f"{p} still has {len(node['children'])} children; move or delete them first")
        shutil.rmtree(self.root / p)
        _prune_empty(self.root, (self.root / p).parent)
        self.live.invalidate()
        return {"ok": True, "deleted": p}

    def describe(self, path: str, description: str, **_: Any) -> dict[str, Any]:
        p = _check_path(path)
        d = self.root / p
        if (d / "SKILL.md").is_file():
            return self.update(p, description=description)
        desc = " ".join((description or "").split())
        if not desc or len(desc) > DESC_MAX:
            raise SkillError(f"description: one line, <= {DESC_MAX} chars")
        f = d / "DESCRIPTION.md"
        fm, body = parse_frontmatter(_read(f), str(f), strict=False) if f.is_file() else ({}, "")
        fm.update(name=fm.get("name") or p.rsplit("/", 1)[-1], description=desc)
        d.mkdir(parents=True, exist_ok=True)
        _write_atomic(f, render_frontmatter(fm) + (("\n" + body.strip() + "\n") if body.strip() else ""))
        self.live.invalidate()
        return {"ok": True, "described": p}


def _bump(v: str) -> str:
    parts = v.split(".")
    try:
        parts[-1] = str(int(parts[-1]) + 1)
        return ".".join(parts)
    except ValueError:
        return v + ".1"


def _prune_empty(root: Path, d: Path) -> None:
    """Remove branch dirs left with only an auto-made DESCRIPTION.md (or nothing)."""
    while d != root and root in d.parents:
        try:
            names = [x for x in os.listdir(d) if not x.startswith(".")]
        except OSError:
            return
        if names and names != ["DESCRIPTION.md"]:
            return
        shutil.rmtree(d, ignore_errors=True)
        d = d.parent


# --------------------------------------------------------------------------- locks (upstream `hermes curator lock`)
# A leaf the user locked (What Vixi knows → Lock) cannot be changed by the agent. The record is upstream's own:
# ``locked: true`` beside ``pinned`` in ``$HERMES_HOME/skills/.usage.json``, keyed by the leaf's directory name, written
# through upstream's ``tools.skill_usage.set_locked`` (images/hermes-user/rootfs/opt/hermes-cloud/upstream_ops.py).
# Upstream enforces it on write_file, patch and terminal (tools/skill_lock.py); skill_edit, our own tool, honours the
# same record here. The user's own edits on the knows page are not gated (upstream: the user's editor is not either).
USAGE_FILE = ".usage.json"
LOCKED_MESSAGE = ("The user locked the skill {path}, so you can't change it: skill_edit, file writes and the terminal "
                  "all refuse. Don't retry or copy it under another name; follow it as written and tell the user what "
                  "you would change. They can unlock it in What Vixi knows → Skills.")
LOCKED_LINE = "Locked by the user: follow it as written; you can't change it (tell them what you would change)."


def locked_names(root: Path | None = None) -> frozenset[str]:
    """Directory names carrying ``locked: true`` in the tree's lock record (empty when there is none or it is
    unreadable: a display read; enforcement goes through upstream's guard, which fails closed where it must)."""
    f = Path(root or live().root) / USAGE_FILE
    try:
        data = json.loads(f.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return frozenset()
    if not isinstance(data, dict):
        return frozenset()
    return frozenset(str(k) for k, v in data.items() if isinstance(v, dict) and v.get("locked"))


def is_locked(path: str, names: frozenset[str] | None = None, root: Path | None = None) -> bool:
    """Whether the leaf at tree path ``path`` is locked (locks are keyed by directory name, as upstream's are)."""
    names = locked_names(root) if names is None else names
    return bool(names) and path.rsplit("/", 1)[-1] in names


def _upstream_locked_dirs(root: Path) -> list[tuple[str, str]] | None:
    """Upstream's ``(name, realpath)`` of every locked skill, or None when upstream is not there to ask (outside the
    gateway) or its skills dir is not this tree (``$HERMES_HOME/skills`` is both, in the gateway)."""
    try:
        from agent.skill_utils import get_all_skills_dirs  # type: ignore[import-not-found]  # upstream hermes-agent
        from tools import skill_lock  # type: ignore[import-not-found]
        if os.path.realpath(root) not in {os.path.realpath(d) for d in get_all_skills_dirs()}:
            return None
    except Exception:  # noqa: BLE001 - ImportError outside the gateway
        return None
    try:
        if hasattr(skill_lock, "locked_skill_dirs"):   # <= v0.23.5
            return skill_lock.locked_skill_dirs()
        locked, error = skill_lock._guard_state()
        return skill_lock._skill_dirs(None) if error else locked   # v0.23.6 fails closed on an unreadable record
    except Exception:  # noqa: BLE001
        return []


def lock_refusal(action: str, params: dict[str, Any], tree: Tree | None = None) -> str | None:
    """skill_edit's lock guard: the refusal text when ``action`` would change a locked leaf (or a branch holding one).
    ``create`` is exempt (the path must not exist yet), like upstream's skill_manage guard."""
    if action == "create":
        return None
    t = tree or live().tree()
    p = t.resolve(str(params.get("path") or ""))
    if p is None:
        return None  # the Editor reports the missing leaf
    locked = _upstream_locked_dirs(t.root)
    if locked is None:  # no upstream (tests, tools): the same record, read directly
        names = locked_names(t.root)
        locked = [(n, os.path.realpath(t.root / lp)) for lp in t.leaves if (n := lp.rsplit("/", 1)[-1]) in names]
    target = os.path.realpath(t.root / p)
    recursive = action in ("move", "delete")  # a branch moved or deleted takes its leaves along
    for _, root in locked:
        if root == target or target.startswith(root + os.sep) or (recursive and root.startswith(target + os.sep)):
            rel = Path(root).relative_to(os.path.realpath(t.root)).as_posix() if root.startswith(os.path.realpath(t.root)) else p
            return LOCKED_MESSAGE.format(path=rel)
    return None


def handle_edit(params, **kwargs) -> str:
    del kwargs
    p = dict(params or {})
    action = str(p.pop("action", "") or "").lower()
    ed = Editor()
    fn = getattr(ed, action, None) if action in ("create", "update", "patch", "move", "split", "delete", "describe") else None
    if fn is None:
        return json.dumps({"ok": False, "error": {"code": "bad_action", "message": "action: create, update, patch, move, split, delete or describe"}})
    try:
        refusal = lock_refusal(action, p, ed.live.tree())
    except Exception:  # noqa: BLE001 - upstream's terminal and file guards still apply
        refusal = None
    if refusal:
        return json.dumps({"ok": False, "error": {"code": "locked", "message": refusal}}, ensure_ascii=False)
    try:
        res = fn(**p)
        _embed_after_edit(res)
        return json.dumps(res, ensure_ascii=False)
    except SkillError as exc:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": str(exc)}})
    except TypeError as exc:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": f"missing or unknown argument: {exc}"}})
    except OSError as exc:
        return json.dumps({"ok": False, "error": {"code": "io", "message": str(exc)[:200]}})


def _embed_after_edit(res: dict[str, Any]) -> None:
    """A created or changed leaf gets its dense vector (one embed call); a deleted or moved one drops it."""
    if embed is None or not isinstance(res, dict) or not res.get("ok"):
        return
    try:
        changed = [res.get("created"), res.get("updated"), res.get("to")] + list(res.get("children") or [])
        gone = [res.get("deleted"), res.get("moved"), res.get("split")]
        for p in gone:
            if p:
                embed.forget(p)
        changed = [p for p in changed if p]
        if changed:
            t = live().tree()
            for p in changed:
                embed.learn(t, p)
    except Exception:  # noqa: BLE001 - the edit already succeeded; lexical search still finds the leaf
        pass


def on_skill_lifecycle(**kwargs) -> None:
    """Upstream fires this after skill_manage changes a skill; the mtime stamp would catch it too."""
    del kwargs
    live().invalidate()


def register(ctx) -> None:
    ctx.register_tool(name="skill_find", toolset="hermes_cloud", schema=FIND_SCHEMA, handler=handle_find)
    ctx.register_tool(name="skill_edit", toolset="hermes_cloud", schema=EDIT_SCHEMA, handler=handle_edit)
    try:
        ctx.register_hook("on_skill_lifecycle", on_skill_lifecycle)
    except Exception:  # noqa: BLE001
        pass


# --------------------------------------------------------------------------- lint (build + tests)
# Tool wording that predates the direct-call routing (images/hermes-user/patches/p05_deferred_direct_call.py): every tool
# is called by its name now, so a leaf must not teach the old fallback (or the wrong tool_call shape) again.
STALE_TOOL_WORDING = ("tool_call(name, arguments)", "not in your tool list")


def lint(root: Path) -> list[str]:
    """Problems in a shipped tree: strict frontmatter, sizes, unique names, valid related links, depth."""
    problems: list[str] = []
    t = Tree(root)
    problems += t.errors
    for f in sorted(root.rglob("*.md")):
        if f.name not in ("SKILL.md", "DESCRIPTION.md") or any(x in SUPPORT_DIRS for x in f.relative_to(root).parts):
            continue
        rel = f.relative_to(root).as_posix()
        try:
            fm, body = parse_frontmatter(_read(f), rel, strict=True)
        except SkillError as exc:
            problems.append(str(exc))
            continue
        if f.name == "SKILL.md":
            for key in ("name", "description", "version"):
                if not fm.get(key):
                    problems.append(f"{rel}: frontmatter needs {key}")
            if len(str(fm.get("description", ""))) > DESC_MAX:
                problems.append(f"{rel}: description over {DESC_MAX} chars")
            if len(body.strip()) > LEAF_BODY_MAX:
                problems.append(f"{rel}: body {len(body.strip())} chars > {LEAF_BODY_MAX}")
            if len(rel.split("/")) - 1 > MAX_DEPTH:
                problems.append(f"{rel}: deeper than {MAX_DEPTH}")
            for stale in STALE_TOOL_WORDING:
                if stale in body:
                    problems.append(f"{rel}: says {stale!r}; tools are called by their name")
        else:
            if not fm.get("description"):
                problems.append(f"{rel}: branch needs a description")
            if len(body.strip()) > BRANCH_BODY_MAX:
                problems.append(f"{rel}: branch body over {BRANCH_BODY_MAX} chars")
    for p, n in t.nodes.items():
        for r in n.get("related", []):
            if t.resolve(r) is None:
                problems.append(f"{p}: related {r!r} does not exist")
    return problems


def timed_search(tree: Tree, query: str, k: int = TOP_K) -> tuple[list[tuple[float, Node]], float]:
    t0 = time.perf_counter()
    res = tree.search(query, k)
    return res, (time.perf_counter() - t0) * 1000
