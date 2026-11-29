// Minimal software WebAuthn authenticator (ES256, "none" attestation) so control tests exercise real passkey
// verification: registration + assertions with user verification, counters and origin/RP binding.
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

export class SoftAuthenticator {
  readonly credentialId = randomBytes(16);
  private privateKey: KeyObject;
  private publicJwk: { x: string; y: string };
  counter = 0;
  constructor(public origin: string, public rpId: string, public userVerified = true) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    this.publicJwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  }

  private flags(extra: number) { return 0x01 /* UP */ | (this.userVerified ? 0x04 /* UV */ : 0) | extra; }

  private authData(attested: boolean): Buffer {
    const counter = Buffer.alloc(4); counter.writeUInt32BE(this.counter);
    const head = Buffer.concat([sha(this.rpId), Buffer.from([this.flags(attested ? 0x40 : 0)]), counter]);
    if (!attested) return head;
    const cose = new Map<number, number | Uint8Array>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(this.publicJwk.x, "base64url")], [-3, Buffer.from(this.publicJwk.y, "base64url")],
    ]);
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(this.credentialId.length);
    return Buffer.concat([head, Buffer.alloc(16), idLen, this.credentialId, Buffer.from(isoCBOR.encode(cose as never))]);
  }

  private clientData(type: string, challenge: string, origin = this.origin) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  /** Response for navigator.credentials.create(options). */
  register(options: { challenge: string }) {
    const clientDataJSON = this.clientData("webauthn.create", options.challenge);
    const attestationObject = isoCBOR.encode(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.authData(true)]]) as never);
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: "public-key", clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] },
    };
  }

  /** Response for navigator.credentials.get(options). `origin` overrides the page origin (phishing test). */
  assert(options: { challenge: string }, opts: { origin?: string } = {}) {
    this.counter += 1;
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, opts.origin);
    const authenticatorData = this.authData(false);
    const signer = createSign("SHA256");
    signer.update(Buffer.concat([authenticatorData, sha(clientDataJSON)]));
    const signature = signer.sign(this.privateKey); // DER, as WebAuthn expects for ES256
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: "public-key", clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authenticatorData), signature: b64u(signature), userHandle: undefined },
    };
  }
}
