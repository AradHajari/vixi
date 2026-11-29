import Foundation
import CryptoKit

/// Installs "Vixi AI Computer Use.app" next to the main app, as its own app (see TavixPaths.helperApp for why it cannot stay nested).
/// The main app carries it as a zip; this unpacks it on first launch and again whenever the app ships a different one.
public enum HelperAppInstaller {
    public enum Result: Equatable { case unchanged, installed, unavailable }

    /// Unpack the bundled helper into ~/Applications when it is missing or differs from the one last installed.
    /// Extracts into a sibling staging directory and atomically replaces the existing helper app so a failed
    /// extraction never leaves the user without a working helper.
    @discardableResult
    public static func sync(paths: TavixPaths = TavixPaths()) throws -> Result {
        let fm = FileManager.default
        guard let zip = paths.bundledHelperZip, fm.fileExists(atPath: zip.path) else { return .unavailable }
        let sha = SHA256.hash(data: try Data(contentsOf: zip)).map { String(format: "%02x", $0) }.joined()
        let installedSha = try? String(contentsOf: paths.helperStamp, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        if installedSha == sha, fm.fileExists(atPath: paths.helperApp.path) { return .unchanged }

        try fm.createDirectory(at: paths.applications, withIntermediateDirectories: true)
        let stagingDir = paths.applications.appendingPathComponent(".VixiHelper.tmp-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: stagingDir) }

        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        p.arguments = ["-x", "-k", zip.path, stagingDir.path]
        let err = Pipe()
        p.standardError = err
        try p.run()
        p.waitUntilExit()
        let stagedApp = stagingDir.appendingPathComponent(paths.helperApp.lastPathComponent, isDirectory: true)
        guard p.terminationStatus == 0, fm.fileExists(atPath: stagedApp.path) else {
            let msg = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw NodeInstallError.launchctl("could not install the computer-control helper app: \(msg.prefix(200))")
        }

        if fm.fileExists(atPath: paths.helperApp.path) {
            _ = try fm.replaceItemAt(paths.helperApp, withItemAt: stagedApp)
        } else {
            try fm.moveItem(at: stagedApp, to: paths.helperApp)
        }

        try fm.createDirectory(at: paths.support, withIntermediateDirectories: true)
        try sha.write(to: paths.helperStamp, atomically: true, encoding: .utf8)
        return .installed
    }

    /// Remove the installed helper app (uninstall).
    public static func remove(paths: TavixPaths = TavixPaths()) {
        try? FileManager.default.removeItem(at: paths.helperApp)
        try? FileManager.default.removeItem(at: paths.helperStamp)
    }
}
