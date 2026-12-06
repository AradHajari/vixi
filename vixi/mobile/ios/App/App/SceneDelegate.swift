import UIKit
import Capacitor

// SwiftUI owns the window, and a scene delegate that implements scene(_:openURLContexts:) would
// take URL delivery away from App.swift's .onOpenURL. This one only handles Home Screen quick
// actions (Info.plist UIApplicationShortcutItems), which carry a vixi:// URL in their userInfo
// and are routed like any other deep link.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if let item = connectionOptions.shortcutItem {
            // Let the bridge come up before routing the cold-start quick action.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { Self.route(item) }
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(Self.route(shortcutItem))
    }

    @discardableResult
    private static func route(_ item: UIApplicationShortcutItem) -> Bool {
        guard let raw = item.userInfo?["url"] as? String, let url = URL(string: raw), url.scheme == "vixi" else {
            return false
        }
        SceneDelegateProxy.shared.handle(openURL: url)
        return true
    }
}
