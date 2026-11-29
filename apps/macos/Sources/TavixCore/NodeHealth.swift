import Foundation

/// What is wrong (if anything) with this Mac's connection, in terms the person can fix with one button.
public enum NodeHealth: Equatable, Sendable {
    case ok               // helper answering (or not set up yet and never was)
    case notInstalled     // was set up before, the helper or driver is gone
    case notRunning       // installed and paired, but the LaunchAgent is not running the helper
    case revoked          // the account no longer knows this Mac (reset, removed, token expired): re-pair
    case reconnecting     // the helper runs but its link to Vixi is down for now; it retries on its own (nothing to press)

    public var needsAction: Bool { self != .ok && self != .reconnecting }
    public var title: String {
        switch self {
        case .ok: return "This Mac is connected"
        case .notInstalled: return "Vixi AI is not set up on this Mac"
        case .notRunning: return "The Vixi AI helper is not running"
        case .revoked: return "This Mac was disconnected from your account"
        case .reconnecting: return "Reconnecting to Vixi AI"
        }
    }
    public var detail: String {
        switch self {
        case .ok: return ""
        case .notInstalled: return "One click puts it back."
        case .notRunning: return "One click starts it again."
        case .revoked: return "One click connects it again with the account you are signed in to."
        case .reconnecting: return "The helper keeps trying on its own."
        }
    }
    public var button: String {
        switch self {
        case .ok: return ""
        case .notInstalled: return "Set up this Mac"
        case .notRunning: return "Start helper"
        case .revoked: return "Reconnect this Mac"
        case .reconnecting: return ""
        }
    }

    /// Why VixiHelper refused to start the helper (it then stays stopped instead of being restarted every 10 s), or nil.
    /// A refusal older than the launcher now installed does not count (`launcher`, default: this app's VixiHelper): an
    /// update or reinstall since then is the fix the message asks for, so the app may start the helper again on its own.
    public static func launcherRefusal(paths: TavixPaths, launcher: URL? = nil) -> String? {
        if let l = launcher ?? paths.launcher, let installed = changeTime(l), let refused = changeTime(paths.launcherRefusal),
           installed > refused { return nil }
        guard let d = try? Data(contentsOf: paths.launcherRefusal), let t = String(data: d, encoding: .utf8) else { return nil }
        let m = t.trimmingCharacters(in: .whitespacesAndNewlines)
        return m.isEmpty ? nil : "The Vixi AI helper was not started: \(m). Reinstall Vixi AI from \(TavixEnvironment.current().downloadHost), then press Start helper."
    }

    /// Last change of a file (inode change time, set anew when an update copies or unpacks it, unlike mtime), or nil.
    static func changeTime(_ url: URL) -> Double? {
        var st = stat()
        guard stat(url.path, &st) == 0 else { return nil }
        return Double(st.st_ctimespec.tv_sec) + Double(st.st_ctimespec.tv_nsec) / 1e9
    }

    /// Pure decision (unit-tested). `revokedEvidence`: the helper's marker file (`revoked.json`, which counts even while the helper
    /// still answers: it stops by itself a moment later), or launchd saying it last exited "revoked" (3).
    /// `link`: the helper's own account of its connection (`link.json`, newer helpers only).
    public static func evaluate(helperRunning: Bool, installed: Bool, paired: Bool, wasSetUp: Bool, revokedEvidence: Bool,
                                link: NodeLink? = nil, now: Double = Date().timeIntervalSince1970) -> NodeHealth {
        if helperRunning {
            if revokedEvidence || link?.state == "revoked" { return .revoked }
            if let l = link {
                if l.state == "backoff" { return .reconnecting }
                // A first connect takes a moment: only call it "reconnecting" when it has been trying for a while.
                if l.state == "connecting", let since = l.since, now - since > 10 { return .reconnecting }
            }
            return .ok
        }
        if !installed { return wasSetUp ? .notInstalled : .ok }
        if !paired { return wasSetUp ? .revoked : .ok }          // set up before, tokens gone: pair again
        return revokedEvidence ? .revoked : .notRunning
    }

    /// `evaluate` for a helper that is not answering, reading the revocation evidence (a file read and a `launchctl print`)
    /// only when it can change the answer: an installed, paired Mac. A Mac that was never set up costs nothing per poll.
    public static func evaluateNotRunning(installed: Bool, paired: Bool, wasSetUp: Bool, revokedEvidence: () -> Bool) -> NodeHealth {
        let evidence = installed && paired ? revokedEvidence() : false
        return evaluate(helperRunning: false, installed: installed, paired: paired, wasSetUp: wasSetUp, revokedEvidence: evidence)
    }

    /// Reasons a helper gave for stopping that were not a revocation (hermes_node control.TRANSIENT_AUTH).
    public static func transientRevocation(_ marker: Data) -> Bool {
        guard let obj = try? JSONSerialization.jsonObject(with: marker) as? [String: Any], let reason = obj["reason"] as? String else { return false }
        let r = reason.lowercased()
        return r.contains("clock skew too large") || r.contains("refresh token already rotated")
    }

    /// The helper's `revoked.json` marker: while it exists the helper must not be started again; pairing deletes it.
    public static func revokedMarker(paths: TavixPaths) -> Bool {
        let marker = paths.nodeHome.appendingPathComponent("revoked.json")
        guard let data = try? Data(contentsOf: marker) else { return false }
        // Older helpers wrote the marker for errors that never meant a removed Mac (a clock that was off after sleep, a refresh
        // race). Drop those so the helper is simply restarted; anything else still needs "Reconnect this Mac".
        if transientRevocation(data) { try? FileManager.default.removeItem(at: marker); return false }
        return true
    }

    public static func clearRevokedMarker(paths: TavixPaths) {
        try? FileManager.default.removeItem(at: paths.nodeHome.appendingPathComponent("revoked.json"))
    }

    /// Reads the evidence from disk and launchd. Cheap; called only while the helper is not answering.
    public static func revokedEvidence(paths: TavixPaths) -> Bool {
        if revokedMarker(paths: paths) { return true }
        let out = LaunchAgent.launchctl(["print", "\(LaunchAgent.domain)/\(TavixPaths.label)"]).output
        return out.contains("last exit code = 3") && !out.contains("state = running")      // 3 = EXIT_REVOKED in older helpers
    }
}

/// The helper's own account of its connection to Vixi, written to `link.json` in its home on every change (newer helpers only;
/// every field but `state` may be missing).
public struct NodeLink: Codable, Equatable, Sendable {
    public var state: String                // connected | connecting | backoff | revoked | stopped
    public var since: Double?
    public var registered: Bool?
    public var instance_status: String?
    public var last_close_code: Int?
    public var last_error: String?
    public var next_retry_s: Double?
    public var token_seconds_left: Double?

    public init(state: String, since: Double? = nil, registered: Bool? = nil, instance_status: String? = nil, last_close_code: Int? = nil,
                last_error: String? = nil, next_retry_s: Double? = nil, token_seconds_left: Double? = nil) {
        self.state = state; self.since = since; self.registered = registered; self.instance_status = instance_status
        self.last_close_code = last_close_code; self.last_error = last_error; self.next_retry_s = next_retry_s; self.token_seconds_left = token_seconds_left
    }

    public static func decode(_ data: Data) -> NodeLink? { try? JSONDecoder().decode(NodeLink.self, from: data) }

    /// nil with a helper that does not write the file (installed today) or when it is unreadable: callers then show what they showed before.
    public static func read(paths: TavixPaths) -> NodeLink? {
        guard let d = try? Data(contentsOf: paths.nodeHome.appendingPathComponent("link.json")) else { return nil }
        return decode(d)
    }

    /// One plain line for the person (no codes, no stack traces).
    public var plain: String {
        switch state {
        case "connected": return registered == false ? "Connected, getting ready" : "Connected to Vixi AI"
        case "connecting": return "Connecting to Vixi AI"
        case "backoff":
            let why = Self.reason(last_error)
            if let n = next_retry_s, n >= 1 { return "\(why). Trying again in \(Int(n.rounded())) s" }
            return "\(why). Trying again"
        case "revoked": return "This Mac was signed out"
        case "stopped": return "The helper is stopped"
        default: return "Not connected"
        }
    }

    static func reason(_ raw: String?) -> String {
        let l = (raw ?? "").lowercased()
        if ["timed out", "timeout", "refused", "unreachable", "resolve", "nodename", "connecterror", "network", "dns", "ssl"].contains(where: l.contains) {
            return "Cannot reach Vixi AI"
        }
        return "Connection lost"
    }
}
