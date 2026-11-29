import XCTest
@testable import TavixCore

final class SafetyTests: XCTestCase {
    let env = TavixEnvironment.production
    func u(_ s: String) -> URL { URL(string: s)! }

    func testOnlyWebSchemesLeaveTheWebView() {
        XCTAssertEqual(WebPolicy.decide(u("https://app.tavix.dev/app"), env: env), .allowInApp)
        XCTAssertEqual(WebPolicy.decide(u("https://checkout.stripe.com/x"), env: env), .openExternally)
        XCTAssertEqual(WebPolicy.decide(u("http://example.com"), env: env), .openExternally)
        // S9: the Chrome extension is set up in Chrome, never inside this window
        XCTAssertEqual(WebPolicy.decide(u("https://tavix.dev/downloads#chrome"), env: env), .openInChrome)
        XCTAssertEqual(WebPolicy.decide(u("https://www.tavix.dev/dl/vixi-ai-chrome.zip"), env: env), .openInChrome)
        XCTAssertEqual(WebPolicy.decide(u("https://tavix.dev/downloads#mac"), env: env), .allowInApp)
        XCTAssertEqual(WebPolicy.decide(u("https://evil.example/downloads#chrome"), env: env), .openExternally)
        // the Web Store item opens in Chrome too (Safari cannot add it); any other store page or host stays external
        XCTAssertEqual(WebPolicy.decide(u("https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj"), env: env), .openInChrome)
        XCTAssertEqual(WebPolicy.decide(u("https://chromewebstore.google.com/detail/some-other-extension/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), env: env), .openExternally)
        XCTAssertEqual(WebPolicy.decide(u("https://evil.example/detail/pglmjjagngiikclccijlmpebfnapdblj"), env: env), .openExternally)
        XCTAssertEqual(WebPolicy.decide(u("mailto:a@b.co"), env: env), .openExternally)
        for bad in ["tavix://settings", "file:///etc/passwd", "javascript:alert(1)", "x-apple.systempreferences:com.apple.preference.security", "data:text/html,hi", "blob:https://app.tavix.dev/1", "ssh://h", "vscode://x", "about:srcdoc"] {
            XCTAssertEqual(WebPolicy.decide(u(bad), env: env), .cancel, bad)
        }
        XCTAssertEqual(WebPolicy.decide(u("about:blank"), env: env), .allowInApp)
    }

    func testAutoApproveOnlyForMintedCode() {
        let page = u("https://app.tavix.dev/app/connect/browser?code=ABCD-2345")
        XCTAssertTrue(WebPolicy.shouldAutoApprove(url: page, mintedCode: "ABCD2345"))
        XCTAssertTrue(WebPolicy.shouldAutoApprove(url: page, mintedCode: "abcd-2345"))
        XCTAssertFalse(WebPolicy.shouldAutoApprove(url: page, mintedCode: nil))
        XCTAssertFalse(WebPolicy.shouldAutoApprove(url: page, mintedCode: "ZZZZ-9999"))
        XCTAssertFalse(WebPolicy.shouldAutoApprove(url: u("https://app.tavix.dev/app/connect/browser"), mintedCode: "ABCD-2345"))
        XCTAssertFalse(WebPolicy.shouldAutoApprove(url: u("https://app.tavix.dev/app?code=ABCD-2345"), mintedCode: "ABCD-2345"))
        XCTAssertFalse(WebPolicy.shouldAutoApprove(url: u("https://app.tavix.dev/app/connect/browser?code=!!"), mintedCode: "!!"))   // unparseable on both sides
    }

    func testDeepLinks() {
        XCTAssertEqual(DeepLink.parse(u("tavix://settings")), .computer)
        XCTAssertEqual(DeepLink.parse(u("tavix://chat?s=api_1_ab")), .chat("api_1_ab"))
        XCTAssertEqual(DeepLink.parse(u("tavix://chat?s=../x%20y")), .main)
        XCTAssertEqual(DeepLink.parse(u("tavix://computer")), .computer)
        XCTAssertEqual(DeepLink.parse(u("tavix:///settings")), .computer)
        XCTAssertEqual(DeepLink.parse(u("tavix://setup")), .setup)
        XCTAssertEqual(DeepLink.parse(u("tavix://connect-computer")), .connectComputer)
        XCTAssertEqual(DeepLink.parse(u("TAVIX://Settings")), .computer)
        XCTAssertEqual(DeepLink.parse(u("tavix://open")), .main)
        XCTAssertEqual(DeepLink.parse(u("tavix://")), .main)
        XCTAssertNil(DeepLink.parse(u("tavix://rm-rf")))
        XCTAssertNil(DeepLink.parse(u("https://app.tavix.dev/settings")))
    }

    func testMenuBarStates() {
        func cs(_ a: Bool, _ s: Bool, stopped: Bool = false) -> ComputerStatus {
            ComputerStatus(installed: true, permissions: .init(accessibility: a, screen_recording: s), apps: [], approval: true, stopped: stopped, ready: a && s, session: false, expires_in: 0)
        }
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: cs(true, true), approvalWaiting: false), .connected)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: cs(true, false), approvalWaiting: false), .needsPermission)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: cs(true, true, stopped: true), approvalWaiting: false), .stopped)
        XCTAssertEqual(MenuBarState.from(helperRunning: false, paired: true, status: nil, approvalWaiting: false), .disconnected)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: false, status: cs(true, true), approvalWaiting: false), .disconnected)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: cs(true, true, stopped: true), approvalWaiting: true), .approval)
        XCTAssertEqual(Set([MenuBarState.approval, .stopped, .needsPermission, .connected, .disconnected].map { $0.symbol }).count, 5)
    }

    func testApprovalDetailLines() {
        var a = PendingApproval(id: 1, summary: "type", kind: "computer", ts: 1, timeout_s: 60)
        XCTAssertTrue(a.detailLines.isEmpty)   // older helper: only the summary
        a.app = "Safari"; a.bundle_id = "com.apple.Safari"; a.role = "AXTextField"; a.label = "Password hint"
        a.text_length = 2500; a.text_preview = String(repeating: "x", count: 500)
        let d = a.detailLines
        XCTAssertEqual(d[0].value, "Safari (com.apple.Safari)")
        XCTAssertEqual(d[1].value, "AXTextField: Password hint")
        XCTAssertTrue(d[2].value.hasPrefix("2500 characters"))
        XCTAssertLessThan(d[2].value.count, 260)   // preview is clipped for display, the true length is stated
        a.text_length = 1; a.text_preview = nil
        XCTAssertEqual(a.detailLines.last?.value, "1 character")
    }

    func testPreviewMustBePartOfTheRealRequestText() {
        let typed = "Hello world, this is exactly what will be typed"
        var a = PendingApproval(id: 1, summary: "type_text into Notes: \(typed)", kind: "computer", ts: 1, timeout_s: 60)
        a.text_length = typed.count; a.text_preview = String(typed.prefix(20))
        XCTAssertTrue(a.detailsConsistent)
        a.text_preview = "Different text the page controls"      // preview that is not in the request
        XCTAssertFalse(a.detailsConsistent)
        a.text_preview = typed; a.text_length = 5                 // claimed length shorter than the preview
        XCTAssertFalse(a.detailsConsistent)
        let plain = PendingApproval(id: 2, summary: "click", kind: "computer", ts: 1, timeout_s: 60)
        XCTAssertTrue(plain.detailsConsistent)
    }

    func testApprovalJSONDecodesRichAndPlain() throws {
        let rich = #"{"id":3,"summary":"s","kind":"computer","ts":1.5,"timeout_s":60,"app":"Notes","role":"AXTextArea","text_length":12,"text_preview":"hello"}"#
        let a = try JSONDecoder().decode(PendingApproval.self, from: Data(rich.utf8))
        XCTAssertEqual(a.app, "Notes"); XCTAssertEqual(a.text_length, 12)
        let plain = #"{"id":3,"summary":"s","kind":"computer","ts":1.5,"timeout_s":60}"#
        XCTAssertNil(try JSONDecoder().decode(PendingApproval.self, from: Data(plain.utf8)).app)
    }

    func testControlTokenIsSentAndLooseFilePermissionsRefused() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-tok-\(getpid())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let f = dir.appendingPathComponent("control.token")
        try "s3cret\n".write(to: f, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: f.path)
        let c = LocalAPIClient(socket: dir.appendingPathComponent("s"), tokenFile: f)
        XCTAssertEqual(try c.readToken(), "s3cret")
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: f.path)
        XCTAssertThrowsError(try c.readToken())
        XCTAssertNil(try LocalAPIClient(socket: dir.appendingPathComponent("s"), tokenFile: dir.appendingPathComponent("none")).readToken())
    }

    func testUninstallRemovesEverything() throws {
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-un-\(getpid())", isDirectory: true)
        let p = TavixPaths(home: home)
        try p.ensureDirectories()
        let fm = FileManager.default
        for d in [p.venv, p.driverDir, p.pythonDir, p.support.appendingPathComponent("cache"), p.support.appendingPathComponent("python-managed")] { try fm.createDirectory(at: d, withIntermediateDirectories: true) }
        try "x".write(to: p.plist, atomically: true, encoding: .utf8)
        try "x".write(to: p.nodeLog, atomically: true, encoding: .utf8)
        try "{}".write(to: p.nodeHome.appendingPathComponent("tokens.json"), atomically: true, encoding: .utf8)
        defer { try? fm.removeItem(at: home) }
        let inst = NodeInstaller(paths: p, resources: nil)
        // keep data: pairing survives, everything installed is gone
        let r1 = inst.uninstall(removeData: false, touchSystem: false)
        XCTAssertTrue(r1.failed.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: p.venv.path)); XCTAssertFalse(fm.fileExists(atPath: p.plist.path)); XCTAssertFalse(fm.fileExists(atPath: p.driverDir.path))
        XCTAssertTrue(inst.paired)
        let r2 = inst.uninstall(removeData: true, touchSystem: false)
        XCTAssertTrue(r2.failed.isEmpty)
        for u in [p.support, p.logs, p.plist] { XCTAssertFalse(fm.fileExists(atPath: u.path), u.path) }
    }
}

final class NodeHealthTests: XCTestCase {
    func testStates() {
        typealias H = NodeHealth
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false), .ok)
        // revoked.json counts even while the helper still answers (it stops by itself a moment later); so does link.json saying so.
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: true), .revoked)
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false, link: NodeLink(state: "revoked")), .revoked)
        // Transient link states are not a signed-out Mac and need no button.
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false, link: NodeLink(state: "backoff", next_retry_s: 8)), .reconnecting)
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false, link: NodeLink(state: "connecting", since: 100), now: 103), .ok)
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false, link: NodeLink(state: "connecting", since: 100), now: 130), .reconnecting)
        XCTAssertEqual(H.evaluate(helperRunning: true, installed: true, paired: true, wasSetUp: true, revokedEvidence: false, link: NodeLink(state: "connected", registered: true)), .ok)
        XCTAssertFalse(H.reconnecting.needsAction)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: nil, approvalWaiting: false, health: .revoked), .needsReconnect)
        XCTAssertEqual(MenuBarState.from(helperRunning: true, paired: true, status: nil, approvalWaiting: false, health: .reconnecting), .reconnecting)
        XCTAssertEqual(H.evaluate(helperRunning: false, installed: true, paired: true, wasSetUp: true, revokedEvidence: true), .revoked)
        XCTAssertEqual(H.evaluate(helperRunning: false, installed: true, paired: true, wasSetUp: true, revokedEvidence: false), .notRunning)
        XCTAssertEqual(H.evaluate(helperRunning: false, installed: false, paired: false, wasSetUp: true, revokedEvidence: false), .notInstalled)
        XCTAssertEqual(H.evaluate(helperRunning: false, installed: false, paired: false, wasSetUp: false, revokedEvidence: false), .ok)
        XCTAssertEqual(H.evaluate(helperRunning: false, installed: true, paired: false, wasSetUp: true, revokedEvidence: false), .revoked)
    }

    func testTransientMarkersAreNotRevocations() {
        XCTAssertTrue(NodeHealth.transientRevocation(Data(#"{"at": 1793175249.8, "reason": "Clock skew too large"}"#.utf8)))
        XCTAssertTrue(NodeHealth.transientRevocation(Data(#"{"reason": "Refresh token already rotated"}"#.utf8)))
        XCTAssertFalse(NodeHealth.transientRevocation(Data(#"{"reason": "Device revoked"}"#.utf8)))
        XCTAssertFalse(NodeHealth.transientRevocation(Data(#"{"reason": "4003"}"#.utf8)))
        XCTAssertFalse(NodeHealth.transientRevocation(Data("not json".utf8)))
    }

    func testLinkFileIsReadLooselyAndSaidPlainly() {
        let l = NodeLink.decode(Data(#"{"state":"backoff","since":1,"registered":false,"instance_status":null,"last_close_code":1006,"last_error":"ConnectError: timed out","next_retry_s":7.6,"token_seconds_left":300,"future":1}"#.utf8))
        XCTAssertEqual(l?.plain, "Cannot reach Vixi AI. Trying again in 8 s")
        XCTAssertEqual(NodeLink.decode(Data(#"{"state":"connected"}"#.utf8))?.plain, "Connected to Vixi AI")
        XCTAssertEqual(NodeLink(state: "revoked").plain, "This Mac was signed out")
        XCTAssertNil(NodeLink.decode(Data("nope".utf8)))
    }
}
