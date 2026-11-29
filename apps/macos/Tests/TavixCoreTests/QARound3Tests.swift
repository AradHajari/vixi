import XCTest
@testable import TavixCore

/// QA round 3 (macOS): the app stays alive with no window, the idle poll is cheap, launcher refusals are shown.
final class QARound3Tests: XCTestCase {
    static let appDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    // #58: AppLifetime holds the process activity assertion once per process.
    func testTheAppOptsOutOfAutomaticAndSuddenTermination() throws {
        let first = AppLifetime.stayRunning()
        XCTAssertTrue(AppLifetime.isHeld)
        XCTAssertFalse(AppLifetime.stayRunning() && first, "the hold is taken once per process")
    }

    // #62: every 2 s poll rebuilt the Secure Enclave key (blob read + LAContext) just to compare key ids.
    func testTheSecureEnclavePublicKeyIsLoadedOncePerKeyBlob() throws {
        try XCTSkipUnless(SecureEnclaveSigner.isAvailable, "no Secure Enclave on this machine")
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-se-cache-\(getpid())", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let blob = dir.appendingPathComponent("approver.key")
        let s = SecureEnclaveSigner(blobURL: blob)
        let id = try s.keyID()
        for _ in 0..<20 { XCTAssertEqual(try s.keyID(), id); _ = try s.publicKeyX963() }
        XCTAssertEqual(s.publicKeyLoads, 1)
        // A rewritten blob (key reset, restore) is read again.
        let d = try Data(contentsOf: blob)
        try FileManager.default.removeItem(at: blob); try d.write(to: blob)
        XCTAssertEqual(try s.keyID(), id)
        XCTAssertEqual(s.publicKeyLoads, 2)
        s.forgetCachedKey(); _ = try s.publicKeyX963()
        XCTAssertEqual(s.publicKeyLoads, 3)
    }

    // #62: with no window open the poll slows down and asks the helper not to probe the computer again.
    func testTheBackgroundPollIsSlowAndAsksForACachedStatus() async throws {
        XCTAssertEqual(PollPolicy.interval(helperRunning: true, setUp: true, windowVisible: true), 2)
        XCTAssertGreaterThanOrEqual(PollPolicy.interval(helperRunning: true, setUp: true, windowVisible: false), 10)
        XCTAssertEqual(PollPolicy.interval(helperRunning: false, setUp: true, windowVisible: false), 5)
        let h = ScriptedHelper { _ in ["ok": true, "result": ["computer": comp(), "pending_approvals": 0]] }
        let c = LocalAPIClient(socket: URL(fileURLWithPath: h.path), tokenFile: URL(fileURLWithPath: "/nonexistent"))
        _ = try await c.status(fresh: false)
        _ = try await c.status()
        XCTAssertEqual(h.requests.count, 2)
        XCTAssertEqual(h.requests[0]["fresh"] as? Bool, false)
        XCTAssertNil(h.requests[1]["fresh"])
    }

    // #68: VixiHelper's refusal reason (written into the helper's home) is what the app shows.
    func testALauncherRefusalIsReadForTheApp() throws {
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-refusal-\(getpid())", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let paths = TavixPaths(home: home)
        try paths.ensureDirectories()
        XCTAssertNil(NodeHealth.launcherRefusal(paths: paths))
        XCTAssertEqual(paths.launcherRefusal.lastPathComponent, "launcher-refused.txt")   // VixiLaunchPolicy.LaunchRefusal.fileName
        try Data("refusing to start /tmp/x: it is not Vixi AI's connector\n".utf8).write(to: paths.launcherRefusal)
        let m = try XCTUnwrap(NodeHealth.launcherRefusal(paths: paths))
        XCTAssertTrue(m.contains("refusing to start /tmp/x"), m)
        // An older launcher keeps the refusal; one installed after it (an update, a reinstall) clears it, so the app retries.
        let launcher = home.appendingPathComponent("VixiHelper")
        try Data().write(to: launcher)
        Thread.sleep(forTimeInterval: 0.05)
        try Data("refusing again\n".utf8).write(to: paths.launcherRefusal)
        XCTAssertNotNil(NodeHealth.launcherRefusal(paths: paths, launcher: launcher))
        Thread.sleep(forTimeInterval: 0.05)
        try FileManager.default.removeItem(at: launcher); try Data().write(to: launcher)
        XCTAssertNil(NodeHealth.launcherRefusal(paths: paths, launcher: launcher))
    }
}
