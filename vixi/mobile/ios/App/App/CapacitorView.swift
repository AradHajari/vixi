import SwiftUI
import Capacitor

/// Hosts Capacitor's bridge view controller. The app's own subclass registers the VixiShell
/// plugin and injects the agent-page shell script.
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        VixiBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
