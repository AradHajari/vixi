import Foundation
import CryptoKit
import LocalAuthentication
import Security

// C ABI used by src/presence.rs. Every returned string is malloc'ed: the caller releases it with vixi_free.

private func b64u(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
private func unb64u(_ s: String) -> Data? {
    var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    t += String(repeating: "=", count: (4 - t.count % 4) % 4)
    return Data(base64Encoded: t)
}
private func cstr(_ s: String) -> UnsafeMutablePointer<CChar>? { strdup(s) }

/// Secure Enclave P-256 key that needs the user's presence (Touch ID, or the login password as fallback) for every use.
/// CryptoKit's `dataRepresentation` is opaque and device-bound; it is kept in a 0600 file next to the app's data.
private enum Enclave {
    static func blob(_ path: String, create: Bool) throws -> Data {
        if let d = FileManager.default.contents(atPath: path), !d.isEmpty { return d }
        guard create else { throw NSError(domain: "vixi", code: 1) }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &err) else {
            throw err!.takeRetainedValue()
        }
        let k = try SecureEnclave.P256.Signing.PrivateKey(accessControl: ac)
        let d = k.dataRepresentation
        let url = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try d.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        return d
    }
    static func key(_ path: String, reason: String?) throws -> SecureEnclave.P256.Signing.PrivateKey {
        let d = try blob(path, create: true)
        let ctx = LAContext()
        if let r = reason { ctx.localizedReason = r; ctx.localizedCancelTitle = "Deny" }
        return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: d, authenticationContext: ctx)
    }
}

@_cdecl("vixi_se_available")
public func vixi_se_available() -> Int32 { SecureEnclave.isAvailable ? 1 : 0 }

/// "ok:<base64url X9.63 public key>" or "unavailable:<why>".
@_cdecl("vixi_se_public_key")
public func vixi_se_public_key(_ path: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    do { return cstr("ok:" + b64u(try Enclave.key(String(cString: path), reason: nil).publicKey.x963Representation)) }
    catch { return cstr("unavailable:\(error.localizedDescription)") }
}

/// Signs the base64url message after Touch ID: "ok:<base64url DER signature>", "cancelled" or "unavailable:<why>".
@_cdecl("vixi_se_sign")
public func vixi_se_sign(_ path: UnsafePointer<CChar>, _ message: UnsafePointer<CChar>, _ reason: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    guard let msg = unb64u(String(cString: message)) else { return cstr("unavailable:bad message") }
    let p = String(cString: path)
    guard FileManager.default.fileExists(atPath: p) || SecureEnclave.isAvailable else { return cstr("unavailable:no Secure Enclave") }
    do { return cstr("ok:" + b64u(try Enclave.key(p, reason: String(cString: reason)).signature(for: msg).derRepresentation)) }
    catch { return cstr("cancelled") }   // declined, timed out or locked out: nothing is signed
}

/// Touch ID or the login password, nothing signed. 1 confirmed, 0 cancelled, -1 not available on this Mac.
@_cdecl("vixi_confirm")
public func vixi_confirm(_ reason: UnsafePointer<CChar>) -> Int32 {
    let ctx = LAContext()
    ctx.localizedCancelTitle = "Deny"
    var err: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { return -1 }
    let sem = DispatchSemaphore(value: 0)
    var ok: Int32 = 0
    ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(cString: reason)) { good, _ in ok = good ? 1 : 0; sem.signal() }
    sem.wait()
    return ok
}

@_cdecl("vixi_free")
public func vixi_free(_ p: UnsafeMutablePointer<CChar>?) { free(p) }
