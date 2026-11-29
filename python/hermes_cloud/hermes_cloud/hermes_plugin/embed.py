"""Dense, multilingual second retriever for the capability tree (docs/skills-tree-spec.md, "Hybrid finder").

gemini-embedding-2 (1024 dims via outputDimensionality) through the model proxy's ``embed`` route (services/model-proxy/config.yaml),
with the instance's own proxy key. Each leaf has one vector: the normalized centroid of its description, triggers and
EXAMPLES.txt lines, keyed by the sha of exactly those lines (``leaf_key``), so an edited leaf drops its stale vector.

- Shipped leaves: ``/opt/hermes-cloud/skills-vectors.json``, written by ``scripts/skills-vectors.py`` (``--only-stale`` after leaf edits) (int8, base64).
- Learned/edited leaves: embedded on skill_edit with one call (``learn``), kept in
  ``$HERMES_HOME/.hermes-cloud/skills-vectors-learned.json``.
- Query time: at most one call per distinct query (LRU cached), only when the lexical result is not already clear
  (skills.rank, skill_preopen.decide). Any failure (no proxy, timeout, HTTP error) returns None and the caller stays
  lexical-only.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import math
import os
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

log = logging.getLogger("hermes_cloud.embed")

DIM = 1024
MODEL = "embed"                    # model-proxy alias -> gemini/gemini-embedding-2
TIMEOUT_S = 1.5
MAX_INPUT_CHARS = 2000
CACHE_MAX = 512
SHIPPED = Path(os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")) / "skills-vectors.json"
LEARNED_NAME = "skills-vectors-learned.json"
FAIL_BACKOFF_S = 60.0              # after a failure, stay lexical-only for a minute (no per-query timeouts)

_cache: "OrderedDict[str, list[float]]" = OrderedDict()
_lock = threading.Lock()
_backend: Optional[Callable[[str], Optional[list[float]]]] = None
_failed_at = 0.0
stats = {"calls": 0, "ms": []}     # query-time embed calls (bench: skills.embed_calls_per_query, latency p50)


# ----------------------------------------------------------------------------------------------- vectors
def normalize(v: Iterable[float]) -> list[float]:
    v = list(v)
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def centroid(vs: list[list[float]]) -> list[float]:
    return normalize(sum(c) / len(vs) for c in zip(*vs))


def pack(v: list[float]) -> str:
    """int8 scaled to the largest component (unpack re-normalizes, so no scale is stored), as base64: ~1.4 kB per
    leaf; cosine to the float vector > 0.9995."""
    m = max((abs(x) for x in v), default=0.0) or 1.0
    return base64.b64encode(bytes((max(-127, min(127, round(x / m * 127))) & 0xFF) for x in v)).decode()


def unpack(s: str) -> list[float]:
    return normalize((b - 256 if b > 127 else b) for b in base64.b64decode(s))


def leaf_lines(node: dict[str, Any]) -> list[str]:
    """The texts a leaf's vector is the centroid of: description, triggers, EXAMPLES.txt lines."""
    lines = [str(node.get("description") or "")] + [str(t) for t in node.get("triggers") or []]
    f = node.get("file")
    if f:
        ex = Path(f).parent / "EXAMPLES.txt"
        try:
            lines += [x.strip() for x in ex.read_text(encoding="utf-8").splitlines() if x.strip() and not x.startswith("#")]
        except OSError:
            pass
    return [x for x in lines if x.strip()]


def leaf_key(node: dict[str, Any]) -> str:
    return hashlib.sha256("\n".join(leaf_lines(node)).encode()).hexdigest()[:16]


def _read(p: Path) -> dict[str, Any]:
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) and d.get("dim") == DIM and d.get("model") == "gemini-embedding-2" else {}
    except (OSError, ValueError):
        return {}


def learned_path() -> Optional[Path]:
    home = os.environ.get("HERMES_HOME")
    return Path(home) / ".hermes-cloud" / LEARNED_NAME if home else None


class Vectors:
    """Leaf path -> unit vector, for the leaves whose current text matches the stored key."""

    def __init__(self, shipped: Path = SHIPPED, learned: Optional[Path] = None) -> None:
        self.shipped, self.learned = shipped, learned
        self._raw: dict[str, dict[str, str]] = {}
        self._stamp: tuple = ()
        self._vec: dict[str, tuple[str, list[float]]] = {}

    def _load(self) -> None:
        stamp = tuple((p, p.stat().st_mtime_ns) if p and p.is_file() else (p, 0) for p in (self.shipped, self.learned))
        if stamp == self._stamp:
            return
        raw: dict[str, dict[str, str]] = {}
        for p in (self.shipped, self.learned):
            if p:
                raw.update(_read(p).get("leaves") or {})
        self._raw, self._stamp, self._vec = raw, stamp, {}

    def for_tree(self, tree: Any) -> dict[str, list[float]]:
        self._load()
        out: dict[str, list[float]] = {}
        for p in tree.leaves:
            r = self._raw.get(p)
            if not r:
                continue
            keys = tree.__dict__.setdefault("_embed_keys", {})   # a Tree is rebuilt on any change
            key = keys.get(p) or keys.setdefault(p, leaf_key(tree.nodes[p]))
            if r.get("key") != key:
                continue                     # edited since it was embedded: no stale vector
            hit = self._vec.get(p)
            if hit is None or hit[0] != key:
                hit = self._vec[p] = (key, unpack(r["v"]))
            out[p] = hit[1]
        return out


_vectors: Optional[Vectors] = None


def vectors() -> Vectors:
    global _vectors
    if _vectors is None:
        _vectors = Vectors(SHIPPED, learned_path())
    return _vectors


# ----------------------------------------------------------------------------------------------- embedding calls
def _proxy_embed(text: str) -> Optional[list[float]]:
    url = os.environ.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/")
    key = os.environ.get("HERMES_MODEL_KEY", "").strip()
    if not url or not key:
        return None
    from . import http_pool
    body = json.dumps({"model": MODEL, "input": [text[:MAX_INPUT_CHARS]]}).encode()
    status, raw = http_pool.request(
        "POST",
        url + "/v1/embeddings",
        body=body,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        timeout=TIMEOUT_S,
    )
    if status < 200 or status >= 300:
        raise OSError(f"embed proxy HTTP {status}")
    d = json.loads(raw)
    return d["data"][0]["embedding"]


def set_backend(fn: Optional[Callable[[str], Optional[list[float]]]]) -> None:
    """The bench (Gemini directly) and tests replace the proxy call."""
    global _backend, _failed_at
    _backend, _failed_at = fn, 0.0
    with _lock:
        _cache.clear()


def raw_embed(text: str) -> Optional[list[float]]:
    """One embedding call, uncached (build and skill_edit use it)."""
    try:
        v = (_backend or _proxy_embed)(text)
        return normalize(v) if v and len(v) == DIM else None
    except Exception as exc:  # noqa: BLE001 - lexical only
        log.debug("embed failed: %s", exc)
        return None


def query(text: str) -> Optional[list[float]]:
    """The query's vector (LRU cached), or None when embeddings are unavailable."""
    global _failed_at
    t = " ".join((text or "").split())[:MAX_INPUT_CHARS]
    if not t:
        return None
    with _lock:
        if t in _cache:
            _cache.move_to_end(t)
            return _cache[t]
    if _failed_at and time.monotonic() - _failed_at < FAIL_BACKOFF_S:
        return None
    t0 = time.perf_counter()
    v = raw_embed(t)
    stats["calls"] += 1
    stats["ms"].append((time.perf_counter() - t0) * 1000)
    if v is None:
        _failed_at = time.monotonic()
        return None
    with _lock:
        _cache[t] = v
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)
    return v


def dense(tree: Any, text: str) -> list[tuple[float, str]]:
    """Leaves by cosine to the query, best first ([] when embeddings are unavailable)."""
    vecs = vectors().for_tree(tree)
    if not vecs:
        return []
    q = query(text)
    if q is None:
        return []
    return sorted(((sum(a * b for a, b in zip(q, v)), p) for p, v in vecs.items()), key=lambda x: (-x[0], x[1]))


# ----------------------------------------------------------------------------------------------- writing vectors
def embed_leaf(node: dict[str, Any], one_call: bool = False) -> Optional[dict[str, str]]:
    """{key, v} for a leaf: the centroid of its lines (build), or one call on the joined lines (skill_edit)."""
    lines = leaf_lines(node)
    if not lines:
        return None
    if one_call:
        v = raw_embed(". ".join(lines))
        vs = [v] if v else []
    else:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(8) as ex:
            vs = [v for v in ex.map(raw_embed, lines) if v]
    if not vs:
        return None
    return {"key": leaf_key(node), "v": pack(centroid(vs))}


def write(path: Path, leaves: dict[str, dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"dim": DIM, "model": "gemini-embedding-2", "leaves": dict(sorted(leaves.items()))},
                              separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def learn(tree: Any, path: str) -> bool:
    """skill_edit created or changed ``path``: embed it (one call) into the learned file. Best effort."""
    lp = learned_path()
    node = tree.nodes.get(path) if tree is not None else None
    if lp is None or not node or node.get("kind") != "leaf":
        return False
    rec = embed_leaf(node, one_call=True)
    if rec is None:
        return False
    with _lock:
        cur = _read(lp).get("leaves") or {}
        cur[path] = rec
        write(lp, cur)
    return True


def forget(path: str) -> None:
    lp = learned_path()
    if lp is None or not lp.is_file():
        return
    with _lock:
        cur = _read(lp).get("leaves") or {}
        if cur.pop(path, None) is not None:
            write(lp, cur)
