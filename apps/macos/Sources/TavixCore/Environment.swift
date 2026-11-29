import Foundation

/// Which Vixi AI cloud the app talks to. Production by default; `TAVIX_ENV=staging` (or the `TavixEnvironment`
/// default) switches every host together. `TAVIX_ENV=local` is the local dev stack (scripts/dev up) on its direct loopback
/// ports; `VIXI_LOCAL_HOST` moves it (loopback names only).
public struct TavixEnvironment: Equatable, Sendable {
    public let name: String
    public let appURL: URL
    public let apiURL: URL
    public let edgeURL: URL

    public static let production = TavixEnvironment(
        name: "production", appURL: URL(string: "https://app.tavix.dev/app")!,
        apiURL: URL(string: "https://api.tavix.dev")!, edgeURL: URL(string: "https://edge.tavix.dev")!)
    public static let staging = TavixEnvironment(
        name: "staging", appURL: URL(string: "https://app-staging.vixi.example/app")!,
        apiURL: URL(string: "https://api-staging.vixi.example")!, edgeURL: URL(string: "https://edge-staging.vixi.example")!)

    /// The local dev stack's direct ports (infra/dev/ENDPOINTS.md; the web clients' copy is apps/shell/local-stack.mjs).
    public static let localPorts = (api: 18080, edge: 18081, web: 18300)

    /// The local dev stack on `host` (default localhost). A non-loopback host falls back to localhost.
    public static func local(host: String? = nil) -> TavixEnvironment {
        let h = host.map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
            .flatMap { ["localhost", "127.0.0.1", "::1"].contains($0) || $0.hasSuffix(".localhost") ? $0 : nil } ?? "localhost"
        let at = { (p: Int) in URL(string: "http://\(h):\(p)")! }
        return TavixEnvironment(name: "local", appURL: at(localPorts.web).appendingPathComponent("app"),
                                apiURL: at(localPorts.api), edgeURL: at(localPorts.edge))
    }

    public static func current(env: [String: String] = ProcessInfo.processInfo.environment,
                               defaults: UserDefaults = .standard) -> TavixEnvironment {
        if let a = env["TAVIX_APP_URL"].flatMap(URL.init(string:)), let p = env["TAVIX_API_URL"].flatMap(URL.init(string:)), let e = env["TAVIX_EDGE_URL"].flatMap(URL.init(string:)) {
            return TavixEnvironment(name: "custom", appURL: a, apiURL: p, edgeURL: e)   // local mock / dev server
        }
        let pick = env["TAVIX_ENV"] ?? defaults.string(forKey: "TavixEnvironment") ?? "production"
        switch pick {
        case "staging": return .staging
        case "local": return .local(host: env["VIXI_LOCAL_HOST"])
        default: return .production
        }
    }

    /// Hosts the embedded web view may stay on. Everything else opens in the default browser.
    public var trustedHosts: Set<String> {
        if name == "custom" || name == "local" { return Set([appURL.host, apiURL.host, edgeURL.host].compactMap { $0 }) }
        let base = name == "staging" ? ["app-staging.vixi.example", "www-staging.vixi.example"] : ["app.tavix.dev", "tavix.dev", "www.tavix.dev"]
        return Set(base + [apiURL.host!, edgeURL.host!])
    }

    public func isTrusted(_ url: URL) -> Bool {
        guard url.scheme == "https" || ((name == "custom" || name == "local") && url.scheme == "http"), let h = url.host?.lowercased() else { return false }
        return trustedHosts.contains(h)
    }

    /// `https://app.tavix.dev/app/connect/browser?code=…`: the page that approves a computer's pairing code.
    public func connectURL(code: String) -> URL {
        var c = URLComponents(url: appURL.appendingPathComponent("connect/browser"), resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "code", value: code)]
        return c.url!
    }
}

public extension TavixEnvironment {
    /// `https://app.tavix.dev` (scheme + host + port): what `location` reports in the page, used to scope injected scripts.
    /// Canonical public host shown in user-facing reinstall guidance (avoids hardcoded domain strings).
    var downloadHost: String {
        if let h = appURL.host, !h.isEmpty {
            return h.hasPrefix("app.") ? String(h.dropFirst(4)) : h
        }
        return "vixi.ai"
    }

    var appOrigin: String {
        var s = "\(appURL.scheme ?? "https")://\(appURL.host ?? "")"
        if let p = appURL.port { s += ":\(p)" }
        return s
    }

    /// Whether `url` is on the app's own origin: scheme, host and port compared exactly after parsing. Never a string prefix
    /// (`https://app.tavix.dev.evil.example` and `https://app.tavix.dev@evil.example` start with the app's origin).
    func isAppOrigin(_ url: URL) -> Bool {
        func parts(_ u: URL) -> (String, String, Int)? {
            guard let scheme = u.scheme?.lowercased(), let host = u.host?.lowercased(), !host.isEmpty else { return nil }
            return (scheme, host, u.port ?? (scheme == "https" ? 443 : scheme == "http" ? 80 : -1))
        }
        guard let a = parts(url), let b = parts(appURL) else { return false }
        return a == b
    }
}
