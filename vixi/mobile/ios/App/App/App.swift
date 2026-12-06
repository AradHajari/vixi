import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @StateObject private var chrome = ShellChrome.shared

    var body: some Scene {
        WindowGroup {
            ZStack {
                // The colour behind the status bar and home indicator, matched to the page by
                // VixiShell.setChrome. The upstream web app does not draw under the system bars,
                // so the WebView stays inside the safe area.
                Color(chrome.background).ignoresSafeArea()
                // Inside the safe area, and resized above the keyboard so the composer stays
                // visible while typing.
                CapacitorView()
            }
            .onOpenURL { url in
                // The share extension's vixi://share?inbox=… : read the inbox now, for when Vixi
                // was already active (iPad split view) and didBecomeActive does not come.
                if url.scheme == "vixi", url.host == "share",
                   URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "inbox" }) == true {
                    NotificationCenter.default.post(name: ShareInbox.arrived, object: nil)
                }
                SceneDelegateProxy.shared.handle(openURL: url)
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                SceneDelegateProxy.shared.handle(userActivity: activity)
            }
        }
    }
}
