import Foundation

/// What the embedded web view may navigate to. Page-controlled URLs never reach other apps through custom schemes.
public enum WebPolicy {
    public enum Action: Equatable, Sendable { case allowInApp, openExternally, openInChrome, cancel }

    /// The Vixi extension for Chrome: the Downloads page's Chrome section or the extension zip itself (S9, owner PDF p2:
    /// "how can I get the Chrome extension, it doesn't work through the app"). It is added in Chrome, so the app hands the
    /// whole step to Chrome (the zip lands in Chrome's own downloads and chrome://extensions is one tab away) instead of
    /// showing the page or a save panel inside this window.
    public static func isChromeExtensionInstall(_ url: URL) -> Bool {
        let path = url.path.lowercased()
        if path.hasSuffix("/dl/vixi-ai-chrome.zip") { return true }
        let downloads = path == "/downloads" || path.hasSuffix("/downloads") || path.hasSuffix("/downloads/")
        return downloads && url.fragment?.lowercased() == "chrome"
    }

    /// Vixi's own Chrome Web Store item (live since 2026-11-21): the Connect dialog's "Open Chrome Web Store" button. It is added in
    /// Chrome (Safari cannot install it), so it opens in Chrome like the download. Only that one item on that one host.
    public static func isChromeStoreListing(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", url.host?.lowercased() == "chromewebstore.google.com" else { return false }
        return url.path.lowercased().hasSuffix("/detail/pglmjjagngiikclccijlmpebfnapdblj")
    }

    /// Navigation decision for a top-level navigation or window.open target. Only http, https and mailto ever leave
    /// the web view (tavix://, file://, javascript:, x-apple.systempreferences: and every other scheme are cancelled).
    public static func decide(_ url: URL, env: TavixEnvironment, userInitiated: Bool = true) -> Action {
        guard let scheme = url.scheme?.lowercased() else { return .cancel }
        if scheme == "about" { return url.absoluteString == "about:blank" ? .allowInApp : .cancel }
        guard ["http", "https", "mailto"].contains(scheme) else { return .cancel }
        if env.isTrusted(url) { return isChromeExtensionInstall(url) && scheme != "mailto" ? .openInChrome : .allowInApp }
        return isChromeStoreListing(url) ? .openInChrome : .openExternally
    }

    /// Whether a main-frame navigation is a file download the app should save (WKWebView drops `<a download>` and blob: links
    /// unless the app turns them into a WKDownload). Only while the app's own page is showing, and only for a blob: the app's
    /// origin created (a blob URL carries its creator's origin) or, when the page asked for a download (`download` attribute),
    /// a trusted https URL. Everything else still goes through `decide` (which cancels blob: and data:).
    public static func isDownload(_ url: URL, requested: Bool, pageURL: URL?, env: TavixEnvironment) -> Bool {
        guard let page = pageURL, env.isAppOrigin(page), let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "blob" {
            guard let inner = URL(string: String(url.absoluteString.dropFirst("blob:".count))) else { return false }
            return env.isAppOrigin(inner)
        }
        return requested && scheme == "https" && env.isTrusted(url)
    }

    /// A save-panel name for a download: no path parts, no leading dot, never empty.
    public static func downloadName(_ suggested: String) -> String {
        var n = (suggested as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "-")
        while n.hasPrefix(".") { n.removeFirst() }
        n = n.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? "download" : n
    }

    /// The pairing page may be auto-approved only for the code this app itself minted a moment ago.
    public static func shouldAutoApprove(url: URL, mintedCode: String?) -> Bool {
        guard let minted = mintedCode, !minted.isEmpty, url.path.hasSuffix("connect/browser"),
              let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value
        else { return false }
        guard let a = PairingQR.normalize(code), let b = PairingQR.normalize(minted) else { return false }
        return a == b
    }
}

/// `tavix://settings` and friends.
public enum DeepLink: Equatable, Sendable {
    case main, computer, setup, approvals
    /// `tavix://connect-computer`: the web app's "Connect this computer". Sets this Mac up and pairs it in place.
    case connectComputer
    /// `tavix://chat?s=<session id>`: open that chat in the main window (cross-device sessions, notification taps).
    case chat(String)

    public static func parse(_ url: URL) -> DeepLink? {
        guard url.scheme?.lowercased() == "tavix" else { return nil }
        // tavix://settings  tavix:///settings  tavix:settings
        var name = (url.host ?? "").lowercased()
        if name.isEmpty { name = url.path.split(separator: "/").first.map { String($0).lowercased() } ?? "" }
        if name.isEmpty, let c = URLComponents(url: url, resolvingAgainstBaseURL: false), !c.path.isEmpty { name = c.path.lowercased() }
        switch name {
        case "settings", "computer": return .computer
        case "setup", "welcome": return .setup
        case "connect-computer": return .connectComputer
        case "approvals", "approval": return .approvals
        case "chat":
            let sid = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "s" }?.value ?? ""
            return sid.range(of: "^[A-Za-z0-9_.-]{1,100}$", options: .regularExpression) != nil ? .chat(sid) : .main
        case "", "open", "main", "app": return .main
        default: return nil
        }
    }
}

/// The menu bar icon.
public enum MenuBarState: Equatable, Sendable {
    case approval, stopped, needsPermission, connected, disconnected, needsReconnect, reconnecting

    public static func from(helperRunning: Bool, paired: Bool, status: ComputerStatus?, approvalWaiting: Bool, health: NodeHealth = .ok) -> MenuBarState {
        if health.needsAction { return .needsReconnect }      // also a Mac that was signed out while its helper still answers
        if approvalWaiting { return .approval }
        if status?.stopped == true { return .stopped }
        guard helperRunning, paired else { return .disconnected }
        if health == .reconnecting { return .reconnecting }
        if let p = status?.permissions, !(p.accessibility && p.screen_recording) { return .needsPermission }
        return .connected
    }
    public var symbol: String {
        switch self {
        case .approval: return "bell.badge.fill"
        case .stopped: return "octagon.fill"
        case .needsPermission: return "exclamationmark.triangle.fill"
        case .connected: return "sparkle"
        case .disconnected: return "circle.dashed"
        case .needsReconnect: return "exclamationmark.arrow.triangle.2.circlepath"
        case .reconnecting: return "arrow.triangle.2.circlepath"
        }
    }
    public var title: String {
        switch self {
        case .approval: return "Vixi is waiting for your approval"
        case .stopped: return "Computer control is stopped"
        case .needsPermission: return "Needs permission: finish setup"
        case .connected: return "This Mac is connected"
        case .disconnected: return "This Mac is not connected"
        case .needsReconnect: return "This Mac needs to be reconnected"
        case .reconnecting: return "Reconnecting to Vixi AI"
        }
    }
}
