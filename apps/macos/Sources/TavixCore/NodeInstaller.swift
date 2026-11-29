import Foundation

/// Installs and supervises the computer connection: a private Python environment with hermes-node, the cua-driver
/// copy, and the LaunchAgent. Everything lives under ~/Library/Application Support/Tavix; nothing needs sudo.
public final class NodeInstaller: @unchecked Sendable {
    public let paths: TavixPaths
    public let resources: URL?   // the app's Contents/Resources (wheel); Helpers sits next to it
    public var progress: @Sendable (String) -> Void = { _ in }

    public init(paths: TavixPaths = TavixPaths(), resources: URL? = Bundle.main.resourceURL) {
        self.paths = paths
        self.resources = resources
    }

    // MARK: lookup
    public func bundledWheel() -> URL? {
        guard let r = resources else { return nil }
        let items = (try? FileManager.default.contentsOfDirectory(at: r, includingPropertiesForKeys: nil)) ?? []
        return items.filter { $0.lastPathComponent.hasPrefix("hermes_node-") && $0.pathExtension == "whl" }.sorted { $0.lastPathComponent < $1.lastPathComponent }.last
    }

    public func bundledDriverDir() -> URL? {
        guard let r = resources else { return nil }
        let d = r.deletingLastPathComponent().appendingPathComponent("Helpers/cua-driver", isDirectory: true)
        return FileManager.default.isExecutableFile(atPath: d.appendingPathComponent("cua-driver").path) ? d : nil
    }

    public var nodeInstalled: Bool { FileManager.default.isExecutableFile(atPath: paths.nodeBinary.path) }
    public var driverInstalled: Bool { FileManager.default.isExecutableFile(atPath: paths.driverBinary.path) }

    // MARK: bundled, pinned inputs (nothing is fetched and executed at runtime)
    private var contents: URL? { resources?.deletingLastPathComponent() }
    /// `Contents/Helpers/uv/uv`: the uv release pinned by scripts/build-app.sh (SHA-256 checked at build time).
    public func bundledUV() -> URL? {
        guard let u = contents?.appendingPathComponent("Helpers/uv/uv") else { return nil }
        return FileManager.default.isExecutableFile(atPath: u.path) ? u : nil
    }
    /// `Resources/wheels`: the helper wheel plus every dependency wheel, and requirements.txt listing each with its SHA-256.
    public func bundledWheelhouse() -> URL? {
        guard let w = resources?.appendingPathComponent("wheels", isDirectory: true),
              FileManager.default.fileExists(atPath: w.appendingPathComponent("requirements.txt").path) else { return nil }
        return w
    }
    /// `Contents/Resources/python`: an optional relocatable CPython (python-build-standalone), present when built with BUNDLE_PYTHON=1.
    /// It sits in Resources because Helpers may hold only signed code; `Contents/Helpers/python` is still read for older builds.
    public func bundledPython() -> URL? {
        guard let c = contents else { return nil }
        for rel in ["Resources/python", "Helpers/python"] {
            let p = c.appendingPathComponent(rel, isDirectory: true)
            if FileManager.default.isExecutableFile(atPath: p.appendingPathComponent("bin/python3").path) { return p }
        }
        return nil
    }

    /// The Python minor version the bundled wheelhouse was built for (Resources/wheels/python-version.txt).
    func pinnedPythonMinor() -> String? {
        guard let f = bundledWheelhouse()?.appendingPathComponent("python-version.txt"),
              let t = try? String(contentsOf: f, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              t.range(of: #"^3\.\d{1,2}$"#, options: .regularExpression) != nil else { return nil }
        return t
    }

    /// uv's own state stays under Application Support so uninstall removes all of it.
    var uvEnv: [String: String] {
        ["UV_CACHE_DIR": paths.support.appendingPathComponent("cache").path,
         "UV_PYTHON_INSTALL_DIR": paths.support.appendingPathComponent("python-managed").path,
         "UV_NO_PROGRESS": "1", "UV_NO_CONFIG": "1"]
    }

    // MARK: install
    /// The bundled uv, copied next to the venv. There is no download: an app without uv inside it (a developer build)
    /// may use a uv already on the Mac, otherwise setup stops with a clear message.
    func ensureUV() throws -> URL {
        let fm = FileManager.default
        if let bundled = bundledUV() {
            try fm.createDirectory(at: paths.bin, withIntermediateDirectories: true)
            if fm.fileExists(atPath: paths.uv.path) { try fm.removeItem(at: paths.uv) }
            try fm.copyItem(at: bundled, to: paths.uv)
            return paths.uv
        }
        if fm.isExecutableFile(atPath: paths.uv.path) { return paths.uv }
        for c in ["/opt/homebrew/bin/uv", "/usr/local/bin/uv", NSHomeDirectory() + "/.local/bin/uv"] where fm.isExecutableFile(atPath: c) {
            return URL(fileURLWithPath: c)
        }
        throw NodeInstallError.uvMissing
    }

    public func installNode() async throws {
        try paths.ensureDirectories()
        let wheelhouse = bundledWheelhouse()
        guard wheelhouse != nil || bundledWheel() != nil else { throw NodeInstallError.noWheel }
        let uv = try ensureUV()
        let fm = FileManager.default
        if !fm.fileExists(atPath: paths.venv.appendingPathComponent("bin/python").path) {
            progress("Setting up Python…")
            var args = ["venv"]
            if let py = bundledPython() {
                // Own copy outside the app, so moving or updating Tavix.app never breaks the helper's interpreter.
                if fm.fileExists(atPath: paths.pythonDir.path) { try fm.removeItem(at: paths.pythonDir) }
                try fm.copyItem(at: py, to: paths.pythonDir)
                args += ["--python", paths.pythonDir.appendingPathComponent("bin/python3").path, "--no-managed-python"]
            } else {
                // No Python in the app: use one on the Mac, else uv downloads its pinned build (uv verifies the SHA-256 it ships for it).
                args += ["--python", pinnedPythonMinor() ?? ">=3.11"]
            }
            let r = try await runProcess(uv, args + [paths.venv.path], env: uvEnv)
            guard r.status == 0 else { throw NodeInstallError.uvFailed(String(r.output.suffix(300))) }
        }
        progress("Installing the Vixi AI helper…")
        let py = paths.venv.appendingPathComponent("bin/python").path
        var args = ["pip", "install", "--python", py]
        if let w = wheelhouse {
            // Offline and hash-pinned: only the wheels inside the app are eligible.
            args += ["--offline", "--no-index", "--find-links", w.path, "--require-hashes", "--no-deps", "--reinstall", "-r", w.appendingPathComponent("requirements.txt").path]
        } else if let wheel = bundledWheel() {
            args += ["--reinstall-package", "hermes-node", wheel.path]   // developer build: dependencies come from the index
        }
        let r = try await runProcess(uv, args, env: uvEnv)
        guard r.status == 0, nodeInstalled else { throw NodeInstallError.uvFailed(String(r.output.suffix(300))) }
    }

    /// Copy the pinned cua-driver from the app bundle (MIT licensed; its LICENSE is in the app's Resources/LICENSES/cua-driver).
    public func installDriver() throws {
        guard let src = bundledDriverDir() else { throw NodeInstallError.driverMissing }
        let fm = FileManager.default
        try fm.createDirectory(at: paths.driverDir.deletingLastPathComponent(), withIntermediateDirectories: true)
        if fm.fileExists(atPath: paths.driverDir.path) { try fm.removeItem(at: paths.driverDir) }
        try fm.copyItem(at: src, to: paths.driverDir)
    }

    /// An install made by an earlier build has the driver renamed to the product name: put the vendor name back (nothing else changes),
    /// and report whether the service must restart to pick the path up again. Idempotent.
    @discardableResult
    public func migrateDriverLayout() -> Bool {
        let fm = FileManager.default
        guard fm.fileExists(atPath: paths.legacyDriverBinary.path) else { return false }
        if fm.fileExists(atPath: paths.driverBinary.path) { try? fm.removeItem(at: paths.legacyDriverBinary) }
        else { try? fm.moveItem(at: paths.legacyDriverBinary, to: paths.driverBinary) }
        return true
    }

    public func installAll(startService: Bool = true) async throws {
        try await installNode()
        progress("Installing computer control…")
        try installDriver()
        if startService { try LaunchAgent.install(paths: paths) }
    }

    /// What `uninstall` removed and what it could not.
    public struct UninstallReport: Equatable, Sendable { public var removed: [String] = []; public var failed: [String] = [] }

    /// Stops the helper and the driver, then removes what Vixi AI put on this Mac. `removeData: false` keeps the pairing
    /// and settings (Application Support/Tavix/node) so a reinstall reconnects without signing in again.
    /// `touchSystem: false` (tests) skips launchctl and killing processes.
    @discardableResult
    public func uninstall(removeData: Bool = true, touchSystem: Bool = true) -> UninstallReport {
        var rep = UninstallReport()
        let fm = FileManager.default
        if touchSystem {
            LaunchAgent.uninstall(paths: paths)
            HelperAppInstaller.remove(paths: paths)
            Self.stopDriver(paths: paths)
            for svc in ["Accessibility", "ScreenCapture"] {        // our own identity's rows (never a whole service)
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
                p.arguments = ["reset", svc, "dev.tavix.mac.computeruse"]
                p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
                try? p.run(); p.waitUntilExit()
            }
        }
        func rm(_ u: URL) {
            guard fm.fileExists(atPath: u.path) || (try? fm.destinationOfSymbolicLink(atPath: u.path)) != nil else { return }
            do { try fm.removeItem(at: u); rep.removed.append(u.path) } catch { rep.failed.append(u.path) }
        }
        if touchSystem && removeData { Self.deleteTokensFromKeychain(nodeHome: paths.nodeHome) }
        rm(paths.plist)
        for d in [paths.venv, paths.bin, paths.pythonDir, paths.support.appendingPathComponent("python-managed"), paths.support.appendingPathComponent("cache"), paths.driverDir] { rm(d) }
        if removeData {
            rm(paths.nodeHome)
            rm(paths.logs)
            rm(paths.support)
        }
        return rep
    }

    /// Keychain account the helper stores this home's device tokens under (`secretstore.tokens_account`: sha256 of the real path, 20 hex chars).
    public static func tokensAccount(realPath: String) -> String {
        "tokens-" + String(ApproverMessages.sha256Hex(realPath).prefix(20))
    }

    /// Removing the computer also removes its tokens from the Keychain. Done through `security`, which created the item (no prompt).
    static func deleteTokensFromKeychain(nodeHome: URL) {
        let real = URL(fileURLWithPath: nodeHome.path).resolvingSymlinksInPath().path
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        p.arguments = ["delete-generic-password", "-s", "hermes-node", "-a", tokensAccount(realPath: real)]
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        try? p.run(); p.waitUntilExit()
    }

    /// The driver the helper launched (`<driverDir>/cua-driver serve ...`) is not a LaunchAgent child; end it by path.
    static func stopDriver(paths: TavixPaths) {
        for path in [paths.driverBinary.path, paths.legacyDriverBinary.path] {       // (an earlier build used the product's name)
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
            p.arguments = ["-f", path]
            p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
            try? p.run(); p.waitUntilExit()
        }
    }

    // MARK: pairing
    /// Paired = the helper holds device tokens. On macOS they live in the Keychain and the helper leaves a non-secret `paired.json` marker;
    /// an older helper (or a Keychain fallback) keeps `tokens.json`.
    public var paired: Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: paths.nodeHome.appendingPathComponent("tokens.json").path) || fm.fileExists(atPath: paths.nodeHome.appendingPathComponent("paired.json").path)
    }

    /// Starts `vixi-node login` and hands back its one-time code as soon as it prints it. The returned task finishes
    /// when the code has been approved in the web app; cancelling it ends the helper's login (the Cancel button).
    /// The user never types the code: the app opens the approve page.
    /// A newer helper reports machine-readable steps (`login --json`); the helper installed today does not know the flag and
    /// is run again the old way, reading the code out of its printed sentence.
    public func startPairing(api: URL, edge: URL, name: String, onCode: @escaping @Sendable (String) -> Void) -> Task<Void, Error> {
        let paths = self.paths
        return Task {
            let box = CodeBox()
            let base = ["--home", paths.nodeHome.path, "login", "--api", api.absoluteString, "--edge", edge.absoluteString, "--name", name]
            let handler: @Sendable (String) -> Void = { line in
                switch NodeInstaller.parseLoginEvent(line) {
                case .some(.code(let c)): if box.set(c) { onCode(c) }
                case .some(.error(let code, let message)): box.fail(code: code, message: message)
                case .some(.approved): box.approve()
                case .none: if let c = NodeInstaller.parseCode(line), box.set(c) { onCode(c) }
                }
            }
            var r = try await runProcess(paths.nodeBinary, base + ["--json"], timeout: 660, lineHandler: handler)
            try Task.checkCancellation()
            if NodeInstaller.jsonLoginUnsupported(status: r.status, output: r.output) {
                r = try await runProcess(paths.nodeBinary, base, timeout: 660, lineHandler: handler)
                try Task.checkCancellation()
            }
            if let e = box.error { throw NodeInstallError.pairingRefused(code: e.code, message: e.message) }
            if r.status == 15 { throw NodeInstallError.pairingRefused(code: "expired", message: "") }      // our own 11-minute limit ended it
            if r.status != 0 && !box.approved { throw NodeInstallError.pairing(String(r.output.suffix(200))) }
            NodeHealth.clearRevokedMarker(paths: paths)      // a fresh pairing ends "signed out" (the helper deletes it too)
        }
    }

    /// "Approve in the Vixi AI app: Settings → Add a computer → code ABCD-2345"
    public static func parseCode(_ line: String) -> String? {
        guard let m = line.range(of: #"code ([A-Za-z2-9]{4}-?[A-Za-z2-9]{4})"#, options: .regularExpression) else { return nil }
        return String(line[m]).replacingOccurrences(of: "code ", with: "")
    }

    /// One line of `vixi-node login --json`.
    public enum LoginEvent: Equatable, Sendable { case code(String), approved, error(code: String, message: String) }
    public static func parseLoginEvent(_ line: String) -> LoginEvent? {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.hasPrefix("{"), let obj = try? JSONSerialization.jsonObject(with: Data(t.utf8)) as? [String: Any], let ev = obj["event"] as? String else { return nil }
        switch ev {
        case "code":
            guard let c = obj["code"] as? String, !c.isEmpty else { return nil }
            return .code(c)
        case "approved": return .approved
        case "error": return .error(code: (obj["code"] as? String) ?? "failed", message: (obj["message"] as? String) ?? "")
        default: return nil
        }
    }

    /// The helper installed today has no `--json` on `login`: its argument parser stops with status 2 before doing anything.
    public static func jsonLoginUnsupported(status: Int32, output: String) -> Bool {
        status == 2 && (output.contains("unrecognized arguments") || output.contains("no such option"))
    }

    // MARK: sign out
    public enum LogoutOutcome: Equatable, Sendable {
        case removed          // the account no longer lists this Mac (or it was never paired)
        case offline          // signed out here, but Vixi could not be told: it still shows under Devices until removed there
    }
    /// `vixi-node logout` exits 0 when the server removed this computer and 4 when it could not be reached. Anything else
    /// (the helper is missing or broken) also leaves the account untouched, which only matters when this Mac was paired.
    public static func logoutOutcome(status: Int32?, wasPaired: Bool) -> LogoutOutcome {
        if status == 0 || !wasPaired { return .removed }
        return .offline
    }

    /// Tell the account this Mac is gone, before anything is deleted (the tokens are needed for that). Never throws:
    /// removing from this Mac goes ahead either way.
    public func logout() async -> LogoutOutcome {
        let wasPaired = paired
        guard nodeInstalled else { return Self.logoutOutcome(status: nil, wasPaired: wasPaired) }
        let r = try? await runProcess(paths.nodeBinary, ["--home", paths.nodeHome.path, "logout"], timeout: 30)
        return Self.logoutOutcome(status: r?.status, wasPaired: wasPaired)
    }

    public func restartNode() { LaunchAgent.restart(paths: paths) }
}

private final class CodeBox: @unchecked Sendable {
    private let lock = NSLock()
    private var got = false
    private var failure: (code: String, message: String)?
    private var ok = false
    func set(_ c: String) -> Bool { lock.lock(); defer { lock.unlock() }; if got { return false }; got = true; return true }
    func fail(code: String, message: String) { lock.lock(); failure = (code, message); lock.unlock() }
    func approve() { lock.lock(); ok = true; lock.unlock() }
    var error: (code: String, message: String)? { lock.lock(); defer { lock.unlock() }; return failure }
    var approved: Bool { lock.lock(); defer { lock.unlock() }; return ok }
}
