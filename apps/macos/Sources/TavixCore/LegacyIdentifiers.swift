import Foundation

/// Persisted macOS OS-level identifiers kept for backward compatibility with existing
/// LaunchAgents, TCC Accessibility/Screen Recording grants, Secure Enclave keys, and
/// `~/Library/Application Support/Tavix` user directories.
///
/// Do NOT rename these without a coordinated migration — changing them invalidates
/// user TCC grants, Keychain/Secure Enclave approval keys, and desktop app attribution.
public enum LegacyMacIdentifiers {
    public static let launchAgentLabel = "dev.tavix.node"
    public static let helperBundleID = "dev.tavix.mac.computeruse"
    public static let desktopBundleID = "dev.tavix.desktop"
    public static let approverKeyTag = "dev.tavix.approver.p256"
    public static let supportDirectoryName = "Tavix"
}
