import Foundation
import CryptoKit
import LocalAuthentication
import Security

/// Secure Enclave P-256 key that needs the user's presence (Touch ID, or the login password as the fallback) for every signature.
/// CryptoKit hands back an opaque, device-bound `dataRepresentation`; it is only usable on this Mac's Secure Enclave and is kept in a 0600 file.
/// Works for ad-hoc / locally signed builds (verified empirically: creation with `.userPresence` succeeds unsigned).
public final class SecureEnclaveSigner: ApprovalSigner, @unchecked Sendable {
    public let kind = "secure-enclave"
    private let blobURL: URL
    private let lock = NSLock()

    public static var isAvailable: Bool { SecureEnclave.isAvailable }

    public init(blobURL: URL) { self.blobURL = blobURL }

    public var hasKey: Bool { FileManager.default.fileExists(atPath: blobURL.path) }

    private func blob(create: Bool) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        if let d = try? Data(contentsOf: blobURL), !d.isEmpty { return d }
        guard create else { throw ApproverError.notEnrolled }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &err) else {
            throw ApproverError.unavailable(err?.takeRetainedValue().localizedDescription ?? "access control")
        }
        do {
            let k = try SecureEnclave.P256.Signing.PrivateKey(accessControl: ac)
            let d = k.dataRepresentation
            try FileManager.default.createDirectory(at: blobURL.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try d.write(to: blobURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: blobURL.path)
            return d
        } catch let e as ApproverError { throw e } catch { throw ApproverError.unavailable("\(error)") }
    }

    private func key(reason: String?, create: Bool) throws -> SecureEnclave.P256.Signing.PrivateKey {
        let d = try blob(create: create)
        let ctx = LAContext()
        if let r = reason { ctx.localizedReason = r; ctx.localizedCancelTitle = "Deny" }
        return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: d, authenticationContext: ctx)
    }

    /// The public key and its id, read once per key blob. The app's status poll asks for the key id every few seconds, and
    /// each read used to reopen the blob and build an LAContext and an Enclave key: measurable idle CPU. The cache is tied to
    /// the blob file (device, inode, size, mtime), so a replaced or removed key is read again; `forgetCachedKey()` drops it.
    private var cached: (stamp: FileStamp, pub: Data, id: String)?
    /// How many times the key was really loaded for its public half (tests).
    private(set) var publicKeyLoads = 0

    public func publicKeyX963() throws -> Data { try cachedPublic().pub }
    public func keyID() throws -> String { try cachedPublic().id }
    public func forgetCachedKey() { lock.lock(); cached = nil; lock.unlock() }

    private func cachedPublic() throws -> (pub: Data, id: String) {
        lock.lock()
        if let c = cached, let s = FileStamp(blobURL), c.stamp == s { lock.unlock(); return (c.pub, c.id) }
        lock.unlock()
        // Stamp taken before the read: a blob replaced while it was being read must not be cached under the new file's stamp
        // with the old key (no stamp before = the read below creates the key, so the stamp after is that new key's).
        let before = FileStamp(blobURL)
        let pub = try key(reason: nil, create: true).publicKey.x963Representation   // creates the key on first use
        let id = ApproverKeyID.of(pub)
        lock.lock(); defer { lock.unlock() }
        publicKeyLoads += 1
        if let s = FileStamp(blobURL), before == nil || before == s { cached = (s, pub, id) }
        return (pub, id)
    }

    public func sign(_ message: Data, reason: String) throws -> Data {
        do { return try key(reason: reason, create: true).signature(for: message).derRepresentation }
        catch let e as ApproverError { throw e }
        catch { throw ApproverError.cancelled }   // declined, timed out or Touch ID locked out: nothing is signed
    }
}

/// Fallback when there is no Secure Enclave (older Intel Macs, VMs): a P-256 key in the login Keychain whose access control demands user presence
/// for every use. Weaker than the Enclave: the key material can in principle be exported by a process the user approves a Keychain prompt for.
public final class KeychainP256Signer: ApprovalSigner, @unchecked Sendable {
    public let kind = "keychain"
    private let tag: Data
    public init(tag: String = "dev.tavix.approver.p256") { self.tag = Data(tag.utf8) }

    private func lookup(reason: String?) -> SecKey? {
        var q: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
                                kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef as String: true]
        if let r = reason { let c = LAContext(); c.localizedReason = r; q[kSecUseAuthenticationContext as String] = c }
        var out: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? (out as! SecKey?) : nil
    }

    private func key(reason: String?) throws -> SecKey {
        if let k = lookup(reason: reason) { return k }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .userPresence, &err) else {
            throw ApproverError.unavailable(err?.takeRetainedValue().localizedDescription ?? "access control")
        }
        let attrs: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag, kSecAttrAccessControl as String: ac],
        ]
        guard let k = SecKeyCreateRandomKey(attrs as CFDictionary, &err) else { throw ApproverError.unavailable(err?.takeRetainedValue().localizedDescription ?? "key") }
        return k
    }

    /// Read once (a Keychain query each time showed up in the app's idle CPU): the key behind this tag is never replaced
    /// by the app; `forgetCachedKey()` makes the next call look it up again.
    private let lock = NSLock()
    private var cached: (pub: Data, id: String)?
    public func forgetCachedKey() { lock.lock(); cached = nil; lock.unlock() }

    public func publicKeyX963() throws -> Data { try cachedPublic().pub }
    public func keyID() throws -> String { try cachedPublic().id }

    private func cachedPublic() throws -> (pub: Data, id: String) {
        lock.lock(); if let c = cached { lock.unlock(); return c }; lock.unlock()
        guard let pub = SecKeyCopyPublicKey(try key(reason: nil)), let d = SecKeyCopyExternalRepresentation(pub, nil) as Data? else { throw ApproverError.unavailable("public key") }
        let c = (pub: d, id: ApproverKeyID.of(d))
        lock.lock(); cached = c; lock.unlock()
        return c
    }

    public func sign(_ message: Data, reason: String) throws -> Data {
        let k = try key(reason: reason)
        var err: Unmanaged<CFError>?
        guard let sig = SecKeyCreateSignature(k, .ecdsaSignatureMessageX962SHA256, message as CFData, &err) as Data? else { throw ApproverError.cancelled }
        return sig   // already DER
    }
}

/// Identity of a file on disk, to notice it was replaced or rewritten without reading it.
struct FileStamp: Equatable {
    let dev: Int32, ino: UInt64, size: Int64, mtimeSec: Int, mtimeNsec: Int
    init?(_ url: URL) {
        var st = stat()
        guard stat(url.path, &st) == 0 else { return nil }
        dev = st.st_dev; ino = st.st_ino; size = st.st_size
        mtimeSec = st.st_mtimespec.tv_sec; mtimeNsec = st.st_mtimespec.tv_nsec
    }
}

public enum ApproverKeys {
    /// Secure Enclave when this Mac has one (or already holds one for this app), else the user-presence Keychain key.
    public static func makeDefault(paths: TavixPaths) -> ApprovalSigner {
        let se = SecureEnclaveSigner(blobURL: paths.support.appendingPathComponent("approver.key"))
        if se.hasKey || SecureEnclaveSigner.isAvailable { return se }
        return KeychainP256Signer()
    }
}
