import Foundation

/// "Accessed today": what Vixi did on this Mac since midnight, grouped by app, from the helper's activity log
/// (`activity` op in hermes_node/local_api.py). Pure, so it is easy to test; the Computer window renders it.
public struct AccessedToday: Equatable, Sendable {
    public struct AppUse: Equatable, Sendable, Identifiable {
        public var bundleID: String
        public var done: Int
        public var denied: Int
        public var blocked: Int
        public var lastTs: Double
        public var id: String { bundleID }
    }
    /// Apps Vixi touched today, most recent first.
    public var apps: [AppUse]
    /// Actions that ran (outcome ok).
    public var done: Int
    /// Actions you refused on this Mac.
    public var denied: Int
    /// Actions that were blocked (app not allowed, password field, stopped).
    public var blocked: Int
    /// Actions with no app in them (starting a session, emergency stop).
    public var other: Int

    public var isEmpty: Bool { done + denied + blocked == 0 && apps.isEmpty }

    /// One plain sentence for the top of the section.
    public var headline: String {
        if isEmpty { return "Vixi hasn't used this Mac today." }
        let appPart = apps.isEmpty ? "" : " in \(apps.count) \(apps.count == 1 ? "app" : "apps")"
        var s = "Today Vixi did \(done) \(done == 1 ? "action" : "actions")\(appPart)."
        if denied > 0 { s += " You refused \(denied)." }
        if blocked > 0 { s += " \(blocked) \(blocked == 1 ? "was" : "were") blocked." }
        return s
    }

    public static func summarize(_ entries: [ActivityEntry], now: Date = Date(), calendar: Calendar = .current) -> AccessedToday {
        let start = calendar.startOfDay(for: now).timeIntervalSince1970
        var byApp: [String: AppUse] = [:]
        var done = 0, denied = 0, blocked = 0, other = 0
        for e in entries where e.ts >= start {
            switch e.outcome {
            case "ok": done += 1
            case "denied": denied += 1
            case "blocked": blocked += 1
            default: break // errors are the helper's trouble, not access
            }
            guard let id = bundleID(in: e.summary) else {
                if e.outcome == "ok" { other += 1 }
                continue
            }
            var u = byApp[id] ?? AppUse(bundleID: id, done: 0, denied: 0, blocked: 0, lastTs: 0)
            switch e.outcome {
            case "ok": u.done += 1
            case "denied": u.denied += 1
            case "blocked": u.blocked += 1
            default: break
            }
            u.lastTs = max(u.lastTs, e.ts)
            byApp[id] = u
        }
        let apps = byApp.values.filter { $0.done + $0.denied + $0.blocked > 0 }.sorted { $0.lastTs > $1.lastTs }
        return AccessedToday(apps: apps, done: done, denied: denied, blocked: blocked, other: other)
    }

    /// The app an activity line is about: `bundle_id=com.apple.Notes ...` (or `app=...`) in the helper's one-line summary.
    public static func bundleID(in summary: String) -> String? {
        for key in ["bundle_id=", "app="] {
            guard let r = summary.range(of: key) else { continue }
            let rest = summary[r.upperBound...]
            let token = rest.prefix { !$0.isWhitespace }
            if !token.isEmpty { return String(token) }
        }
        return nil
    }
}
