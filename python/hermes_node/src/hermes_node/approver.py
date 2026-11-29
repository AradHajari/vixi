"""Hardware-backed approver for the local control socket (security review C1 / terminal-isolation residual risk).

The Vixi AI Mac app holds a P-256 key that needs the user's presence to sign (Secure Enclave when available, else a
Keychain key with a user-presence ACL). Its public key is enrolled here once (`approver.json`). From then on:

* `approvals.resolve` with allow=true must carry an ECDSA-P256-SHA256 signature over
  `tavix-approval-v1 \\n approval_id \\n request_id \\n nonce \\n allow \\n sha256(summary) \\n ts`;
* settings that WEAKEN protection (`approval.set` off, `apps.set` adding an app, `resume`) must carry a proof over
  `tavix-op-v1 \\n op \\n sha256(params) \\n challenge \\n ts` where `challenge` is a single-use value from `approver.challenge`;
* enrolment itself needs the socket token and a proof of possession from the new key (a Touch ID prompt in the app).
  Replacing an enrolled key needs a signature by the OLD key.

Signatures are base64url DER (CryptoKit `derRepresentation`), the public key is base64url X9.63 (65 bytes, `04 || X || Y`).
Timestamps must be within SKEW_S of now, each challenge and each signature works once. Everything fails closed.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import time
from pathlib import Path
from typing import Any, Callable

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

from hermes_node.store import read_json, write_json_private
from hermes_node.tools import ToolError

SKEW_S = 30
CHALLENGE_TTL_S = 60
MAX_CHALLENGES = 16
SEEN_MAX = 512
FILE = "approver.json"


def _b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64u(s: str) -> bytes:
    s = s.strip().replace("+", "-").replace("/", "_").rstrip("=")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sha256_hex(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def approval_message(approval_id: int, request_id: str, nonce: str, allow: bool, summary: str, ts: int) -> bytes:
    return "\n".join(["tavix-approval-v1", str(int(approval_id)), request_id, nonce, "allow" if allow else "deny", sha256_hex(summary), str(int(ts))]).encode()


def params_text(op: str, params: dict[str, Any]) -> str:
    """Canonical text of the parameters a proof covers (the Swift app builds the identical string)."""
    if op == "apps.set":
        return "\n".join(sorted({str(a) for a in params.get("apps", [])}))
    if op == "approval.set":
        return "on" if params.get("on") is True else "off"
    if op == "folders.set":
        return f"{params.get('path', '')}\n{'on' if params.get('on') is True else 'off'}"
    if op == "browsers.set":
        return f"{params.get('browser', '')}\n{'on' if params.get('on') is True else 'off'}"
    return ""


def op_message(op: str, params: dict[str, Any], challenge: str, ts: int) -> bytes:
    return "\n".join(["tavix-op-v1", op, sha256_hex(params_text(op, params)), challenge, str(int(ts))]).encode()


def enroll_message(node_id: str, challenge: str, public_key: str, ts: int) -> bytes:
    return "\n".join(["tavix-enroll-v1", node_id, challenge, public_key, str(int(ts))]).encode()


def replace_message(node_id: str, challenge: str, new_public_key: str, ts: int) -> bytes:
    return "\n".join(["tavix-replace-v1", node_id, challenge, new_public_key, str(int(ts))]).encode()


def _load_key(public_key: str) -> ec.EllipticCurvePublicKey:
    raw = _unb64u(public_key)
    if len(raw) != 65 or raw[0] != 4:
        raise ValueError("not an uncompressed P-256 point")
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)


def verify_p256(public_key: str, message: bytes, signature: str) -> bool:
    try:
        _load_key(public_key).verify(_unb64u(signature), message, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def key_id(public_key: str) -> str:
    return hashlib.sha256(_unb64u(public_key)).hexdigest()[:16]


def _denied(code: str, msg: str) -> ToolError:
    return ToolError(code, msg)


class Approver:
    def __init__(self, home: Path, node_id: str, *, required: bool = True, now: Callable[[], float] = time.time):
        self.path = home / FILE
        self.node_id, self.required, self.now = node_id, required, now
        self._challenges: dict[str, float] = {}
        self._seen: dict[str, float] = {}
        raw = read_json(self.path) or {}
        pk = raw.get("public_key") if isinstance(raw, dict) else None
        self.public_key: str | None = pk if isinstance(pk, str) and self._valid(pk) else None

    @staticmethod
    def _valid(pk: str) -> bool:
        try:
            _load_key(pk)
            return True
        except ValueError:
            return False

    @property
    def enrolled(self) -> bool:
        return self.public_key is not None

    def status(self) -> dict[str, Any]:
        return {"enrolled": self.enrolled, "required": self.required, "key_id": key_id(self.public_key) if self.public_key else None}

    # ---------------------------------------------------------------- challenges and freshness
    def new_challenge(self) -> str:
        t = self.now()
        for c in [c for c, exp in self._challenges.items() if exp <= t]:
            del self._challenges[c]
        while len(self._challenges) >= MAX_CHALLENGES:
            self._challenges.pop(next(iter(self._challenges)))
        c = secrets.token_urlsafe(24)
        self._challenges[c] = t + CHALLENGE_TTL_S
        return c

    def _take_challenge(self, c: Any) -> str:
        exp = self._challenges.pop(c, None) if isinstance(c, str) else None
        if exp is None or exp <= self.now():
            raise _denied("proof_invalid", "the proof's challenge is unknown, used or expired")
        return c

    def _fresh(self, ts: Any) -> int:
        if isinstance(ts, bool) or not isinstance(ts, int) or abs(self.now() - ts) > SKEW_S:
            raise _denied("proof_expired", "the signature's timestamp is too old or too far ahead")
        return ts

    def _once(self, sig: str) -> None:
        t = self.now()
        for s in [s for s, exp in self._seen.items() if exp <= t]:
            del self._seen[s]
        if sig in self._seen:
            raise _denied("proof_replayed", "that signature was already used")
        if len(self._seen) >= SEEN_MAX:
            self._seen.pop(next(iter(self._seen)))
        self._seen[sig] = t + 2 * SKEW_S + 5

    def _need_key(self) -> str:
        if not self.public_key:
            raise _denied("approver_not_enrolled", "this Mac's approval key is not set up yet; open the Vixi AI app to enrol it")
        return self.public_key

    # ---------------------------------------------------------------- approvals
    def verify_approval(self, entry: dict[str, Any], req: dict[str, Any]) -> None:
        """Raise ToolError unless `req` carries a fresh, unused signature by the enrolled key over this pending entry."""
        pk = self._need_key()
        sig, ts = req.get("sig"), self._fresh(req.get("ts"))
        if not isinstance(sig, str) or len(sig) > 200:
            raise _denied("signature_required", "Allow needs a signature from the Vixi AI app's approval key")
        msg = approval_message(entry["id"], entry["request_id"], entry["nonce"], True, entry["summary"], ts)
        if not verify_p256(pk, msg, sig):
            raise _denied("signature_invalid", "the approval signature does not match")
        self._once(sig)

    # ---------------------------------------------------------------- weakening settings
    def verify_op(self, op: str, req: dict[str, Any]) -> None:
        if not self.required and not self.enrolled:
            return
        pk = self._need_key()
        proof = req.get("proof")
        if not isinstance(proof, dict):
            raise _denied("proof_required", f"{op} needs a fresh approval from the Vixi AI app (Touch ID)")
        ts = self._fresh(proof.get("ts"))
        challenge = self._take_challenge(proof.get("challenge"))
        sig = proof.get("sig")
        if not isinstance(sig, str) or len(sig) > 200 or not verify_p256(pk, op_message(op, req, challenge, ts), sig):
            raise _denied("proof_invalid", "the approval proof does not match")
        self._once(sig)

    # ---------------------------------------------------------------- enrolment
    def enroll(self, req: dict[str, Any]) -> dict[str, Any]:
        new_pk = req.get("public_key")
        if not isinstance(new_pk, str) or not self._valid(new_pk):
            raise ToolError("invalid_args", "public_key must be a base64url P-256 point (65 bytes)")
        ts = self._fresh(req.get("ts"))
        challenge = self._take_challenge(req.get("challenge"))
        sig = req.get("sig")
        if not isinstance(sig, str) or not verify_p256(new_pk, enroll_message(self.node_id, challenge, new_pk, ts), sig):
            raise _denied("proof_invalid", "the new key did not sign the enrolment challenge")
        if self.public_key and self.public_key != new_pk:
            old = req.get("old_sig")
            if not isinstance(old, str) or not verify_p256(self.public_key, replace_message(self.node_id, challenge, new_pk, ts), old):
                raise _denied("proof_required", "replacing the approval key needs a signature by the current key")
        self._once(sig)
        self.public_key = new_pk
        write_json_private(self.path, {"public_key": new_pk, "alg": "ES256-P256-X963", "enrolled_at": int(self.now())})
        return self.status()
