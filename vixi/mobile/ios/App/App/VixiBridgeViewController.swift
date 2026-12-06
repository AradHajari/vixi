import UIKit
import WebKit
import Capacitor

/// Capacitor's bridge view controller plus the two things the app adds natively:
/// the VixiShell plugin, and the shell script that gives the agent's web app its native features.
final class VixiBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(VixiShellPlugin())
        // The bridge made its notification router the delegate; approval actions come first and
        // everything else still reaches Capacitor's push plugin.
        ApprovalNotifications.shared.forward = bridge?.notificationRouter
        ApprovalNotifications.shared.install()
        injectShellScript()
        webView?.allowsBackForwardNavigationGestures = true
    }

    /// Capacitor's own bridge script is injected into every main-frame document at document start
    /// (including allowlisted remote pages, the only ones navigation permits). The shell script
    /// runs right after it and does nothing unless the page's origin is a Vixi host.
    private func injectShellScript() {
        guard
            let url = Bundle.main.url(forResource: "shell", withExtension: "js", subdirectory: "public"),
            let source = try? String(contentsOf: url, encoding: .utf8)
        else {
            CAPLog.print("[vixi] public/shell.js missing; run `npm run sync`")
            return
        }
        let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView?.configuration.userContentController.addUserScript(script)
    }
}
