import { refreshSigningString as protocolSigningString } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { b64url, deviceKeyFromSeed, fromB64url, jwtExp, loadOrCreateDeviceKey, refreshSigningString, verify } from "../src/background/keys";
import { memoryKV } from "../src/background/store";

// Same vector as python/hermes_node/tests/test_keys.py, produced by @hermes/client (evals/node/vector.ts).
const SEED = new Uint8Array(32).fill(7);
const PUBLIC_KEY = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw";
const MESSAGE = "refresh:00000000-0000-4000-8000-000000000001:1760000000";
const SIG = "dfAg4kdC9NejPAfny0KCG0ucdCJALMPivYqTep4Ut9QEoEq8ydpN3rGXrZsP6TXKtWt7kXlZRgl-bgitlXF9Dw";

describe("device key", () => {
  it("matches the @hermes/client / hermes-node cross-check vector", () => {
    const k = deviceKeyFromSeed(SEED);
    expect(k.publicKey).toBe(PUBLIC_KEY);
    expect(k.sign(MESSAGE)).toBe(SIG);
    expect(verify(PUBLIC_KEY, MESSAGE, SIG)).toBe(true);
    expect(verify(PUBLIC_KEY, MESSAGE + "x", SIG)).toBe(false);
  });

  it("builds the same refresh signing string as @hermes/protocol", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(refreshSigningString(id, 1760000000)).toBe(MESSAGE);
    expect(refreshSigningString(id, 1760000000)).toBe(protocolSigningString(id, 1760000000));
  });

  it("round-trips unpadded base64url", () => {
    for (let n = 0; n < 40; n++) {
      const data = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
      const s = b64url(data);
      expect(s).not.toMatch(/[=+/]/);
      expect([...fromB64url(s)]).toEqual([...data]);
    }
  });

  it("creates the seed once and reloads it", async () => {
    const kv = memoryKV();
    const a = await loadOrCreateDeviceKey(kv, () => SEED.slice());
    const b = await loadOrCreateDeviceKey(kv, () => new Uint8Array(32));
    expect(a.publicKey).toBe(PUBLIC_KEY);
    expect(b.publicKey).toBe(PUBLIC_KEY);
    expect(kv.data.deviceKey).toBe(b64url(SEED));
  });

  it("reads exp from a JWT", () => {
    const payload = b64url(new TextEncoder().encode(JSON.stringify({ sub: "u", exp: 1234 })));
    expect(jwtExp(`h.${payload}.s`)).toBe(1234);
    expect(jwtExp("garbage")).toBeNull();
  });
});
