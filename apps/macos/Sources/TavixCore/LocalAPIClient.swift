import Foundation
import Darwin

public struct ComputerStatus: Codable, Equatable, Sendable {
    public struct Permissions: Codable, Equatable, Sendable { public var accessibility: Bool; public var screen_recording: Bool }
    /// Set when the agent (or the cloud) wanted to use this computer while it was not ready: what is missing, and when.
    public struct Attention: Codable, Equatable, Sendable {
        public var at: Double
        public var missing: [String]
        public var no_apps: Bool
    }
    public var attention: Attention?
    /// Apps the person chose "Always allow" for (never asked again except for quit, close, delete, send, pay). Absent on an older helper.
    public var trusted_apps: [String]?
    public var installed: Bool
    public var permissions: Permissions
    public var apps: [String]
    public var approval: Bool
    public var stopped: Bool
    public var ready: Bool
    public var session: Bool
    public var expires_in: Int
}

public struct FolderStatus: Codable, Equatable, Sendable, Identifiable {
    public var path: String
    public var on: Bool
    public var id: String { path }
}

public struct NodeStatus: Codable, Equatable, Sendable {
    /// Folders Vixi may work in, each switched on or off. Absent on an older helper.
    public var folders: [FolderStatus]?
    /// Browsers Vixi may use on this Mac (`["safari"]` when the Safari switch is on). Absent on an older helper.
    public var browsers: [String]?
    public var version: String?
    public var node_id: String?
    public var name: String?
    public var computer: ComputerStatus
    public var pending_approvals: Int
    /// This Mac's questions also go to the user's phone (first answer wins). Absent on an older helper.
    public var remote_approvals: Bool?
    /// The helper's view of this Mac's hardware approval key. Absent on an older helper.
    public var approver: ApproverStatus?
}

public struct ApproverStatus: Codable, Equatable, Sendable {
    public var enrolled: Bool
    public var required: Bool
    public var key_id: String?
}

public struct ActivityEntry: Codable, Equatable, Sendable, Identifiable {
    public var ts: Double
    public var tool: String
    public var summary: String
    public var outcome: String
    public var id: String { "\(ts)-\(tool)-\(summary)" }
}

public struct PendingApproval: Codable, Equatable, Sendable, Identifiable {
    public var id: Int
    public var summary: String
    public var kind: String
    public var ts: Double
    public var request_id: String?   // signed over with the Allow
    public var timeout_s: Int
    // Richer description from newer helpers (all optional). The helper reports them separately from `summary`, so the
    // panel can show what is really targeted instead of one page-controlled string.
    public var app: String?          // target app name (or bundle id)
    public var bundle_id: String?
    public var role: String?         // element role, e.g. AXButton, AXTextField
    public var label: String?        // element label/title
    public var text_length: Int?     // full length of text that would be typed
    public var text_preview: String? // first characters of that text
    public var grant: String?        // "session": Allow covers this app until the person stops Vixi, and Always allow is offered
}

public extension PendingApproval {
    /// The structured fields must agree with the request text the helper will really execute (`summary`).
    /// A preview that is not literally part of the summary, or a claimed length shorter than the preview, means the details
    /// cannot be trusted: the panel then shows a warning and Allow is disabled (Deny still works).
    var detailsConsistent: Bool {
        if let p = text_preview, !p.isEmpty {
            if !summary.contains(p) { return false }
            if let n = text_length, n < p.count { return false }
        }
        return true
    }

    /// Lines the approval panel shows, most important first. Long page-controlled strings are cut for display only,
    /// and the true length is always stated.
    var detailLines: [(title: String, value: String)] {
        var out: [(String, String)] = []
        if let a = app ?? bundle_id, !a.isEmpty { out.append(("App", bundle_id != nil && app != nil && app != bundle_id ? "\(a) (\(bundle_id!))" : a)) }
        if let r = role, !r.isEmpty { out.append(("Element", label.flatMap { $0.isEmpty ? nil : "\(r): \(Self.clip($0, 120))" } ?? r)) }
        else if let l = label, !l.isEmpty { out.append(("Element", Self.clip(l, 120))) }
        if let n = text_length { out.append(("Text", "\(n) character\(n == 1 ? "" : "s")" + (text_preview.map { $0.isEmpty ? "" : ": \u{201C}\(Self.clip($0, 200))\u{201D}" } ?? ""))) }
        return out
    }
    static func clip(_ s: String, _ n: Int) -> String {
        let one = s.replacingOccurrences(of: "\n", with: " ")
        return one.count > n ? String(one.prefix(n)) + "\u{2026}" : one
    }
}

public enum LocalAPIError: Error, Equatable, LocalizedError {
    /// `notRunning`: nothing accepts connections on the helper's socket (the only error that means "start the helper").
    /// `noReply`: the helper took the connection but did not answer in time (busy, mid-task): it is running.
    case notRunning, failed(String), badReply, noReply
    /// The helper refused with a machine code (`proof_required`, `approver_not_enrolled`, `signature_invalid`, ...).
    case refused(code: String, message: String)
    public var errorDescription: String? {
        switch self {
        case .refused(_, let m): return m
        case .notRunning: return "The Vixi AI helper is not running."
        case .failed(let m): return m
        case .badReply: return "The Vixi AI helper sent an unreadable answer."
        case .noReply: return "The Vixi AI helper did not answer in time."
        }
    }
}

/// Talks JSON lines to hermes-node's local control socket (`python/hermes_node/.../local_api.py`).
public final class LocalAPIClient: @unchecked Sendable {
    private let path: String
    private let queue = DispatchQueue(label: "dev.tavix.localapi")
    /// Emergency stop never waits behind the status/approvals polls on `queue` (a slow helper holds it up to 10 s per request).
    private let urgentQueue = DispatchQueue(label: "dev.tavix.localapi.urgent")
    private let idLock = NSLock()
    private var nextID = 0
    /// Approval nonces from the last `approvals.list`: `approvals.resolve` must echo the one for that request.
    private var nonces: [Int: String] = [:]
    /// Pending approvals as last listed (request id + summary are part of what an Allow signs).
    private var listed: [Int: PendingApproval] = [:]
    /// The Secure Enclave (or Keychain) approval key. nil: this client cannot Allow or weaken settings on a helper that requires signatures.
    public var signer: ApprovalSigner?
    var now: () -> Date = { Date() }

    private let tokenFile: URL?
    /// `tokenFile` defaults to `control.token` next to the socket (what hermes-node writes).
    public init(socket: URL, tokenFile: URL? = nil, signer: ApprovalSigner? = nil) {
        self.signer = signer
        path = socket.path
        self.tokenFile = tokenFile ?? socket.deletingLastPathComponent().appendingPathComponent("control.token")
    }

    /// The helper's control token (0600, same user). nil when the helper does not use one (older helper) or the file is
    /// unreadable; a token file that other users can read is refused. Re-read on every request: it changes on helper restart.
    func readToken() throws -> String? {
        guard let f = tokenFile, FileManager.default.fileExists(atPath: f.path) else { return nil }
        let attrs = try FileManager.default.attributesOfItem(atPath: f.path)
        if let perm = attrs[.posixPermissions] as? Int, perm & 0o077 != 0 { throw LocalAPIError.failed("The helper's control token is readable by other users.") }
        let t = (try String(contentsOf: f, encoding: .utf8)).trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    /// `urgent`: runs on its own queue, so it is not queued behind other requests. `timeout`: seconds per send/receive.
    public func request(_ op: String, _ fields: [String: Any] = [:], timeout: Int = 10, urgent: Bool = false) async throws -> Any {
        try await withCheckedThrowingContinuation { cont in
            (urgent ? urgentQueue : queue).async {
                do { cont.resume(returning: try self.requestSync(op, fields, timeout: timeout)) } catch { cont.resume(throwing: error) }
            }
        }
    }

    private func requestSync(_ op: String, _ fields: [String: Any], timeout: Int) throws -> Any {
        idLock.lock(); nextID += 1; let id = nextID; idLock.unlock()
        var req = fields
        req["op"] = op
        req["id"] = id
        if let t = try readToken() { req["token"] = t }
        let data = try JSONSerialization.data(withJSONObject: req) + Data([0x0a])

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw LocalAPIError.notRunning }
        defer { close(fd) }
        var tv = timeval(tv_sec: timeout, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { throw LocalAPIError.failed("socket path too long") }
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: bytes) }
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard rc == 0 else { throw LocalAPIError.notRunning }
        try data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var offset = 0
            while offset < data.count {
                let n = write(fd, base.advanced(by: offset), data.count - offset)
                if n < 0 {
                    if errno == EINTR { continue }
                    throw LocalAPIError.noReply
                }
                if n == 0 { throw LocalAPIError.noReply }
                offset += n
            }
        }

        let maxReplyBytes = 4 * 1024 * 1024
        var buf = Data()
        var chunk = [UInt8](repeating: 0, count: 65536)
        while !buf.contains(0x0a) {
            let n = read(fd, &chunk, chunk.count)
            if n < 0 {
                if errno == EINTR { continue }
                throw LocalAPIError.noReply
            }
            if n == 0 { throw LocalAPIError.noReply }         // connected, then a timeout or an early close: slow, not stopped
            if buf.count + n > maxReplyBytes { throw LocalAPIError.badReply }
            buf.append(chunk, count: n)
        }
        let line = buf.prefix(while: { $0 != 0x0a })
        guard let obj = try JSONSerialization.jsonObject(with: Data(line)) as? [String: Any] else { throw LocalAPIError.badReply }
        if obj["ok"] as? Bool == true { return obj["result"] as Any }
        let msg = (obj["error"] as? String) ?? "request failed"
        if let code = obj["code"] as? String { throw LocalAPIError.refused(code: code, message: msg) }
        throw LocalAPIError.failed(msg)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ any: Any) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: any))
    }

    /// `fresh: false` (the background poll while no window is open) lets the helper answer from what it last saw instead of
    /// probing the computer again; helpers that do not know the field ignore it.
    public func status(fresh: Bool? = nil) async throws -> NodeStatus {
        // attention: this app opens what the helper's node.attention asks for (the missing Privacy pane), so the helper
        // may tell the agent the page is opening (S13-B2). Other pollers (the Tauri desktop app) do not send it.
        var fields: [String: Any] = ["attention": true]
        if let fresh { fields["fresh"] = fresh }
        return try decode(NodeStatus.self, try await request("status", fields))
    }
    /// Not queued behind the polls. Gives up after `timeout` s: the caller then stops the helper through launchd instead.
    /// The helper marks itself stopped at once but replies only after ending the driver (`revoke --all` up to 5 s, then
    /// terminate up to 3 s), so a shorter timeout would boot out a healthy helper on an ordinary Stop.
    public func emergencyStop(timeout: Int = 9) async throws { _ = try await request("stop", timeout: timeout, urgent: true) }
    public func activity() async throws -> [ActivityEntry] { try decode([ActivityEntry].self, try await request("activity")) }

    // MARK: settings that weaken protection carry a user-presence proof
    /// Asks without a proof first (removing an app or turning protection ON needs none); if the helper says it needs one, signs and retries.
    private func withProof(_ op: String, paramsText: String, reason: String, _ fields: [String: Any] = [:]) async throws {
        do { _ = try await request(op, fields) }
        catch LocalAPIError.refused(let code, _) where code == "proof_required" {
            guard let signer else { throw ApproverError.notEnrolled }
            let challenge = try await challenge()
            let ts = Int(now().timeIntervalSince1970)
            let sig = try await sign(signer, ApproverMessages.op(op, paramsText: paramsText, challenge: challenge, ts: ts), reason)
            var f = fields
            f["proof"] = ["challenge": challenge, "ts": ts, "sig": sig.base64URL]
            _ = try await request(op, f)
        }
    }
    public func setApps(_ apps: [String]) async throws {
        try await withProof("apps.set", paramsText: ApproverMessages.paramsText(op: "apps.set", apps: apps), reason: "Let Vixi use these apps on your Mac", ["apps": apps])
    }
    /// Switch one allowed folder on or off. Turning it on needs Touch ID; off does not.
    public func setFolder(_ path: String, on: Bool) async throws {
        try await withProof("folders.set", paramsText: ApproverMessages.paramsText(op: "folders.set", on: on, path: path), reason: "Let Vixi use this folder", ["path": path, "on": on])
    }
    /// Let Vixi use a browser (Safari) on this Mac. Turning it on needs Touch ID; off does not.
    public func setBrowser(_ name: String, on: Bool) async throws {
        let fields: [String: Any] = ["browser": name, "on": on]
        if on {
            try await withProof("browsers.set", paramsText: ApproverMessages.paramsText(op: "browsers.set", on: on, path: name), reason: name == "vixi-chrome" ? "Let Vixi open its own Chrome window" : "Let Vixi use Safari", fields)
        } else {
            _ = try await request("browsers.set", fields)
        }
    }
    public func setApproval(_ on: Bool) async throws {
        try await withProof("approval.set", paramsText: ApproverMessages.paramsText(op: "approval.set", on: on),
                            reason: on ? "Ask before Vixi acts on your Mac" : "Stop asking before Vixi acts on your Mac", ["on": on])
    }
    public func resume() async throws { try await withProof("resume", paramsText: "", reason: "Let Vixi control your Mac again") }

    private func challenge() async throws -> String {
        guard let c = (try await request("approver.challenge") as? [String: Any])?["challenge"] as? String else { throw LocalAPIError.badReply }
        return c
    }
    /// Signing prompts the user (Touch ID), so it never runs on the socket queue or the main thread.
    private func sign(_ signer: ApprovalSigner, _ msg: Data, _ reason: String) async throws -> Data {
        try await Task.detached(priority: .userInitiated) { try signer.sign(msg, reason: reason) }.value
    }

    // MARK: enrolment
    public enum ApproverState: Equatable, Sendable { case ready, needsEnrolment, mismatch, unsupported, noKey }

    /// Compares what the helper trusts with the key this app holds.
    public func approverState() async throws -> ApproverState { approverState(from: try await status()) }

    /// The same, from a status the caller already fetched (the 2 s poll): no second `status` round trip.
    public func approverState(from st: NodeStatus) -> ApproverState {
        guard let a = st.approver else { return .unsupported }
        guard let signer else { return .noKey }
        if !a.enrolled { return .needsEnrolment }
        return (try? signer.keyID()) == a.key_id ? .ready : .mismatch
    }

    /// First pairing / first launch: shows Touch ID once (the new key signs the helper's challenge), then the helper stores the public key.
    /// Re-enrolling a different key is refused by the helper unless the old key signs too (not offered here).
    public func enrollApprover() async throws {
        guard let signer else { throw ApproverError.unavailable("no signer") }
        let st = try await status()
        guard let nodeID = st.node_id else { throw LocalAPIError.badReply }
        let pub = try signer.publicKeyString()
        let ch = try await challenge()
        let ts = Int(now().timeIntervalSince1970)
        let sig = try await sign(signer, ApproverMessages.enroll(nodeID: nodeID, challenge: ch, publicKey: pub, ts: ts), "Set up Vixi AI to ask for your Touch ID before Vixi acts on your Mac")
        _ = try await request("approver.enroll", ["public_key": pub, "challenge": ch, "ts": ts, "sig": sig.base64URL])
    }

    // MARK: approvals
    public func pendingApprovals() async throws -> [PendingApproval] {
        let raw = try await request("approvals.list")
        let rows = (raw as? [[String: Any]]) ?? []
        let decoded = try decode([PendingApproval].self, raw)
        queue.sync {
            nonces = Dictionary(uniqueKeysWithValues: rows.compactMap { r in
                guard let id = r["id"] as? Int, let n = r["nonce"] as? String else { return nil }
                return (id, n)
            })
            listed = Dictionary(decoded.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        }
        return decoded
    }
    /// Deny needs no signature. Allow is signed over (id, request id, nonce, decision, SHA-256 of the summary that was shown, time) by the
    /// approval key, which shows Touch ID itself: that one prompt is the user's confirmation.
    public func resolve(_ id: Int, allow: Bool, always: Bool = false, reason: String? = nil) async throws {
        var f: [String: Any] = ["approval_id": id, "allow": allow]
        if allow && always { f["always"] = true }       // honoured by the helper only where the sheet offered it, and only with a signed Allow
        let (nonce, entry) = queue.sync { (nonces[id], listed[id]) }
        if let n = nonce { f["nonce"] = n }
        if allow, let signer, let n = nonce, let e = entry, let rid = e.request_id {
            let ts = Int(now().timeIntervalSince1970)
            let msg = ApproverMessages.approval(id: id, requestID: rid, nonce: n, allow: true, summary: e.summary, ts: ts)
            let sig = try await sign(signer, msg, reason ?? "Allow Vixi AI to: \(String(e.summary.prefix(200)))")
            f["sig"] = sig.base64URL
            f["ts"] = ts
        }
        _ = try await request("approvals.resolve", f)
    }

    /// Stop "Always allow" for one app. Taking a privilege away needs no Touch ID.
    public func untrust(_ bundleID: String) async throws {
        _ = try await request("apps.untrust", ["bundle_id": bundleID])
    }
}
