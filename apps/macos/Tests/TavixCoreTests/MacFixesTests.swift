import XCTest
import Carbon.HIToolbox
@testable import TavixCore

/// Regression tests for the macOS audit fixes (hotkeys, downloads, location, emergency stop, approval polling, health polling).
final class MacFixesTests: XCTestCase {
    let env = TavixEnvironment.production
    func u(_ s: String) -> URL { URL(string: s)! }

    // Reopening the main window ran onAppear again and replaced each hotkey, which unregistered the combo.
    func testReopeningKeepsTheHotkeyRegistered() {
        let key = UInt32(kVK_F19), mods = UInt32(controlKey | optionKey | shiftKey | cmdKey)
        var slot: GlobalHotkey?
        do {
        let first = GlobalHotkey.ensure(&slot, id: 901, key: key, modifiers: mods) {}
        XCTAssertTrue(first.isRegistered, "OSStatus \(first.status)")
        let again = GlobalHotkey.ensure(&slot, id: 901, key: key, modifiers: mods) {}   // the window opens again
        XCTAssertTrue(again === first)
        XCTAssertTrue(slot?.isRegistered == true)
        // What the old code did: a second object for the same combo cannot register.
        let dup = GlobalHotkey(id: 902, key: key, modifiers: mods) {}
        XCTAssertFalse(dup.isRegistered)
        XCTAssertEqual(dup.status, OSStatus(eventHotKeyExistsErr))
        }
        // The quick-ask combo changed (QuickAskHotkey): the old combo is released and the new one registered.
        let mods2 = UInt32(controlKey | optionKey | cmdKey)
        let changed = GlobalHotkey.ensure(&slot, id: 901, key: key, modifiers: mods2) {}
        XCTAssertEqual(changed.modifiers, mods2)
        XCTAssertTrue(changed.isRegistered, "OSStatus \(changed.status)")
        let reuse = GlobalHotkey(id: 903, key: key, modifiers: mods) {}           // the old combo is free again
        XCTAssertTrue(reuse.isRegistered, "OSStatus \(reuse.status)")
    }

    func testAppBlobsAndRequestedTrustedDownloadsAreSaved() {
        let page = u("https://app.tavix.dev/app/learn")
        XCTAssertTrue(WebPolicy.isDownload(u("blob:https://app.tavix.dev/5b1c-uuid"), requested: true, pageURL: page, env: env))
        XCTAssertTrue(WebPolicy.isDownload(u("blob:https://app.tavix.dev/5b1c-uuid"), requested: false, pageURL: page, env: env))
        XCTAssertTrue(WebPolicy.isDownload(u("https://api.tavix.dev/v1/files/1?download=1"), requested: true, pageURL: page, env: env))
        XCTAssertFalse(WebPolicy.isDownload(u("https://api.tavix.dev/v1/files/1"), requested: false, pageURL: page, env: env))
        XCTAssertFalse(WebPolicy.isDownload(u("blob:https://evil.example/x"), requested: true, pageURL: page, env: env))
        XCTAssertFalse(WebPolicy.isDownload(u("https://evil.example/x.exe"), requested: true, pageURL: page, env: env))
        XCTAssertFalse(WebPolicy.isDownload(u("blob:https://app.tavix.dev/x"), requested: true, pageURL: u("https://evil.example/"), env: env))
        XCTAssertFalse(WebPolicy.isDownload(u("data:text/plain,hi"), requested: true, pageURL: page, env: env))
        XCTAssertEqual(WebPolicy.decide(u("blob:https://app.tavix.dev/x"), env: env), .cancel)   // never navigated to
        XCTAssertEqual(WebPolicy.downloadName("plan.ics"), "plan.ics")
        XCTAssertEqual(WebPolicy.downloadName("../../.ssh/config"), "config")
        XCTAssertEqual(WebPolicy.downloadName(".."), "download")
        XCTAssertEqual(WebPolicy.downloadName(""), "download")
    }

    // A listening helper that never answers (busy): the polls hold the client's queue for 10 s each.
    func testEmergencyStopDoesNotWaitBehindAStuckPollAndGivesUpQuickly() async throws {
        let p = NSTemporaryDirectory() + "stuck\(getpid())-\(UInt32.random(in: 0..<1_000_000)).sock"
        unlink(p)
        let s = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: Array(p.utf8)) }
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(s, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        listen(s, 16)
        defer { close(s); unlink(p) }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: p), tokenFile: URL(fileURLWithPath: "/nonexistent"))
        let poll = Task { try? await c.status() }                      // occupies the serial queue for 10 s
        try await Task.sleep(nanoseconds: 100_000_000)
        let t0 = Date()
        do { try await c.emergencyStop(timeout: 2); XCTFail("nothing answers") } catch { XCTAssertEqual(error as? LocalAPIError, .noReply) }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 4)              // 2 s timeout on its own queue (was 10 s + 10 s)
        poll.cancel()
    }

    @MainActor func testATransientListErrorKeepsTheOpenApproval() async throws {
        final class Box: @unchecked Sendable { var n = 0; let lock = NSLock() }
        let calls = Box()
        let row: [String: Any] = ["id": 1, "summary": "click Send", "kind": "click", "ts": 100.0, "timeout_s": 60, "nonce": "n"]
        let h = ScriptedHelper { _ in
            calls.lock.lock(); calls.n += 1; let n = calls.n; calls.lock.unlock()
            return n == 2 || n == 3 || n >= 5 ? ["ok": false, "error": "busy"] : ["ok": true, "result": [row]]
        }
        let center = ApprovalCenter(client: LocalAPIClient(socket: URL(fileURLWithPath: h.path), tokenFile: URL(fileURLWithPath: "/nonexistent")))
        var news = 0, cleared = 0
        center.onNew = { _ in news += 1 }
        center.onCleared = { _ in cleared += 1 }
        for _ in 0..<4 { await center.tick() }                          // ok, error, error, ok
        XCTAssertEqual(news, 1, "the same approval must not be raised (and notified) twice")
        XCTAssertEqual(cleared, 0)
        XCTAssertEqual(center.current?.id, 1)
        for _ in 0..<2 { await center.tick() }                          // calls 5, 6 fail
        XCTAssertEqual(cleared, 0, "two failures in a row keep it")
        await center.tick()                                             // call 7: the third failure in a row
        XCTAssertEqual(cleared, 1, "a helper that keeps failing clears it")
        _ = h
    }

    @MainActor func testAHelperThatIsGoneClearsTheApprovalAtOnce() async throws {
        final class Box: @unchecked Sendable { var up = true }
        let state = Box()
        let row: [String: Any] = ["id": 7, "summary": "type hi", "kind": "type", "ts": 5.0, "timeout_s": 60, "nonce": "n"]
        let h = ScriptedHelper { _ in state.up ? ["ok": true, "result": [row]] : ["ok": false, "error": "x"] }
        let path = h.path
        let center = ApprovalCenter(client: LocalAPIClient(socket: URL(fileURLWithPath: path), tokenFile: URL(fileURLWithPath: "/nonexistent")))
        var cleared = 0
        center.onCleared = { _ in cleared += 1 }
        await center.tick()
        XCTAssertEqual(center.current?.id, 7)
        unlink(path)                                                        // nothing listening there any more: notRunning
        await center.tick()
        XCTAssertNil(center.current)
        XCTAssertEqual(cleared, 1)
    }

    func testANeverSetUpMacReadsNoRevocationEvidence() {
        var reads = 0
        let ev: () -> Bool = { reads += 1; return true }
        XCTAssertEqual(NodeHealth.evaluateNotRunning(installed: false, paired: false, wasSetUp: false, revokedEvidence: ev), .ok)
        XCTAssertEqual(NodeHealth.evaluateNotRunning(installed: true, paired: false, wasSetUp: true, revokedEvidence: ev), .revoked)
        XCTAssertEqual(reads, 0)
        XCTAssertEqual(NodeHealth.evaluateNotRunning(installed: true, paired: true, wasSetUp: true, revokedEvidence: ev), .revoked)
        XCTAssertEqual(reads, 1)
    }

    func testApproverStateFromAFetchedStatusSendsNoRequest() throws {
        let h = ScriptedHelper { _ in ["ok": true, "result": [:]] }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), tokenFile: URL(fileURLWithPath: "/nonexistent"))
        let st = try JSONDecoder().decode(NodeStatus.self, from: JSONSerialization.data(withJSONObject: ["computer": comp(), "pending_approvals": 0]))
        XCTAssertEqual(c.approverState(from: st), .unsupported)
        XCTAssertTrue(h.requests.isEmpty)
    }
}
