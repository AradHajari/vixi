import XCTest
@testable import VixiLaunchPolicy

/// QA round 2 (items 32, 78): the launcher lends its permissions to what it starts, so a same-user program must not be able to
/// swap the desktop app's connector or the driver for its own code and keep the path.
final class LaunchPolicyTests: XCTestCase {
    let fm = FileManager.default
    var root: URL!

    override func setUpWithError() throws {
        let tmp = fm.temporaryDirectory.appendingPathComponent("launchpolicy-\(UUID().uuidString)")
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        root = URL(fileURLWithPath: realpath(tmp.path, nil).map { defer { free($0) }; return String(cString: $0) } ?? tmp.path)   // /private/var, as decide() reports
    }
    override func tearDownWithError() throws { try? fm.removeItem(at: root) }

    @discardableResult
    func run(_ tool: String, _ args: [String]) -> Int32 {
        let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = args
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        try? p.run(); p.waitUntilExit(); return p.terminationStatus
    }

    /// <root>/Applications/<name>.app/Contents/MacOS/vixi-node (bundle id dev.tavix.desktop), a copy of /usr/bin/true signed `how`.
    func desktopApp(_ name: String, sign how: String?) throws -> String {
        let app = root.appendingPathComponent("Applications/\(name).app/Contents")
        try fm.createDirectory(at: app.appendingPathComponent("MacOS"), withIntermediateDirectories: true)
        try #"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.tavix.desktop</string><key>CFBundleExecutable</key><string>vixi-node</string></dict></plist>"#
            .write(to: app.appendingPathComponent("Info.plist"), atomically: true, encoding: .utf8)
        let bin = app.appendingPathComponent("MacOS/vixi-node").path
        try fm.copyItem(atPath: "/usr/bin/true", toPath: bin)
        XCTAssertEqual(run("/usr/bin/codesign", ["--remove-signature", bin]), 0)
        if let how { XCTAssertEqual(run("/usr/bin/codesign", ["--force", "--sign", how, bin]), 0, "codesign \(how)") }
        return bin
    }

    func ctx(_ signer: String?) -> LaunchPolicy.Context {
        LaunchPolicy.Context(home: root.appendingPathComponent("home").path, ownBundle: nil,
                             applicationRoots: [root.appendingPathComponent("Applications").path], ownSigner: signer)
    }

    func testDesktopConnectorMustBeSignedByTheLaunchersSigner() throws {
        let id = "Hermes Local Signing"
        let ours = try desktopApp("Vixi AI", sign: id)
        guard let signer = LaunchPolicy.signerRequirement(ofPath: ours) else { throw XCTSkip("no \(id) identity on this Mac") }
        XCTAssertTrue(signer.hasPrefix("certificate leaf = H\""), signer)

        XCTAssertEqual(LaunchPolicy.decide(ours, ctx(signer)), .allowed(ours, .signed(signer)))
        // Same path shape and bundle id, but ad-hoc signed or unsigned: refused (before the fix both started with the grants).
        let adhoc = try desktopApp("Vixi AI Copy", sign: "-")
        XCTAssertEqual(LaunchPolicy.decide(adhoc, ctx(signer)), .badSignature(adhoc))
        let unsigned = try desktopApp("Vixi AI Bare", sign: nil)
        XCTAssertEqual(LaunchPolicy.decide(unsigned, ctx(signer)), .badSignature(unsigned))
        // A developer (ad-hoc) launcher still needs a valid signature.
        XCTAssertEqual(LaunchPolicy.decide(unsigned, ctx(nil)), .badSignature(unsigned))
        XCTAssertEqual(LaunchPolicy.decide(adhoc, ctx(nil)), .allowed(adhoc, .signed(nil)))
        // Not one of the product's paths at all.
        XCTAssertEqual(LaunchPolicy.decide("/usr/bin/true", ctx(signer)), .notAllowed)
    }

    func testDriverAcceptsTheVendorsDeveloperIDButNotAReplacement() throws {
        let installed = NSHomeDirectory() + "/Library/Application Support/Tavix/node/computer/cua-driver/cua-driver"
        guard fm.isExecutableFile(atPath: installed) else { throw XCTSkip("no installed cua-driver") }
        let dir = root.appendingPathComponent("home/Library/Application Support/Tavix/node/computer/cua-driver")
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let drv = dir.appendingPathComponent("cua-driver").path
        try fm.copyItem(atPath: installed, toPath: drv)
        let ours = "certificate leaf = H\"0000000000000000000000000000000000000000\""   // any signer that is not Cua's
        guard case .allowed(drv, .signed(let req?)) = LaunchPolicy.decide(drv, ctx(ours)) else { return XCTFail("vendor driver refused") }
        XCTAssertTrue(req.contains(LaunchPolicy.driverVendorTeam), req)
        try fm.removeItem(atPath: drv)
        try fm.copyItem(atPath: "/usr/bin/true", toPath: drv)
        XCTAssertEqual(run("/usr/bin/codesign", ["--force", "--sign", "-", drv]), 0)
        XCTAssertEqual(LaunchPolicy.decide(drv, ctx(ours)), .badSignature(drv))
    }

    /// Starts `path` suspended (as VixiHelper does), asks `runningSigned`, then kills it.
    func runningSigned(_ path: String, _ requirement: String?) -> Bool {
        var pid: pid_t = 0
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr); defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_START_SUSPENDED))
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup(path), nil]
        guard posix_spawn(&pid, path, nil, &attr, argv, environ) == 0 else { XCTFail("spawn \(path)"); return false }
        defer { kill(pid, SIGKILL); var st: Int32 = 0; waitpid(pid, &st, 0) }
        return LaunchPolicy.runningSigned(pid: pid, requirement: requirement)
    }

    /// The file is read by `decide` and exec'd later: a swap in between must not start other code with the grants.
    func testFileSwappedAfterTheCheckIsRefusedBeforeItRuns() throws {
        let id = "Hermes Local Signing"
        let ours = try desktopApp("Vixi AI", sign: id)
        guard let signer = LaunchPolicy.signerRequirement(ofPath: ours) else { throw XCTSkip("no \(id) identity on this Mac") }
        guard case .allowed(let path, .signed(let req)) = LaunchPolicy.decide(ours, ctx(signer)) else { return XCTFail("refused") }
        XCTAssertTrue(runningSigned(path, req), "the genuine connector must pass the check on the started process")

        let adhoc = try desktopApp("Swap", sign: "-")
        XCTAssertEqual(rename(adhoc, path), 0)                       // swapped after decide(), before the spawn
        XCTAssertFalse(runningSigned(path, req), "a swapped-in ad-hoc binary must be refused before it runs")
        let bare = try desktopApp("Swap2", sign: nil)
        XCTAssertEqual(rename(bare, path), 0)
        XCTAssertFalse(runningSigned(path, req))
        XCTAssertFalse(runningSigned(path, nil), "unsigned is refused even by a developer launcher")
    }

    func testChildEnvironmentDropsCodeLoadingVariables() {
        let env = ["HOME=/Users/x", "DYLD_INSERT_LIBRARIES=/tmp/x.dylib", "DYLD_LIBRARY_PATH=/tmp", "_PYI_APPLICATION_HOME_DIR=/tmp/p",
                   "_PYI_ARCHIVE_FILE=/tmp/a", "_MEIPASS2=/tmp/m", "HERMES_NODE_CUA_DRIVER=/a/cua-driver", "PATH=/usr/bin", "MY_DYLD_=1"]
        XCTAssertEqual(LaunchPolicy.childEnvironment(env), ["HOME=/Users/x", "HERMES_NODE_CUA_DRIVER=/a/cua-driver", "PATH=/usr/bin", "MY_DYLD_=1"])
    }
}

/// QA round 3 #68: a refusal exits 0 (KeepAlive SuccessfulExit=false does not respawn it) and leaves its reason in the helper's home.
final class LaunchRefusalTests: XCTestCase {
    func testARefusalIsRecordedInTheHelpersHomeAndDoesNotAskForARestart() throws {
        XCTAssertEqual(LaunchRefusal.exitCode(recorded: true), 0)
        XCTAssertEqual(LaunchRefusal.exitCode(recorded: false), 77, "a direct caller (no --home) still sees the refusal")
        XCTAssertFalse(LaunchRefusal.record("x", arguments: ["/x/python3", "-c", "1"]))
        XCTAssertFalse(LaunchRefusal.record("x", arguments: ["/x/vixi-node", "--home", "/nonexistent-\(getpid())/h", "run"]))
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("vixi-refuse-\(getpid())", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let args = ["/x/vixi-node", "--home", home.path, "run"]
        XCTAssertEqual(LaunchRefusal.statusFile(arguments: args)?.path, home.appendingPathComponent("launcher-refused.txt").path)
        XCTAssertNil(LaunchRefusal.statusFile(arguments: ["/x/vixi-node", "run"]))
        XCTAssertNil(LaunchRefusal.statusFile(arguments: ["/x/vixi-node", "--home", "relative", "run"]))
        XCTAssertTrue(LaunchRefusal.record("refusing to start /x/vixi-node", arguments: args))
        XCTAssertEqual(try String(contentsOf: home.appendingPathComponent("launcher-refused.txt"), encoding: .utf8), "refusing to start /x/vixi-node\n")
        LaunchRefusal.clear(arguments: args)
        XCTAssertFalse(FileManager.default.fileExists(atPath: home.appendingPathComponent("launcher-refused.txt").path))
    }
}
