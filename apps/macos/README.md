# Vixi AI macOS Native Helper (`apps/macos`)

The shipping macOS desktop app is **`apps/desktop`** (Tauri 2 + `@vixi/ui`).
The former standalone SwiftUI UI shell (`Tavix`) has been retired and archived at git tag `archive/macos-swiftui-2026-11-28`.

This Swift package ships the thin macOS-only native privileges layer embedded by `apps/desktop`:

- **`VixiHelper`** (`Sources/VixiHelper`): signed launcher packed into `Vixi AI Computer Use.app` (`scripts/make-helper-app.sh`) so macOS attributes Accessibility, Screen Recording, and Automation (Safari) permissions cleanly to "Vixi AI Computer Use", plus Vision OCR (`--ocr`).
- **`VixiLaunchPolicy`** (`Sources/VixiLaunchPolicy`): code-signature and allowlist enforcement for programs launched by `VixiHelper`.
- **`TavixCore`** (`Sources/TavixCore`): shared helper core utilities (atomic `HelperAppInstaller`, `LocalAPIClient`, `SecureEnclaveSigner`, `LaunchAgent`, `NodeHealth`, `Permissions`).

## Build & Test

```bash
swift build --product VixiHelper
swift test
```

`apps/desktop/scripts/build-mac-release.sh` builds `VixiHelper` in release mode and packs `VixiAIComputerUse.zip` via `apps/macos/scripts/make-helper-app.sh`.
