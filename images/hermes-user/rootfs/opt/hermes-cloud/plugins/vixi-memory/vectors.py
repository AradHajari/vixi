"""Dense side of the memory search: one vector per fact, hybrid with the lexical index (store.MemoryTree.search).

Personal memory was lexical only ("Which herb do I hate?" never finds "I hate the smell of lavender"). Facts are
embedded with the instance's own model-proxy ``embed`` route (gemini-embedding-2, the same call skills use), kept in
``$HERMES_HOME/.hermes-cloud/memory-vectors.json`` keyed by the sha of the fact text (no text is stored there), and
dropped as soon as a fact is deleted, edited or forgotten (``sync`` rewrites the file from the live facts). Any failure
(no proxy, timeout, HTTP error) means lexical only for a minute (backoff): memory never depends on the network.
"""
from __future__ import annotations

import base64
from array import array
import hashlib
import http.client
import json
import math
import os
import ssl
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Callable, Iterable, Optional
from urllib.parse import urlsplit

EMBED_MODEL = "embed"
MODEL_TAG = "gemini-embedding-2"   # the model behind the proxy alias; stored with the vectors
TIMEOUT_S = 1.5
FAIL_BACKOFF_S = 60.0
MAX_INPUT = 600
Embed = Callable[[str], Optional[list[float]]]


BATCH = 32          # facts per embeddings request when catching up (8x fewer HTTP calls vs BATCH=4)
PARALLEL = 4        # concurrent pooled workers during catch-up
BATCH_TIMEOUT_S = 10.0

_HTTP_TLS = threading.local()
_SSL_CTX: ssl.SSLContext | None = None
_SSL_LOCK = threading.Lock()


def _ssl_context() -> ssl.SSLContext:
    global _SSL_CTX
    if _SSL_CTX is None:
        with _SSL_LOCK:
            if _SSL_CTX is None:
                _SSL_CTX = ssl.create_default_context()
    return _SSL_CTX


def _close_conn(conn: http.client.HTTPConnection | None) -> None:
    if conn is not None:
        try:
            conn.close()
        except OSError:
            pass


def _reset_http_pool() -> None:
    conns = getattr(_HTTP_TLS, "conns", None)
    if not conns:
        return
    for conn in list(conns.values()):
        _close_conn(conn)
    conns.clear()


def _post_json_pooled(url: str, body: bytes, headers: dict[str, str], timeout: float) -> bytes:
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"unsupported embed url: {url!r}")
    host = parts.hostname
    port = parts.port or (443 if scheme == "https" else 80)
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"
    conns = getattr(_HTTP_TLS, "conns", None)
    if conns is None:
        conns = {}
        _HTTP_TLS.conns = conns
    key = (scheme, host, port)
    req_headers = {**headers, "Connection": "keep-alive"}
    for attempt in range(2):
        conn = conns.get(key)
        reused = conn is not None
        if conn is None:
            conn = (http.client.HTTPSConnection(host, port, timeout=timeout, context=_ssl_context())
                    if scheme == "https" else http.client.HTTPConnection(host, port, timeout=timeout))
            conns[key] = conn
        else:
            conn.timeout = timeout
            if conn.sock is not None:
                try:
                    conn.sock.settimeout(timeout)
                except OSError:
                    _close_conn(conn)
                    conn = (http.client.HTTPSConnection(host, port, timeout=timeout, context=_ssl_context())
                            if scheme == "https" else http.client.HTTPConnection(host, port, timeout=timeout))
                    conns[key] = conn
                    reused = False
        try:
            conn.request("POST", target, body=body, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read()
            status = resp.status
            if resp.will_close:
                _close_conn(conn)
                conns.pop(key, None)
            if status < 200 or status >= 300:
                raise OSError(f"embed proxy HTTP {status}")
            return raw
        except (http.client.HTTPException, OSError):
            _close_conn(conn)
            conns.pop(key, None)
            if reused and attempt == 0:
                continue
            raise
    raise OSError("embed proxy request failed")


def default_embed_many(texts: list[str], timeout: float = TIMEOUT_S) -> Optional[list[Optional[list[float]]]]:
    """The model proxy's embeddings route with the instance's key, several inputs per request; None when this
    process has neither."""
    url = os.environ.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/")
    key = os.environ.get("HERMES_MODEL_KEY", "").strip()
    if not url or not key or not texts:
        return None
    body = json.dumps({"model": EMBED_MODEL, "input": [t[:MAX_INPUT] for t in texts]}).encode()
    raw = _post_json_pooled(
        url + "/v1/embeddings",
        body,
        {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        timeout,
    )
    data = json.loads(raw)["data"]
    out: list[Optional[list[float]]] = [None] * len(texts)
    for i, d in enumerate(data):
        j = d.get("index", i)
        out[j if isinstance(j, int) and 0 <= j < len(out) else i] = d.get("embedding")
    return out


def default_embed(text: str) -> Optional[list[float]]:
    got = default_embed_many([text])
    return got[0] if got else None


_sumprod = getattr(math, "sumprod", None)   # Python 3.12+: a C loop, ~20x a generator at 1,024 dims


def _norm(v: Iterable[float]) -> list[float]:
    v = list(v)
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def _pack(v: list[float]) -> str:
    m = max((abs(x) for x in v), default=0.0) or 1.0
    return base64.b64encode(bytes((max(-127, min(127, round(x / m * 127))) & 0xFF) for x in v)).decode()


class Vec:
    """A stored vector as it sits in the file: int8 components (C array, no per-element Python work to load), the
    1/norm that makes it unit length, and its base64 text (saved back as is). Loading 10,000 of them used to take
    seconds of Python loops after every file change (the search right after an import)."""
    __slots__ = ("a", "inv", "b64")

    def __init__(self, b64: str) -> None:
        self.b64 = b64
        self.a = array("b", base64.b64decode(b64))
        n = math.sqrt(_sumprod(self.a, self.a)) if _sumprod else math.sqrt(sum(x * x for x in self.a))
        self.inv = 1.0 / n if n else 0.0

    def __len__(self) -> int:
        return len(self.a)

    def floats(self) -> list[float]:
        return [x * self.inv for x in self.a]


def _unpack(s: str) -> list[float]:
    return Vec(s).floats()


def key_of(fact: str) -> str:
    return hashlib.sha256(" ".join((fact or "").split()).encode()).hexdigest()[:20]


def cosine(a: "list[float] | Vec", b: "list[float] | Vec") -> float:
    """Cosine of two unit vectors; either side may be a stored ``Vec`` (int8 + 1/norm)."""
    scale = 1.0
    if isinstance(a, Vec):
        a, scale = a.a, scale * a.inv
    if isinstance(b, Vec):
        b, scale = b.a, scale * b.inv
    if len(a) != len(b):
        return 0.0
    return (_sumprod(a, b) if _sumprod else sum(x * y for x, y in zip(a, b))) * scale


class FactVectors:
    def __init__(self, path: Path, embed: Optional[Embed] = None) -> None:
        self.path = Path(path)
        self.embed = embed if embed is not None else default_embed
        self._vec: dict[str, list[float]] = {}
        self._stamp: tuple = ()
        self._failed = 0.0
        self._q: "OrderedDict[str, list[float]]" = OrderedDict()
        self._lock = threading.RLock()
        self._sync_lock = threading.Lock()

    # -- file ----------------------------------------------------------------------------------------------------
    def _load(self) -> dict[str, list[float]]:
        with self._lock:
            try:
                st = self.path.stat()
                stamp = (st.st_mtime_ns, st.st_size)
            except OSError:
                self._vec, self._stamp = {}, ()
                return self._vec
            if stamp != self._stamp:
                try:
                    doc = json.loads(self.path.read_text(encoding="utf-8"))
                    # vectors of another embedding model (the Titan era, before 2026-11-23) are a different space: drop them,
                    # sync() re-embeds the facts on the next catch-up
                    raw = (doc.get("v") or {}) if doc.get("m") == MODEL_TAG else {}
                    self._vec = {k: Vec(v) for k, v in raw.items() if isinstance(v, str)}
                except (OSError, ValueError, TypeError):
                    self._vec = {}
                self._stamp = stamp
            return self._vec

    def _save(self, vec: dict[str, list[float]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(
            {"m": MODEL_TAG, "v": {k: (v.b64 if isinstance(v, Vec) else _pack(v)) for k, v in vec.items()}},
            separators=(",", ":"),
        )
        fd, tmp_name = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
            os.replace(tmp_name, self.path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def keys(self) -> set[str]:
        with self._lock:
            return set(self._load())

    def vector(self, fact: str) -> Optional[list[float]]:
        with self._lock:
            return self._load().get(key_of(fact))

    def all(self) -> dict[str, list[float]]:
        """Snapshot of every stored vector by fact key (thread-safe copy)."""
        with self._lock:
            return dict(self._load())

    # -- embedding -----------------------------------------------------------------------------------------------
    def _call(self, text: str) -> Optional[list[float]]:
        if self._failed and time.monotonic() - self._failed < FAIL_BACKOFF_S:
            return None
        try:
            v = self.embed(text[:MAX_INPUT])
        except Exception:  # noqa: BLE001 - lexical only
            v = None
        if not v:
            self._failed = time.monotonic()
            return None
        return _norm(v)

    def _call_many(self, texts: list[str]) -> Optional[list[Optional[list[float]]]]:
        """Embed a batch (the default embedder in one request; a custom single-text embedder one by one)."""
        if self._failed and time.monotonic() - self._failed < FAIL_BACKOFF_S:
            return None
        if self.embed is not default_embed:
            out = []
            for t in texts:
                v = self._call(t)
                if v is None:   # the embedder failed: keep what was embedded, stop for now
                    return (out + [None] * (len(texts) - len(out))) if out else None
                out.append(v)
            return out
        try:
            got = default_embed_many(texts, BATCH_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - lexical only
            got = None
        if not got or not any(got):
            self._failed = time.monotonic()
            return None
        return [_norm(v) if v else None for v in got]

    def query(self, text: str) -> Optional[list[float]]:
        t = " ".join((text or "").split())[:MAX_INPUT]
        if not t:
            return None
        with self._lock:
            if t in self._q:
                self._q.move_to_end(t)
                return self._q[t]
        v = self._call(t)
        if v is not None:
            with self._lock:
                self._q[t] = v
                while len(self._q) > 256:
                    self._q.popitem(last=False)
        return v

    def sync(self, facts: list[str], limit: int = 60) -> int:
        """Embed the facts that have no vector (at most ``limit``) and drop every vector whose fact is gone. Returns
        how many were embedded. The embedding requests run outside ``_lock``: a search embedding its query (which
        takes ``_lock``) never waits behind a catch-up (that wait was the 14 s search p95 at 1,000 facts)."""
        with self._sync_lock:   # one catch-up at a time (writer + background thread), without blocking searches
            live = {key_of(f): f for f in facts}
            with self._lock:
                have = set(self._load())
            todo = [(k, f) for k, f in live.items() if k not in have][:limit]
            chunks = [todo[i:i + BATCH] for i in range(0, len(todo), BATCH)]
            got: dict[str, list[float]] = {}
            if chunks:
                from concurrent.futures import ThreadPoolExecutor
                workers = PARALLEL if self.embed is default_embed else 1
                with ThreadPoolExecutor(max_workers=min(workers, len(chunks))) as pool:
                    for chunk, vs in zip(chunks, pool.map(lambda c: self._call_many([f for _, f in c]), chunks)):
                        got.update((k, v) for (k, _), v in zip(chunk, vs or ()) if v is not None)
            with self._lock:
                cur = dict(self._load())
                gone = [k for k in cur if k not in live]
                for k in gone:
                    del cur[k]
                cur.update(got)
                if got or gone:
                    if cur:
                        self._save(cur)
                    else:
                        self.path.unlink(missing_ok=True)
                    self._stamp = ()
            return len(got)

    def drop(self, fact: str) -> None:
        with self._lock:
            cur = dict(self._load())
            if cur.pop(key_of(fact), None) is not None:
                self._save(cur) if cur else self.path.unlink(missing_ok=True)
                self._stamp = ()
