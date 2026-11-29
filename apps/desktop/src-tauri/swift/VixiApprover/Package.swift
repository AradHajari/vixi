// swift-tools-version:5.9
import PackageDescription

// The macOS half of native approval: the Secure Enclave approval key (the same scheme as the Swift Mac app's
// SecureEnclaveSigner) and a plain Touch ID / password confirmation. Linked into the Rust app as a static library
// (swift-rs in build.rs); the C entry points are in Sources/VixiApprover/Approver.swift.
let package = Package(
    name: "VixiApprover",
    platforms: [.macOS(.v14)],
    products: [.library(name: "VixiApprover", type: .static, targets: ["VixiApprover"])],
    targets: [.target(name: "VixiApprover")]
)
