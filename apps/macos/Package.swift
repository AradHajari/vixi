// swift-tools-version:6.0
import PackageDescription

// macOS native helper package for Vixi AI (`apps/desktop` Tauri app).
// Ships the signed `VixiHelper` launcher ("Vixi AI Computer Use.app") and `VixiLaunchPolicy`
// along with core macOS helper utilities (`TavixCore`).
// The retired standalone SwiftUI shell is archived at tag `archive/macos-swiftui-2026-11-28`.
let package = Package(
    name: "VixiMacHelper",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "TavixCore", targets: ["TavixCore"]),
        .library(name: "VixiLaunchPolicy", targets: ["VixiLaunchPolicy"]),
        .executable(name: "VixiHelper", targets: ["VixiHelper"]),
    ],
    targets: [
        .target(name: "TavixCore", swiftSettings: [.swiftLanguageMode(.v5)]),
        .target(name: "VixiLaunchPolicy", swiftSettings: [.swiftLanguageMode(.v5)]),
        .executableTarget(name: "VixiHelper", dependencies: ["VixiLaunchPolicy"], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "TavixCoreTests", dependencies: ["TavixCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "VixiLaunchPolicyTests", dependencies: ["VixiLaunchPolicy"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
