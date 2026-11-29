import Foundation

/// How often the app asks the helper for its status (AppModel's poll; approvals have their own, faster poll in ApprovalCenter).
public enum PollPolicy {
    /// While a window shows it: 2 s when the helper answers; slower while it is down (5 s when this Mac is set up, so a restart
    /// shows quickly; 10 s when it never was). With no window open only the menu bar icon follows it, so a running helper is
    /// asked every 12 s and the app stays below 1% CPU at idle.
    public static func interval(helperRunning: Bool, setUp: Bool, windowVisible: Bool) -> Double {
        if helperRunning { return windowVisible ? 2 : 12 }
        return setUp ? 5 : 10
    }
    /// The poll sleeps in steps this long and re-checks the interval, so opening a window brings the fast poll back at once.
    public static let wakeStep: Double = 1
}
