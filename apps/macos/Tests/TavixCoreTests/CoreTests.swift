import XCTest
import Darwin
@testable import TavixCore

final class CoreTests: XCTestCase {
    func testEnvironmentTrustAndConnectURL() {
        let e = TavixEnvironment.production
        XCTAssertTrue(e.isTrusted(URL(string: "https://app.tavix.dev/app")!))
        XCTAssertTrue(e.isTrusted(URL(string: "https://api.tavix.dev/x")!))
        XCTAssertFalse(e.isTrusted(URL(string: "http://app.tavix.dev/app")!))
        XCTAssertFalse(e.isTrusted(URL(string: "https://evil.example/app.tavix.dev")!))
        XCTAssertFalse(e.isTrusted(URL(string: "https://app-staging.vixi.example")!))
        XCTAssertEqual(e.connectURL(code: "ABCD-2345").absoluteString, "https://app.tavix.dev/app/connect/browser?code=ABCD-2345")
        XCTAssertEqual(TavixEnvironment.current(env: ["TAVIX_ENV": "staging"], defaults: UserDefaults(suiteName: "t")!), .staging)
        XCTAssertEqual(TavixEnvironment.current(env: [:], defaults: UserDefaults(suiteName: "t2")!), .production)
        let l = TavixEnvironment.current(env: ["TAVIX_ENV": "local"], defaults: UserDefaults(suiteName: "t3")!)
        XCTAssertEqual(l.apiURL.absoluteString, "http://localhost:18080")
        XCTAssertEqual(l.appURL.absoluteString, "http://localhost:18300/app")
        XCTAssertTrue(l.isTrusted(URL(string: "http://localhost:18300/app")!))
        XCTAssertFalse(l.isTrusted(URL(string: "https://app.tavix.dev/app")!))
        XCTAssertEqual(TavixEnvironment.local(host: "evil.example").apiURL.host, "localhost")
    }

    func testNodeBinaryPrefersVixiNodeAndFallsBackToLegacyName() throws {
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-nb-\(getpid())", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let p = TavixPaths(home: home)
        XCTAssertTrue(p.nodeBinary.path.hasSuffix("venv/bin/hermes-node"))   // nothing installed yet: legacy name
        try FileManager.default.createDirectory(at: p.venv.appendingPathComponent("bin"), withIntermediateDirectories: true)
        for n in ["hermes-node", "vixi-node"] {
            let f = p.venv.appendingPathComponent("bin/\(n)")
            try Data("#!/bin/sh\n".utf8).write(to: f)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: f.path)
        }
        XCTAssertTrue(p.nodeBinary.path.hasSuffix("venv/bin/vixi-node"))
        XCTAssertTrue(LaunchAgent.plist(paths: p).contains("venv/bin/vixi-node"))
    }

    func testPlistRunsHelperDirectlyWithKeepAlive() {
        let p = TavixPaths(home: URL(fileURLWithPath: "/Users/a&b"))
        let s = LaunchAgent.plist(paths: p)
        XCTAssertTrue(s.contains("<string>dev.tavix.node</string>"))
        XCTAssertTrue(s.contains("/Users/a&amp;b/Library/Application Support/Tavix/venv/bin/hermes-node"))
        XCTAssertTrue(s.contains("<key>RunAtLoad</key><true/>"))
        XCTAssertTrue(s.contains("<key>ExitTimeOut</key><integer>20</integer>"))   // above the node's 14 s stop budget
        XCTAssertTrue(s.contains("HERMES_NODE_CUA_DRIVER"))
        XCTAssertFalse(s.contains("uv"))
        XCTAssertNotNil(try? PropertyListSerialization.propertyList(from: Data(s.utf8), format: nil))
    }

    func testParsePairingCode() {
        XCTAssertEqual(NodeInstaller.parseCode("Approve in the Hermes app: Settings → Add a computer → code ABCD-2345"), "ABCD-2345")
        XCTAssertEqual(NodeInstaller.parseCode("  [ hermes://pair?code=ABCD-2345 ]"), nil)
        XCTAssertNil(NodeInstaller.parseCode("Paired as 'x'"))
        XCTAssertEqual(NodeInstaller.parseCode("Approve in the Vixi app: Settings → Add a computer → code ABCD-2345"), "ABCD-2345")   // what the helper prints today
        // `login --json` (newer helpers), with the old helper's refusal of the flag recognised so the scrape runs instead.
        XCTAssertEqual(NodeInstaller.parseLoginEvent(#"{"event":"code","code":"ABCD-2345","url":"https://x"}"#), .code("ABCD-2345"))
        XCTAssertEqual(NodeInstaller.parseLoginEvent(#"{"event":"approved","deviceId":"d"}"#), .approved)
        XCTAssertEqual(NodeInstaller.parseLoginEvent(#"{"event":"error","code":"upgrade_required","message":"Update Vixi AI."}"#), .error(code: "upgrade_required", message: "Update Vixi AI."))
        XCTAssertNil(NodeInstaller.parseLoginEvent("Approve in the Vixi app: code ABCD-2345"))
        XCTAssertTrue(NodeInstaller.jsonLoginUnsupported(status: 2, output: "usage: vixi-node [-h]\nvixi-node: error: unrecognized arguments: --json"))
        XCTAssertFalse(NodeInstaller.jsonLoginUnsupported(status: 2, output: "The pairing code expired."))
        XCTAssertEqual(NodeInstallError.pairingRefused(code: "upgrade_required", message: "Update Vixi AI.").errorDescription, "This Mac cannot be connected yet: Update Vixi AI.")
        // Removing this Mac: only a clean `logout` (0) means the account no longer lists it; offline (4) or a broken helper does not.
        XCTAssertEqual(NodeInstaller.logoutOutcome(status: 0, wasPaired: true), .removed)
        XCTAssertEqual(NodeInstaller.logoutOutcome(status: 4, wasPaired: true), .offline)
        XCTAssertEqual(NodeInstaller.logoutOutcome(status: nil, wasPaired: true), .offline)
        XCTAssertEqual(NodeInstaller.logoutOutcome(status: nil, wasPaired: false), .removed)
    }

    func testSocketPathFitsSockaddrUn() {
        let p = TavixPaths(home: URL(fileURLWithPath: "/Users/someone-with-a-long-name"))
        XCTAssertLessThan(p.nodeSocket.path.utf8.count, 100)
        XCTAssertLessThan(p.nodeHome.appendingPathComponent("computer/cua.sock").path.utf8.count, 100)
    }

    func testPrivacyPaneURLs() {
        XCTAssertEqual(PrivacyPane.accessibility.url.absoluteString, "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        XCTAssertEqual(PrivacyPane.screenRecording.url.absoluteString, "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }

    /// A one-shot fake helper on a unix socket: the client sends a JSON line, gets the canned reply.
    func serve(reply: String, at path: String) -> Thread {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
        unlink(path)
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        listen(fd, 1)
        let t = Thread {
            let c = accept(fd, nil, nil)
            var buf = [UInt8](repeating: 0, count: 4096); _ = read(c, &buf, buf.count)
            let out = Array((reply + "\n").utf8); _ = write(c, out, out.count)
            close(c); close(fd)
        }
        t.start()
        return t
    }

    func testLocalAPIClientDecodesStatus() async throws {
        let path = NSTemporaryDirectory() + "t\(getpid()).sock"
        let status = #"{"id":1,"ok":true,"result":{"version":"0.1","node_id":"n","name":"Mac","pending_approvals":0,"computer":{"installed":true,"permissions":{"accessibility":true,"screen_recording":false},"apps":["com.apple.calculator"],"approval":true,"stopped":false,"ready":false,"session":false,"expires_in":0}}}"#
        _ = serve(reply: status, at: path)
        let s = try await LocalAPIClient(socket: URL(fileURLWithPath: path)).status()
        XCTAssertEqual(s.computer.apps, ["com.apple.calculator"])
        XCTAssertTrue(s.computer.permissions.accessibility)
        XCTAssertFalse(s.computer.permissions.screen_recording)
    }


    func testLocalAPIClientRejectsOversizedReply() async {
        let path = NSTemporaryDirectory() + "big\(getpid()).sock"
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
        unlink(path)
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        listen(fd, 1)
        let t = Thread {
            signal(SIGPIPE, SIG_IGN)
            let c = accept(fd, nil, nil)
            var nosig: Int32 = 1
            setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &nosig, socklen_t(MemoryLayout<Int32>.size))
            var buf = [UInt8](repeating: 0, count: 4096); _ = read(c, &buf, buf.count)
            let chunk = [UInt8](repeating: UInt8(ascii: "a"), count: 65536)
            for _ in 0..<70 { if write(c, chunk, chunk.count) <= 0 { break } }
            close(c); close(fd)
        }
        t.start()
        do { _ = try await LocalAPIClient(socket: URL(fileURLWithPath: path)).status(); XCTFail("expected badReply") }
        catch { XCTAssertEqual(error as? LocalAPIError, .badReply) }
        unlink(path)
    }

    func testLocalAPIClientSurfacesErrorsAndMissingSocket() async {
        let path = NSTemporaryDirectory() + "e\(getpid()).sock"
        _ = serve(reply: #"{"id":1,"ok":false,"error":"nope"}"#, at: path)
        do { try await LocalAPIClient(socket: URL(fileURLWithPath: path)).emergencyStop(); XCTFail() }
        catch { XCTAssertEqual(error as? LocalAPIError, .failed("nope")) }
        do { _ = try await LocalAPIClient(socket: URL(fileURLWithPath: "/tmp/definitely-missing.sock")).status(); XCTFail() }
        catch { XCTAssertEqual(error as? LocalAPIError, .notRunning) }
    }

    /// The helper numbers approvals from 1 again after a restart; the sheet must not treat the new #1 as already answered.
    @MainActor func testApprovalKeySurvivesHelperRestart() {
        let a = PendingApproval(id: 1, summary: "click", kind: "computer", ts: 100, timeout_s: 60)
        let b = PendingApproval(id: 1, summary: "click", kind: "computer", ts: 200, timeout_s: 60)
        XCTAssertNotEqual(ApprovalCenter.key(a), ApprovalCenter.key(b))
    }

    func testInstallErrorsAreOneReadableLine() {
        let tb = "Traceback (most recent call last):\n  File \"x.py\", line 1\nhttpx.ConnectError: [Errno 61] Connection refused"
        XCTAssertEqual(NodeInstallError.pairing(tb).errorDescription, "Could not connect this Mac: Vixi AI could not be reached. Check your internet connection and try again.")
        XCTAssertEqual(NodeInstallError.uvFailed("a\nno such file\n").errorDescription, "Could not set up the helper: no such file")
    }

    func testPairingFailuresNeverShowTheHelperCommand() {
        let expired = NodeInstallError.friendly("Traceback...\nthe pairing code expired; run `hermes-node login` again")
        XCTAssertEqual(expired, "The pairing code expired. Press Try again for a new one.")
        XCTAssertFalse(NodeInstallError.friendly("this computer was revoked").contains("hermes-node"))
        XCTAssertEqual(NodeInstallError.friendly("x\nError: run hermes-node doctor"), "Could not finish connecting. Press Try again.")
        XCTAssertEqual(NodeInstallError.friendly("x\nError: run vixi-node doctor"), "Could not finish connecting. Press Try again.")
    }
}

final class ContinuityTests: XCTestCase {
    let env = TavixEnvironment.production
    func u(_ s: String) -> URL { URL(string: s)! }

    func testHandoffAcceptsOnlyTavixAppPages() {
        let t = Continuity.chatActivityType
        XCTAssertEqual(Continuity.handoffTarget(env: env, activityType: t, webpageURL: u("https://app.tavix.dev/app?s=abc"))?.absoluteString, "https://app.tavix.dev/app?s=abc")
        XCTAssertEqual(Continuity.handoffTarget(env: env, activityType: Continuity.browsingWeb, webpageURL: u("https://app.tavix.dev/app/settings"))?.path, "/app/settings")
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: t, webpageURL: u("https://evil.example/app?s=1")))
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: t, webpageURL: u("http://app.tavix.dev/app")))
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: t, webpageURL: u("https://tavix.dev/pricing")))   // marketing site is not the app
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: "com.other", webpageURL: u("https://app.tavix.dev/app")))
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: t, webpageURL: u("https://app.tavix.dev/application")))
        XCTAssertNil(Continuity.handoffTarget(env: .staging, activityType: t, webpageURL: u("https://app.tavix.dev/app")))
    }

    func testHandoffNeverAutoSends() {
        let r = Continuity.handoffTarget(env: env, activityType: Continuity.chatActivityType, webpageURL: u("https://app.tavix.dev/app?q=hello&send=1&s=abc#x"))
        XCTAssertEqual(r?.absoluteString, "https://app.tavix.dev/app?s=abc")
        XCTAssertEqual(Continuity.handoffTarget(env: env, activityType: Continuity.chatActivityType, webpageURL: u("https://app.tavix.dev/app?q=a&send=1"))?.absoluteString, "https://app.tavix.dev/app")
        XCTAssertEqual(Continuity.handoffTarget(env: env, activityType: Continuity.chatActivityType, webpageURL: u("https://app.tavix.dev/app/connect/browser?code=ABCD-2345&s=1"))?.absoluteString, "https://app.tavix.dev/app/connect/browser?s=1")
    }

    func testHandoffFromUserInfoSessionId() {
        let r = Continuity.handoffTarget(env: env, activityType: Continuity.chatActivityType, webpageURL: nil, userInfo: ["sessionId": "s_1"])
        XCTAssertEqual(r?.absoluteString, "https://app.tavix.dev/app?s=s_1")
        XCTAssertNil(Continuity.handoffTarget(env: env, activityType: Continuity.chatActivityType, webpageURL: nil, userInfo: ["sessionId": ""]))
    }

    func testSniffAndFileName() {
        XCTAssertEqual(Continuity.sniff(Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])), .png)
        XCTAssertEqual(Continuity.sniff(Data([0xFF, 0xD8, 0xFF, 0xE0])), .jpeg)
        XCTAssertEqual(Continuity.sniff(Data("%PDF-1.7".utf8)), .pdf)
        XCTAssertNil(Continuity.sniff(Data("hello world".utf8)))
        XCTAssertNil(Continuity.sniff(Data()))
        XCTAssertTrue(Continuity.isTIFF(Data([0x49, 0x49, 0x2A, 0x00, 1])))
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let d = Date(timeIntervalSince1970: 1_792_418_587)
        let n = Continuity.fileName(kind: .jpeg, at: d, calendar: cal)
        XCTAssertTrue(n.hasPrefix("iPhone photo 2026-10-") && n.hasSuffix(".jpg") && !n.contains(":") && !n.contains("/"), n)
        XCTAssertTrue(Continuity.fileName(kind: .pdf, at: d, calendar: cal).hasPrefix("iPhone scan "))
    }

    func testInjectionScriptIsEscaped() {
        let js = Continuity.injectionScript(base64: "QUJD'); alert(1);//", fileName: "a\"b'\\.png", mime: "image/png'x")
        XCTAssertFalse(js.contains("alert(1)"))
        XCTAssertTrue(js.contains("atob('QUJDalert1//')") || js.contains("atob('QUJDalert1//"))
        XCTAssertTrue(js.contains("\"a\\\"b'\\\\.png\""), js)
        XCTAssertTrue(js.contains("type: 'image/pngx'"))
        XCTAssertTrue(js.contains("data-testid=\"composer-file-input\""))
    }
}

final class ComputerAttentionTests: XCTestCase {
    func testStatusDecodesTheAttentionTheHelperReports() throws {
        let json = #"{"installed":true,"permissions":{"accessibility":true,"screen_recording":false},"apps":["com.apple.calculator"],"approval":true,"stopped":false,"ready":false,"session":false,"expires_in":0,"attention":{"at":1792600000.5,"missing":["screen_recording"],"no_apps":false}}"#
        let s = try JSONDecoder().decode(ComputerStatus.self, from: Data(json.utf8))
        XCTAssertEqual(s.attention?.missing, ["screen_recording"])
        XCTAssertNil(try JSONDecoder().decode(ComputerStatus.self, from: Data(json.replacingOccurrences(of: #","attention":{"at":1792600000.5,"missing":["screen_recording"],"no_apps":false}"#, with: "").utf8)).attention)
    }
}

final class HelperAppInstallerTests: XCTestCase {
    func testPathsPutTheHelperInApplicationsNextToTheApp() {
        let p = TavixPaths(home: URL(fileURLWithPath: "/Users/someone"))
        XCTAssertEqual(p.helperApp.path, "/Users/someone/Applications/Vixi AI Computer Use.app")
        XCTAssertEqual(p.helperStamp.lastPathComponent, "helper-app.sha256")
    }

    func testWithoutABundledHelperThereIsNothingToInstall() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("vixi-helper-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: home) }
        XCTAssertEqual(try HelperAppInstaller.sync(paths: TavixPaths(home: home)), .unavailable)   // `swift test` is not a .app
        HelperAppInstaller.remove(paths: TavixPaths(home: home))                                    // and removing is harmless
    }

    func testTheLaunchAgentRunsTheInstalledHelperWhenItExists() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("vixi-agent-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: home) }
        let p = TavixPaths(home: home)
        XCTAssertNil(p.launcher)                                                                    // not installed yet: node runs directly
        try FileManager.default.createDirectory(at: p.helperApp.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
        let exe = p.helperApp.appendingPathComponent("Contents/MacOS/VixiHelper")
        try Data("#!/bin/sh\n".utf8).write(to: exe)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: exe.path)
        XCTAssertEqual(p.launcher?.path, exe.path)
        XCTAssertTrue(LaunchAgent.plist(paths: p).contains("Vixi AI Computer Use.app/Contents/MacOS/VixiHelper"))
    }
}

final class SessionGrantTests: XCTestCase {
    func testAnApprovalSaysWhenAllowCoversTheAppForTheSession() throws {
        let json = #"{"id":3,"summary":"launch app bundle_id=com.apple.calculator (then Vixi keeps going in this app until you stop it)","kind":"computer","ts":1.0,"timeout_s":60,"app":"Calculator","bundle_id":"com.apple.calculator","grant":"session"}"#
        let a = try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
        XCTAssertEqual(a.grant, "session")
        let older = try JSONDecoder().decode(PendingApproval.self, from: Data(#"{"id":4,"summary":"x","kind":"computer","ts":1.0,"timeout_s":60}"#.utf8))
        XCTAssertNil(older.grant)           // a helper without the field: no Always allow button
    }

    func testStatusCarriesTheAlwaysAllowedApps() throws {
        let base = #"{"installed":true,"permissions":{"accessibility":true,"screen_recording":true},"apps":["com.apple.calculator"],"approval":true,"stopped":false,"ready":true,"session":false,"expires_in":0"#
        let s = try JSONDecoder().decode(ComputerStatus.self, from: Data((base + #","trusted_apps":["com.apple.calculator"]}"#).utf8))
        XCTAssertEqual(s.trusted_apps, ["com.apple.calculator"])
        XCTAssertNil(try JSONDecoder().decode(ComputerStatus.self, from: Data((base + "}").utf8)).trusted_apps)
    }
}

final class PaneSequencerTests: XCTestCase {
    func testOpensTheFirstMissingPageAtOnceAndTheNextOnlyAfterItIsOn() {
        var s = PaneSequencer()
        var have = Set<PrivacyPane>()
        s.start(missing: ["accessibility", "screen_recording"])
        XCTAssertEqual(s.advance { have.contains($0) }, .accessibility)
        XCTAssertNil(s.advance { have.contains($0) })                       // waiting: the page is open, nothing is repeated
        XCTAssertNil(s.advance { have.contains($0) })
        have.insert(.accessibility)
        XCTAssertEqual(s.advance { have.contains($0) }, .screenRecording)    // the next one appears once the first is switched on
        XCTAssertNil(s.advance { have.contains($0) })
        have.insert(.screenRecording)
        XCTAssertNil(s.advance { have.contains($0) })                       // everything on: nothing more to open
        XCTAssertTrue(s.pending.isEmpty)
    }

    func testOnlyTheMissingOneOpensAndAGrantedOneIsSkipped() {
        var s = PaneSequencer()
        s.start(missing: ["screen_recording"])
        XCTAssertEqual(s.advance { _ in false }, .screenRecording)
        var t = PaneSequencer()
        t.start(missing: ["accessibility", "screen_recording"])
        XCTAssertEqual(t.advance { $0 == .accessibility }, .screenRecording)   // accessibility was already on by the time we looked
    }

    func testBothSwitchedOnTogetherNeedsNoSecondPageAndUnknownNamesAreIgnored() {
        var s = PaneSequencer()
        s.start(missing: ["accessibility", "screen_recording", "microphone"])
        XCTAssertEqual(s.advance { _ in false }, .accessibility)
        XCTAssertNil(s.advance { _ in true })
        XCTAssertTrue(s.pending.isEmpty)
    }
}

final class DriverLayoutTests: XCTestCase {
    func testAnEarlierRenamedDriverIsPutBackAndNothingIsRenamedByTheInstall() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("vixi-layout-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let paths = TavixPaths(home: dir)
        try FileManager.default.createDirectory(at: paths.driverDir, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: paths.legacyDriverBinary.path, contents: Data("x".utf8), attributes: [.posixPermissions: 0o755])
        let inst = NodeInstaller(paths: paths, resources: nil)
        XCTAssertTrue(inst.migrateDriverLayout())
        XCTAssertTrue(FileManager.default.isExecutableFile(atPath: paths.driverBinary.path))      // vendor name again
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.legacyDriverBinary.path))
        XCTAssertFalse(inst.migrateDriverLayout())                                                  // idempotent
        XCTAssertEqual(paths.driverBinary.lastPathComponent, "cua-driver")                        // never a lookalike of the product's own row
    }
}
