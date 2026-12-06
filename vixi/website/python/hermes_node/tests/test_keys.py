import os
import stat

from hermes_node.keys import DeviceKey, b64url, from_b64url, load_or_create, refresh_signing_string, verify

# Produced by @hermes/client deviceKeyFromSeed (evals/node/vector.ts):
#   pnpm --filter @hermes/evals exec tsx node/vector.ts
JS_SEED = bytes([7] * 32)
JS_PUBLIC_KEY = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw"
JS_MESSAGE = "refresh:00000000-0000-4000-8000-000000000001:1760000000"
JS_SIG = "dfAg4kdC9NejPAfny0KCG0ucdCJALMPivYqTep4Ut9QEoEq8ydpN3rGXrZsP6TXKtWt7kXlZRgl-bgitlXF9Dw"


def test_public_key_matches_hermes_client():
    assert DeviceKey(JS_SEED).public_key == JS_PUBLIC_KEY


def test_refresh_signature_matches_hermes_client_bytes():
    assert refresh_signing_string("00000000-0000-4000-8000-000000000001", 1760000000) == JS_MESSAGE
    # Ed25519 is deterministic, so the same seed + message must give the exact JS signature.
    assert DeviceKey(JS_SEED).sign(JS_MESSAGE) == JS_SIG
    assert verify(JS_PUBLIC_KEY, JS_MESSAGE, JS_SIG)
    assert not verify(JS_PUBLIC_KEY, JS_MESSAGE + "x", JS_SIG)


def test_b64url_roundtrip_unpadded():
    for n in range(0, 40):
        data = os.urandom(n)
        s = b64url(data)
        assert "=" not in s and "+" not in s and "/" not in s
        assert from_b64url(s) == data


def test_key_file_created_0600_and_reloaded(tmp_path):
    home = tmp_path / "h"
    k1 = load_or_create(home)
    path = home / "key"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(home.stat().st_mode) == 0o700
    k2 = load_or_create(home)
    assert k1.public_key == k2.public_key
    assert "seed" not in repr(k1) and JS_PUBLIC_KEY not in repr(k1)
