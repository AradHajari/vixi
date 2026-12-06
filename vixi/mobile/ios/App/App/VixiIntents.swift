import AppIntents
import UIKit
import Capacitor
import Foundation

/// Siri, Spotlight and the Shortcuts app: "Ask Vixi", "New Vixi chat" and "Scan with Vixi".
/// Each opens the app and routes a vixi:// link like any other deep link (vixi/CONTRACT.md).
/// App Shortcuts show up in Spotlight and Siri with no setup by the owner.

@available(iOS 16.0, *)
struct AskVixiIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Vixi"
    static var description = IntentDescription("Starts a new chat with Vixi and sends your question.")
    static var openAppWhenRun = true

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask Vixi?")
    var question: String

    @MainActor
    func perform() async throws -> some IntentResult {
        var link = URLComponents(string: "vixi://ask")!
        link.queryItems = [URLQueryItem(name: "text", value: question)]
        DeepLinkRelay.open(link.url)
        return .result()
    }
}

@available(iOS 16.0, *)
struct NewChatIntent: AppIntent {
    static var title: LocalizedStringResource = "New Vixi chat"
    static var description = IntentDescription("Opens a new chat with Vixi.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        DeepLinkRelay.open(URL(string: "vixi://new"))
        return .result()
    }
}

@available(iOS 16.0, *)
struct ScanDocumentIntent: AppIntent {
    static var title: LocalizedStringResource = "Scan with Vixi"
    static var description = IntentDescription("Scans a document with the camera and attaches it to a new chat with Vixi.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        DeepLinkRelay.open(URL(string: "vixi://scan"))
        return .result()
    }
}

@available(iOS 16.0, *)
struct VixiShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskVixiIntent(), phrases: [
            "Ask \(.applicationName)",
            "Ask \(.applicationName) something",
            "Ask \(.applicationName) a question"
        ])
        AppShortcut(intent: NewChatIntent(), phrases: [
            "New \(.applicationName) chat",
            "Start a chat with \(.applicationName)"
        ])
        AppShortcut(intent: ScanDocumentIntent(), phrases: [
            "Scan with \(.applicationName)",
            "Scan a document with \(.applicationName)"
        ])
    }
}

/// Hands a vixi:// link to Capacitor the way the system does. Right after a cold launch the
/// bridge is not up yet, so the link waits a moment (as Home Screen quick actions do).
enum DeepLinkRelay {
    @MainActor
    static func open(_ url: URL?) {
        guard let url else { return }
        let delay: TimeInterval = UIApplication.shared.applicationState == .active ? 0 : 0.5
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            SceneDelegateProxy.shared.handle(openURL: url)
        }
    }
}
