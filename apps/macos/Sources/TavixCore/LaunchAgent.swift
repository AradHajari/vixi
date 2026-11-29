import Foundation

/// The LaunchAgent that keeps the connector (vixi-node) running. Written by the app, loaded with launchctl (no sudo).
public enum LaunchAgent {
    public static func plist(paths: TavixPaths) -> String {
        func esc(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        }
        // launchctl runs VixiHelper (inside Vixi AI.app), which starts the helper binary as its child: macOS then
        // attributes the computer-control permissions to "Vixi AI". Without the app bundle (tests, `swift run`) the
        // helper runs directly. No uv/shell wrapper either way, and the launcher passes stop signals on, so a
        // restart never leaves an orphaned child behind. ExitTimeOut 20: without it `launchctl bootout` SIGKILLs after
        // 5 s (measured, S13-B1), before the node's 14 s stop budget lets the agent runtime settle a running turn.
        let launcher = paths.launcher.map { "<string>\(esc($0.path))</string>" } ?? ""
        let associated = paths.launcher == nil ? "" : "<key>AssociatedBundleIdentifiers</key><array><string>dev.tavix.mac.computeruse</string></array>"
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict>
          <key>Label</key><string>\(TavixPaths.label)</string>
          <key>ProgramArguments</key><array>
            \(launcher)<string>\(esc(paths.nodeBinary.path))</string><string>--home</string><string>\(esc(paths.nodeHome.path))</string><string>run</string>
          </array>
          \(associated)
          <key>RunAtLoad</key><true/>
          <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
          <key>ThrottleInterval</key><integer>10</integer>
          <key>ExitTimeOut</key><integer>20</integer>
          <key>ProcessType</key><string>Interactive</string>
          <key>EnvironmentVariables</key><dict>
            <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string>
            <key>HERMES_NODE_CUA_DRIVER</key><string>\(esc(paths.driverBinary.path))</string>
          </dict>
          <key>StandardOutPath</key><string>\(esc(paths.nodeLog.path))</string>
          <key>StandardErrorPath</key><string>\(esc(paths.nodeLog.path))</string>
        </dict></plist>
        """
    }

    @discardableResult
    public static func launchctl(_ args: [String]) -> (status: Int32, output: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        do { try p.run() } catch { return (-1, "\(error)") }
        p.waitUntilExit()
        return (p.terminationStatus, String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "")
    }

    public static var domain: String { "gui/\(getuid())" }

    public static func install(paths: TavixPaths) throws {
        try paths.ensureDirectories()
        try plist(paths: paths).write(to: paths.plist, atomically: true, encoding: .utf8)
        launchctl(["bootout", "\(domain)/\(TavixPaths.label)"])
        // bootout returns before launchd has finished unloading, so an immediate bootstrap can fail with "Input/output error 5": retry.
        var r = launchctl(["bootstrap", domain, paths.plist.path])
        for _ in 0..<2 where r.status != 0 && !r.output.contains("already") {
            Thread.sleep(forTimeInterval: 1)
            r = launchctl(["bootstrap", domain, paths.plist.path])
        }
        if r.status != 0 && !r.output.contains("already") { throw NodeInstallError.launchctl(r.output) }
    }

    /// Stop the helper without removing it: it comes back at next login or the next time the app starts.
    public static func stop(paths: TavixPaths) { launchctl(["bootout", "\(domain)/\(TavixPaths.label)"]) }

    public static func restart(paths: TavixPaths) {
        launchctl(["kickstart", "-k", "\(domain)/\(TavixPaths.label)"])
    }

    public static func uninstall(paths: TavixPaths) {
        launchctl(["bootout", "\(domain)/\(TavixPaths.label)"])
        try? FileManager.default.removeItem(at: paths.plist)
    }

    public static func isLoaded() -> Bool { launchctl(["print", "\(domain)/\(TavixPaths.label)"]).status == 0 }
}

public enum NodeInstallError: Error, LocalizedError {
    case noWheel, uvMissing, uvFailed(String), launchctl(String), pairing(String), driverMissing
    /// The helper (or the server through it) refused the pairing with a machine code (`login --json`): `upgrade_required`, `expired`, ...
    case pairingRefused(code: String, message: String)
    /// Helper output is a Python traceback or a uv log; the user gets one readable line. Full text stays in the helper logs.
    public static func friendly(_ raw: String) -> String {
        let l = raw.lowercased()
        if ["connecterror", "connection refused", "timed out", "name or service not known", "nodename nor servname", "network is unreachable", "could not resolve"].contains(where: l.contains) {
            return "Vixi AI could not be reached. Check your internet connection and try again."
        }
        if l.contains("expired") { return "The pairing code expired. Press Try again for a new one." }
        if l.contains("not paired") || l.contains("revoked") { return "This Mac isn't connected to your account. Press Try again." }
        let last = raw.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.last { !$0.isEmpty } ?? raw
        // The helper's own messages name its command line: never show a terminal command in the app.
        if ["vixi-node", "hermes-node"].contains(where: last.lowercased().contains) { return "Could not finish connecting. Press Try again." }
        return String(last.prefix(140))
    }
    public var errorDescription: String? {
        switch self {
        case .noWheel: return "The Vixi AI helper package is missing from the app."
        case .uvMissing: return "The Python tool manager is missing from the app. Reinstall Vixi AI from \(TavixEnvironment.current().downloadHost)."
        case .uvFailed(let m): return "Could not set up the helper: \(Self.friendly(m))"
        case .launchctl(let m): return "Could not start the helper: \(m)"
        case .pairing(let m): return "Could not connect this Mac: \(Self.friendly(m))"
        case .driverMissing: return "The computer-control driver is missing from the app."
        case .pairingRefused(let code, let m):
            let clean = m.trimmingCharacters(in: .whitespacesAndNewlines)
            switch code {
            case "upgrade_required":
                return clean.isEmpty ? "This Mac cannot be connected yet: Vixi AI needs an update. Update the app, then try again." : "This Mac cannot be connected yet: \(String(clean.prefix(200)))"
            case "expired", "pairing_expired": return "Could not connect this Mac: The pairing code expired. Press Try again for a new one."
            default: return "Could not connect this Mac: \(Self.friendly(clean.isEmpty ? code : clean))"
            }
        }
    }
}
