import Foundation

/// Where Vixi AI keeps its files. All under the user's own Library; nothing needs sudo.
public struct TavixPaths: Sendable {
    public let support: URL      // ~/Library/Application Support/Tavix
    public let logs: URL         // ~/Library/Logs/Tavix
    public let launchAgents: URL // ~/Library/LaunchAgents

    /// `TAVIX_HOME` relocates everything (tests and QA runs use a scratch home so they never touch the real install).
    public static func defaultHome(env: [String: String] = ProcessInfo.processInfo.environment) -> URL {
        if let h = env["TAVIX_HOME"], h.hasPrefix("/") { return URL(fileURLWithPath: h, isDirectory: true) }
        return FileManager.default.homeDirectoryForCurrentUser
    }

    public init(home: URL = TavixPaths.defaultHome()) {
        support = home.appendingPathComponent("Library/Application Support/Tavix", isDirectory: true)
        logs = home.appendingPathComponent("Library/Logs/Tavix", isDirectory: true)
        launchAgents = home.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        applications = home.appendingPathComponent("Applications", isDirectory: true)
    }

    public var nodeHome: URL { support.appendingPathComponent("node", isDirectory: true) }      // vixi-node --home
    public var venv: URL { support.appendingPathComponent("venv", isDirectory: true) }
    public var bin: URL { support.appendingPathComponent("bin", isDirectory: true) }
    /// The connector's command: `vixi-node` (0.1.1+), or the legacy `hermes-node` alias of an older wheel while the new name is missing.
    /// Looked up on every call, so the LaunchAgent written after an update points at the new name. macOS attributes the computer-control
    /// permissions to the helper app (VixiHelper launches this binary as its child), not to this path, so the rename does not re-prompt.
    public var nodeBinary: URL {
        let fm = FileManager.default
        let new = venv.appendingPathComponent("bin/vixi-node")
        return fm.isExecutableFile(atPath: new.path) ? new : venv.appendingPathComponent("bin/hermes-node")
    }
    public var pythonDir: URL { support.appendingPathComponent("python", isDirectory: true) }   // copy of the bundled Python, when the app ships one
    public var uv: URL { bin.appendingPathComponent("uv") }
    public var driverDir: URL { nodeHome.appendingPathComponent("computer/cua-driver", isDirectory: true) }
    /// Installed under the vendor's own name on purpose. The driver runs embedded in the helper app (one macOS identity: the helper), so
    /// its file name is never shown to the person; if embedded mode ever failed, a path identity named "cua-driver" is an obviously
    /// wrong row, not a lookalike of the product's own "Vixi AI Computer Use" row.
    public var driverBinary: URL { driverDir.appendingPathComponent("cua-driver") }
    /// What an earlier build called it (renamed to the product name); migrated back by `NodeInstaller.migrateDriverLayout`.
    public var legacyDriverBinary: URL { driverDir.appendingPathComponent("Vixi AI Computer Use") }
    public var nodeSocket: URL { nodeHome.appendingPathComponent("node.sock") }
    public var nodeLog: URL { logs.appendingPathComponent("node.log") }
    public var plist: URL { launchAgents.appendingPathComponent("\(TavixPaths.label).plist") }
    /// Written by VixiHelper when it refused to start the helper (VixiLaunchPolicy.LaunchRefusal, same file name): the reason, shown by the app.
    public var launcherRefusal: URL { nodeHome.appendingPathComponent("launcher-refused.txt") }
    public var nodeToken: URL { nodeHome.appendingPathComponent("control.token") }   // local control socket auth (0600), written by the helper
    /// The launcher inside the running app bundle (nil when not running from a .app, e.g. tests).
    public var launcher: URL? {
        let u = helperApp.appendingPathComponent("Contents/MacOS/VixiHelper")
        return FileManager.default.isExecutableFile(atPath: u.path) ? u : nil
    }
    /// "Vixi AI Computer Use.app", installed as its own app in ~/Applications (HelperAppInstaller): the bundle macOS attributes the
    /// computer-control permissions to. It cannot live inside Vixi AI.app, or macOS would list its permissions as "Vixi AI".
    public var helperApp: URL { applications.appendingPathComponent("Vixi AI Computer Use.app", isDirectory: true) }
    /// The packed copy the app carries (Contents/Resources/VixiAIComputerUse.zip); nil when not running from a .app.
    public var bundledHelperZip: URL? {
        Bundle.main.bundleURL.pathExtension == "app"
            ? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/VixiAIComputerUse.zip") : nil
    }
    public var helperStamp: URL { support.appendingPathComponent("helper-app.sha256") }
    public let applications: URL
    public static let label = "dev.tavix.node"

    public func ensureDirectories() throws {
        for d in [support, logs, launchAgents, nodeHome, bin] {
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: nodeHome.path)
    }
}
