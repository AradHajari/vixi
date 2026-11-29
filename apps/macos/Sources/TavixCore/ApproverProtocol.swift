import Foundation
import CryptoKit

/// The signed messages the helper (`python/hermes_node/src/hermes_node/approver.py`) verifies. Byte-for-byte the same
/// strings: fields joined with "\n", UTF-8, no trailing newline. Keep in sync with approver.py (a shared test vector pins it).
public enum ApproverMessages {
    public static func sha256Hex(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    public static func approval(id: Int, requestID: String, nonce: String, allow: Bool, summary: String, ts: Int) -> Data {
        Data(["tavix-approval-v1", String(id), requestID, nonce, allow ? "allow" : "deny", sha256Hex(summary), String(ts)].joined(separator: "\n").utf8)
    }

    /// What a proof for `op` covers: the apps (sorted, unique, newline-joined) for apps.set, "on"/"off" for approval.set,
    /// "<path>\non|off" for folders.set, "<browser>\non|off" for browsers.set (`path` carries the browser name), nothing otherwise.
    public static func paramsText(op: String, apps: [String] = [], on: Bool = false, path: String = "") -> String {
        switch op {
        case "apps.set": return Array(Set(apps)).sorted().joined(separator: "\n")
        case "approval.set": return on ? "on" : "off"
        case "folders.set": return "\(path)\n\(on ? "on" : "off")"
        case "browsers.set": return "\(path)\n\(on ? "on" : "off")"
        default: return ""
        }
    }

    public static func op(_ op: String, paramsText: String, challenge: String, ts: Int) -> Data {
        Data(["tavix-op-v1", op, sha256Hex(paramsText), challenge, String(ts)].joined(separator: "\n").utf8)
    }

    public static func enroll(nodeID: String, challenge: String, publicKey: String, ts: Int) -> Data {
        Data(["tavix-enroll-v1", nodeID, challenge, publicKey, String(ts)].joined(separator: "\n").utf8)
    }

    public static func replace(nodeID: String, challenge: String, newPublicKey: String, ts: Int) -> Data {
        Data(["tavix-replace-v1", nodeID, challenge, newPublicKey, String(ts)].joined(separator: "\n").utf8)
    }
}

public extension Data {
    /// base64url without padding (the helper's format for keys and signatures).
    var base64URL: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    init?(base64URL s: String) {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        t += String(repeating: "=", count: (4 - t.count % 4) % 4)
        self.init(base64Encoded: t)
    }
}

/// A key the user must touch to use. Production: Secure Enclave (or a user-presence Keychain key); tests inject a software one.
public protocol ApprovalSigner: Sendable {
    /// "secure-enclave" or "keychain" (shown in Settings and the docs; the helper does not care).
    var kind: String { get }
    /// X9.63 uncompressed P-256 point (65 bytes). Does not prompt.
    func publicKeyX963() throws -> Data
    /// ECDSA P-256 / SHA-256 over `message`, DER encoded. Prompts for Touch ID / password with `reason`; throws if the user declines.
    func sign(_ message: Data, reason: String) throws -> Data
    /// Short id of the public key (what the helper reports as `key_id`). The hardware signers cache it.
    func keyID() throws -> String
}

public enum ApproverKeyID {
    public static func of(_ publicKeyX963: Data) -> String { SHA256.hash(data: publicKeyX963).prefix(8).map { String(format: "%02x", $0) }.joined() }
}

public extension ApprovalSigner {
    func publicKeyString() throws -> String { try publicKeyX963().base64URL }
    func keyID() throws -> String { ApproverKeyID.of(try publicKeyX963()) }
}

public enum ApproverError: Error, Equatable, LocalizedError {
    case unavailable(String), cancelled, notEnrolled, mismatch
    public var errorDescription: String? {
        switch self {
        case .unavailable(let m): return "This Mac cannot create an approval key: \(m)"
        case .cancelled: return "Approval was cancelled."
        case .notEnrolled: return "This Mac's approval key is not set up yet."
        case .mismatch: return "The helper trusts a different approval key than this app holds. Remove approver.json from the helper folder in Terminal and open Vixi AI again."
        }
    }
}
