import XCTest
import CryptoKit
@testable import TavixCore

/// A software P-256 key standing in for the Secure Enclave (same CryptoKit types and encodings, no Touch ID).
final class SoftSigner: ApprovalSigner, @unchecked Sendable {
    let kind = "software"
    let key = P256.Signing.PrivateKey()
    var declines = false
    var signedReasons: [String] = []
    func publicKeyX963() throws -> Data { key.publicKey.x963Representation }
    func sign(_ message: Data, reason: String) throws -> Data {
        signedReasons.append(reason)
        if declines { throw ApproverError.cancelled }
        return try key.signature(for: message).derRepresentation
    }
    func verify(_ sig: String, _ msg: Data) -> Bool {
        guard let d = Data(base64URL: sig), let s = try? P256.Signing.ECDSASignature(derRepresentation: d) else { return false }
        return key.publicKey.isValidSignature(s, for: msg)
    }
}

/// A scripted helper: answers each request with `handler(request)`, records requests.
final class ScriptedHelper: @unchecked Sendable {
    let path: String
    private let fd: Int32
    private(set) var requests: [[String: Any]] = []
    private let lock = NSLock()
    private var stopped = false
    init(handler: @escaping @Sendable ([String: Any]) -> [String: Any]) {
        let p = NSTemporaryDirectory() + "h\(getpid())-\(UInt32.random(in: 0..<1_000_000)).sock"
        path = p
        unlink(p)
        let s = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: Array(p.utf8)) }
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(s, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        listen(s, 8)
        fd = s
        Thread.detachNewThread { [self] in
            while true {
                let c = accept(s, nil, nil)
                if c < 0 { return }
                var buf = [UInt8](repeating: 0, count: 65536)
                let n = read(c, &buf, buf.count)
                if n > 0, let obj = try? JSONSerialization.jsonObject(with: Data(buf[0..<n])) as? [String: Any] {
                    lock.lock(); requests.append(obj); lock.unlock()
                    var out = handler(obj); out["id"] = obj["id"]
                    let line = (try! JSONSerialization.data(withJSONObject: out)) + Data([0x0a])
                    _ = line.withUnsafeBytes { write(c, $0.baseAddress, line.count) }
                }
                close(c)
            }
        }
    }
    deinit { close(fd); unlink(path) }
    func sent(_ op: String) -> [[String: Any]] { lock.lock(); defer { lock.unlock() }; return requests.filter { $0["op"] as? String == op } }
}

func comp() -> [String: Any] { ["installed": true, "permissions": ["accessibility": true, "screen_recording": true], "apps": [], "approval": true, "stopped": false, "ready": true, "session": false, "expires_in": 0] }

final class ApproverTests: XCTestCase {
    // Produced by python/hermes_node (tests/test_signed_approvals.py pins the same constants): proves the message bytes,
    // the X9.63 public key and the DER signatures are interoperable between the app and the helper.
    let pub = "BEccPnWMSQQoW7p-UxGO0PUkresHV9Jb0vjnsNdt-nFM3VIPesqKi5F6zDf1HejwybvjrYWDgucC3CWhLQn3qFg"
    func verify(_ sig: String, _ msg: Data) -> Bool {
        let k = try! P256.Signing.PublicKey(x963Representation: Data(base64URL: pub)!)
        return k.isValidSignature(try! P256.Signing.ECDSASignature(derRepresentation: Data(base64URL: sig)!), for: msg)
    }

    func testMessagesMatchThePythonHelperByteForByte() {
        let m = ApproverMessages.approval(id: 7, requestID: "req00000000000000000000000000001", nonce: "nonce-abc", allow: true, summary: "click Send", ts: 1760000000)
        XCTAssertTrue(verify("MEQCIGtwo0kTNudBNDOBDBVHp8eT3vs4iqLJMvLYbKd_psbxAiBRgjaegwd9XzZU-G2rYADtUhatv9IoG4rn7d0UTgKwAg", m))
        let o = ApproverMessages.op("apps.set", paramsText: ApproverMessages.paramsText(op: "apps.set", apps: ["b.x", "a.y", "b.x"]), challenge: "chal123", ts: 1760000001)
        XCTAssertTrue(verify("MEUCIQCJv-c7-9gV2Tg_5a_2RW4RaNywqmLfiYXqsYaBF7mcBgIgIM111K7gVgZhczp0WL9irCUV6n8JugXETULCQJkSo1s", o))
        let e = ApproverMessages.enroll(nodeID: "node-1", challenge: "chal123", publicKey: pub, ts: 1760000002)
        XCTAssertTrue(verify("MEYCIQDmFDyJm1KDTGjf1wGWKUvCYOSvu567-wcAynXUEx4EEQIhAIY3qWJxcqi7uw7_lSvt79j2lkI19TRQbwgXu41lWfUb", e))
        XCTAssertFalse(verify("MEQCIGtwo0kTNudBNDOBDBVHp8eT3vs4iqLJMvLYbKd_psbxAiBRgjaegwd9XzZU-G2rYADtUhatv9IoG4rn7d0UTgKwAg",
                              ApproverMessages.approval(id: 7, requestID: "req00000000000000000000000000001", nonce: "nonce-abc", allow: false, summary: "click Send", ts: 1760000000)))
    }

    func testBrowserSwitchProofTextMatchesThePythonHelper() {
        // approver.params_text("browsers.set", {"browser": "safari", "on": True}) (test_security.py pins the Python side)
        XCTAssertEqual(ApproverMessages.paramsText(op: "browsers.set", on: true, path: "safari"), "safari\non")
        XCTAssertEqual(ApproverMessages.paramsText(op: "browsers.set", on: false, path: "safari"), "safari\noff")
    }

    func testPairedMeansTokensFileOrKeychainMarker() throws {
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-pair-\(getpid())", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let p = TavixPaths(home: home)
        try p.ensureDirectories()
        let inst = NodeInstaller(paths: p, resources: nil)
        XCTAssertFalse(inst.paired)
        try #"{"paired":true}"#.write(to: p.nodeHome.appendingPathComponent("paired.json"), atomically: true, encoding: .utf8)   // what the helper leaves when tokens are in the Keychain
        XCTAssertTrue(inst.paired)
    }

    func testKeychainAccountMatchesThePythonHelper() {
        // python: "tokens-" + sha256(b"/private/tmp/x-home").hexdigest()[:20]
        XCTAssertEqual(NodeInstaller.tokensAccount(realPath: "/private/tmp/x-home"), "tokens-8ebe6efe5c6f48de6ddf")
    }

    func testBase64URLRoundTrip() {
        let d = Data([0xfb, 0xff, 0xfe, 0x00, 0x01])
        XCTAssertEqual(Data(base64URL: d.base64URL), d)
        XCTAssertFalse(d.base64URL.contains("=") || d.base64URL.contains("+") || d.base64URL.contains("/"))
    }

    func testControlTokenAndDetailNamesMatchTheHelper() throws {
        XCTAssertEqual(TavixPaths(home: URL(fileURLWithPath: "/tmp/x")).nodeToken.lastPathComponent, "control.token")   // TOKEN_FILE in local_api.py
        // the exact fields local_api.py puts in an approvals.list row
        let row = #"{"id":1,"request_id":"r1","nonce":"n","phone_nonce":"p","summary":"s","kind":"computer","ts":1.0,"timeout_s":60,"expires_at":2.0,"app":"Notes","bundle_id":"com.apple.Notes","role":"AXTextArea","label":"Body","text_length":5,"text_preview":"hello"}"#
        let a = try JSONDecoder().decode(PendingApproval.self, from: Data(row.utf8))
        XCTAssertEqual([a.app, a.bundle_id, a.role, a.label, a.text_preview], ["Notes", "com.apple.Notes", "AXTextArea", "Body", "hello"])
        XCTAssertEqual(a.text_length, 5); XCTAssertEqual(a.request_id, "r1")
    }

    func testAllowIsSignedOverWhatWasShownAndDenyIsNot() async throws {
        let signer = SoftSigner()
        let list: [String: Any] = ["ok": true, "result": [["id": 3, "request_id": "rid3", "nonce": "n3", "summary": "click Send", "kind": "computer", "ts": 1.0, "timeout_s": 60]]]
        let h = ScriptedHelper { req in req["op"] as? String == "approvals.list" ? list : ["ok": true, "result": ["resolved": true]] }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), signer: signer)
        _ = try await c.pendingApprovals()
        try await c.resolve(3, allow: true)
        let sent = h.sent("approvals.resolve")[0]
        let ts = sent["ts"] as! Int
        XCTAssertEqual(sent["nonce"] as? String, "n3")
        XCTAssertTrue(signer.verify(sent["sig"] as! String, ApproverMessages.approval(id: 3, requestID: "rid3", nonce: "n3", allow: true, summary: "click Send", ts: ts)))
        XCTAssertFalse(signer.verify(sent["sig"] as! String, ApproverMessages.approval(id: 3, requestID: "rid3", nonce: "n3", allow: true, summary: "click Send and pay", ts: ts)))
        XCTAssertTrue(signer.signedReasons[0].contains("click Send"))
        try await c.resolve(3, allow: false)
        let deny = h.sent("approvals.resolve")[1]
        XCTAssertNil(deny["sig"]); XCTAssertEqual(deny["allow"] as? Bool, false)
        XCTAssertEqual(signer.signedReasons.count, 1)   // deny never prompts
    }

    func testDeclinedTouchIDSendsNothing() async throws {
        let signer = SoftSigner(); signer.declines = true
        let h = ScriptedHelper { req in
            req["op"] as? String == "approvals.list" ? ["ok": true, "result": [["id": 1, "request_id": "r", "nonce": "n", "summary": "s", "kind": "computer", "ts": 1.0, "timeout_s": 60]]] : ["ok": true, "result": ["resolved": true]]
        }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), signer: signer)
        _ = try await c.pendingApprovals()
        do { try await c.resolve(1, allow: true); XCTFail() } catch { XCTAssertEqual(error as? ApproverError, .cancelled) }
        XCTAssertTrue(h.sent("approvals.resolve").isEmpty)
    }

    func testWeakeningSettingsRetryWithAProofOnlyWhenTheHelperAsks() async throws {
        let signer = SoftSigner()
        let h = ScriptedHelper { req in
            switch req["op"] as? String {
            case "approver.challenge": return ["ok": true, "result": ["challenge": "chal-9"]]
            case "apps.set", "approval.set", "resume":
                if req["proof"] == nil, (req["on"] as? Bool) != true, (req["apps"] as? [String])?.isEmpty != true { return ["ok": false, "error": "needs approval", "code": "proof_required"] }
                return ["ok": true, "result": [:]]
            default: return ["ok": false, "error": "unknown"]
            }
        }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), signer: signer)
        try await c.setApproval(true)                 // strengthening: no proof, no prompt
        try await c.setApps([])                       // removing: no proof
        XCTAssertTrue(signer.signedReasons.isEmpty)
        try await c.setApproval(false)
        var proof = h.sent("approval.set").last!["proof"] as! [String: Any]
        XCTAssertEqual(proof["challenge"] as? String, "chal-9")
        XCTAssertTrue(signer.verify(proof["sig"] as! String, ApproverMessages.op("approval.set", paramsText: "off", challenge: "chal-9", ts: proof["ts"] as! Int)))
        XCTAssertFalse(signer.verify(proof["sig"] as! String, ApproverMessages.op("approval.set", paramsText: "on", challenge: "chal-9", ts: proof["ts"] as! Int)))
        try await c.setApps(["b.x", "a.y"])
        proof = h.sent("apps.set").last!["proof"] as! [String: Any]
        XCTAssertTrue(signer.verify(proof["sig"] as! String, ApproverMessages.op("apps.set", paramsText: "a.y\nb.x", challenge: "chal-9", ts: proof["ts"] as! Int)))
        try await c.resume()
        XCTAssertNotNil(h.sent("resume").last!["proof"])
        XCTAssertEqual(signer.signedReasons.count, 3)
    }

    func testWithoutAKeyAWeakeningChangeFailsClosed() async {
        let h = ScriptedHelper { _ in ["ok": false, "error": "needs approval", "code": "proof_required"] }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path))
        do { try await c.resume(); XCTFail() } catch { XCTAssertEqual(error as? ApproverError, .notEnrolled) }
    }

    func testEnrolmentSignsTheChallengeWithTheNewKeyAndStateTracksIt() async throws {
        let signer = SoftSigner()
        let status: [String: Any] = ["ok": true, "result": ["node_id": "node-1", "pending_approvals": 0, "approver": ["enrolled": false, "required": true],
            "computer": ["installed": true, "permissions": ["accessibility": true, "screen_recording": true], "apps": [], "approval": true, "stopped": false, "ready": true, "session": false, "expires_in": 0]]]
        let h = ScriptedHelper { req in
            switch req["op"] as? String {
            case "status": return status
            case "approver.challenge": return ["ok": true, "result": ["challenge": "ch-1"]]
            default: return ["ok": true, "result": ["enrolled": true]]
            }
        }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), signer: signer)
        let before = try await c.approverState()
        XCTAssertEqual(before, .needsEnrolment)
        try await c.enrollApprover()
        let e = h.sent("approver.enroll")[0]
        let ts = e["ts"] as! Int, pubStr = e["public_key"] as! String
        XCTAssertEqual(pubStr, try signer.publicKeyString())
        XCTAssertTrue(signer.verify(e["sig"] as! String, ApproverMessages.enroll(nodeID: "node-1", challenge: "ch-1", publicKey: pubStr, ts: ts)))
        XCTAssertEqual(Data(base64URL: pubStr)?.count, 65)
    }

    func testStateMismatchAndOlderHelper() async throws {
        let signer = SoftSigner()
        let kid = try signer.keyID()
        let ready = ScriptedHelper { _ in ["ok": true, "result": ["pending_approvals": 0, "computer": comp(), "approver": ["enrolled": true, "required": true, "key_id": kid]]] }
        let r = try await LocalAPIClient(socket: URL(fileURLWithPath: ready.path), signer: signer).approverState()
        XCTAssertEqual(r, .ready)
        let other = ScriptedHelper { _ in ["ok": true, "result": ["pending_approvals": 0, "computer": comp(), "approver": ["enrolled": true, "required": true, "key_id": "deadbeefdeadbeef"]]] }
        let m = try await LocalAPIClient(socket: URL(fileURLWithPath: other.path), signer: signer).approverState()
        XCTAssertEqual(m, .mismatch)
        let old = ScriptedHelper { _ in ["ok": true, "result": ["pending_approvals": 0, "computer": comp()]] }
        let u = try await LocalAPIClient(socket: URL(fileURLWithPath: old.path), signer: signer).approverState()
        XCTAssertEqual(u, .unsupported)
    }

    func testRefusalsCarryTheirCode() async {
        let h = ScriptedHelper { _ in ["ok": false, "error": "nope", "code": "signature_invalid"] }
        do { try await LocalAPIClient(socket: URL(fileURLWithPath: h.path)).emergencyStop(); XCTFail() }
        catch { XCTAssertEqual(error as? LocalAPIError, .refused(code: "signature_invalid", message: "nope")) }
    }

    @MainActor func testApprovalCenterAllowUsesTheSignerAndCancelKeepsTheRequestOpen() async throws {
        let signer = SoftSigner()
        let h = ScriptedHelper { req in
            req["op"] as? String == "approvals.list" ? ["ok": true, "result": [["id": 1, "request_id": "r", "nonce": "n", "summary": "click", "kind": "computer", "ts": 1.0, "timeout_s": 60]]] : ["ok": true, "result": ["resolved": true]]
        }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), signer: signer)
        let center = ApprovalCenter(client: c)
        var asked = 0
        center.authenticate = { _ in asked += 1; return true }
        await center.tick()
        XCTAssertNotNil(center.current)
        signer.declines = true
        await center.decide(allow: true)
        XCTAssertNotNil(center.current, "cancelling Touch ID leaves the request open")
        signer.declines = false
        await center.decide(allow: true)
        XCTAssertNil(center.current)
        XCTAssertEqual(asked, 0, "no second prompt: the signature is the confirmation")
        XCTAssertNotNil(h.sent("approvals.resolve").last?["sig"])
    }

    func testRealSecureEnclaveKeyCanBeCreatedWithoutAPrompt() throws {
        try XCTSkipUnless(SecureEnclaveSigner.isAvailable, "no Secure Enclave on this machine")
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-se-\(getpid())", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let s = SecureEnclaveSigner(blobURL: dir.appendingPathComponent("approver.key"))
        XCTAssertFalse(s.hasKey)
        let pk = try s.publicKeyX963()           // creates a .userPresence key; creating and reading the public key never prompts
        XCTAssertEqual(pk.count, 65); XCTAssertEqual(pk.first, 4)
        XCTAssertTrue(s.hasKey)
        XCTAssertEqual(try s.publicKeyX963(), pk, "the same key is reloaded from the blob")
        let perm = (try FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent("approver.key").path)[.posixPermissions] as? Int) ?? 0
        XCTAssertEqual(perm & 0o077, 0)
    }
}
