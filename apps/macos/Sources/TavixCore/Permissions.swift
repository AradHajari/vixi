import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import LocalAuthentication

public enum PrivacyPane: String, CaseIterable, Sendable {
    case accessibility = "Privacy_Accessibility"
    case screenRecording = "Privacy_ScreenCapture"

    public var url: URL { URL(string: "x-apple.systempreferences:com.apple.preference.security?\(rawValue)")! }
    public var title: String { self == .accessibility ? "Accessibility" : "Screen & System Audio Recording" }
    public func open() { NSWorkspace.shared.open(url) }
}

/// Opens the Privacy pages for what is missing, one at a time (a second page would replace the first in the same Settings window):
/// the first at once, the next as soon as the one before it has been switched on, nothing once everything is granted.
public struct PaneSequencer: Equatable {
    public private(set) var pending: [PrivacyPane] = []
    public private(set) var current: PrivacyPane?
    public init() {}

    /// `missing` uses the names the computer-control service reports: "accessibility", "screen_recording".
    public mutating func start(missing: [String]) {
        pending = missing.compactMap { $0 == "accessibility" ? .accessibility : $0 == "screen_recording" ? .screenRecording : nil }
        current = nil
    }

    /// The page to open now, if any. Call it whenever the permission state may have changed.
    public mutating func advance(granted: (PrivacyPane) -> Bool) -> PrivacyPane? {
        pending.removeAll { granted($0) }
        if let c = current, !granted(c) { return nil }          // still waiting for the page that is open
        current = nil
        guard let next = pending.first else { return nil }
        current = next
        return next
    }
}

public enum Permissions {
    /// What the driver (not this app) has been granted; the driver is what clicks and captures. Reported by hermes-node.
    public static func driverReady(_ s: ComputerStatus?) -> (accessibility: Bool, screen: Bool) {
        (s?.permissions.accessibility ?? false, s?.permissions.screen_recording ?? false)
    }
    /// This app's own grants (used only for the "Open Vixi AI" hotkey and the diagnostics line).
    public static var appAccessibility: Bool { AXIsProcessTrusted() }
    public static var appScreenRecording: Bool { CGPreflightScreenCaptureAccess() }

    /// True while a `--request-access` instance of the helper is alive (the service itself runs the same app from launchd, with other arguments).
    static func running(helperApp: URL) -> Bool {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
        p.arguments = ["-f", "\(helperApp.path)/Contents/MacOS/VixiHelper --request-access"]
        let out = Pipe(); p.standardOutput = out; p.standardError = FileHandle.nullDevice
        try? p.run(); p.waitUntilExit()
        return !(out.fileHandleForReading.readDataToEndOfFile().isEmpty)
    }

    /// Ask macOS to show its prompts for "Vixi AI Computer Use" (the helper app inside this one): the helper and the
    /// driver run as its children, so one grant covers them and nothing else appears in the Privacy lists. The request
    /// has to come from that bundle (it is what macOS lists), so this launches it with --request-access.
    public static func requestAccess(helperApp: URL = TavixPaths().helperApp) {
        guard FileManager.default.fileExists(atPath: helperApp.path) else { return }
        // One request at a time: a second helper instance while one is still showing macOS's prompts would only repeat them.
        if running(helperApp: helperApp) { return }
        let c = NSWorkspace.OpenConfiguration()
        c.arguments = ["--request-access"]
        c.createsNewApplicationInstance = true
        c.activates = false
        NSWorkspace.shared.openApplication(at: helperApp, configuration: c) { _, _ in }
    }
}

/// Touch ID (or the Mac password) before an approval is sent.
public enum ApprovalAuth {
    public static func canEvaluate() -> Bool {
        var err: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &err)
    }
    public static func confirm(reason: String) async -> Bool {
        let ctx = LAContext()
        ctx.localizedCancelTitle = "Deny"
        do { return try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) } catch { return false }
    }
}
