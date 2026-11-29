import Foundation

/// Vixi AI stays running with no window open: the menu bar item, the approval panel and the emergency stop live in this
/// process. `applicationShouldTerminateAfterLastWindowClosed` returning false is not enough on its own: macOS can still end an
/// app with no visible windows through automatic termination (a few seconds after the last window closed), or kill it at
/// logout through sudden termination. Both are switched off here, and in Resources-Info.plist (NSSupportsAutomaticTermination,
/// NSSupportsSuddenTermination = false). The ProcessInfo calls are counted, so they are made once per process.
public enum AppLifetime {
    public static let reason = "Vixi AI runs in the menu bar (approvals and the emergency stop)"
    private static let lock = NSLock()
    private static var held = false

    /// Call once at launch (applicationWillFinishLaunching); later calls do nothing. Returns true when this call took the hold.
    @discardableResult
    public static func stayRunning(_ info: ProcessInfo = .processInfo) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !held else { return false }
        held = true
        info.disableAutomaticTermination(reason)
        info.disableSuddenTermination()
        return true
    }

    public static var isHeld: Bool { lock.lock(); defer { lock.unlock() }; return held }
}
