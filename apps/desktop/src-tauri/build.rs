fn main() {
    // The channel (cloud + update feed) is baked with option_env!: a cached target dir must rebuild when it changes.
    println!("cargo:rerun-if-env-changed=TAVIX_ENV");
    #[cfg(target_os = "macos")]
    swift_rs::SwiftLinker::new("14.0").with_package("VixiApprover", "swift/VixiApprover").link();
    // Swift 6.4+ (swift-build backend) puts products in <scratch>/out/Products/Release instead of <scratch>/<triple>/release,
    // which swift-rs 1.0.9 does not search: add that folder too (harmless when it does not exist). Debug builds (cargo
    // build / cargo test) land in out/Products/Debug, so both are searched.
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::env::var("OUT_DIR") {
        for cfg in ["Release", "Debug"] {
            println!("cargo:rustc-link-search=native={out}/swift-rs/VixiApprover/out/Products/{cfg}");
        }
    }
    placeholder_sidecar();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("failed to run tauri-build");
}

/// First line of the stand-in sidecar written below; a release build refuses to bundle a file that starts with it.
const PLACEHOLDER_MARK: &str = "#!/bin/sh\n# vixi-node placeholder (build.rs)";

/// tauri-build requires `binaries/vixi-node-<target>` (externalBin), which only the release scripts build (15 MB, PyInstaller).
/// A debug build (`cargo test`, `cargo build` in a fresh worktree) gets a stand-in that says so and exits 1, so the Rust tests
/// run without the real node. A release build never gets one, and fails if a stand-in from a debug build is still there.
fn placeholder_sidecar() {
    let (Ok(target), Ok(profile)) = (std::env::var("TARGET"), std::env::var("PROFILE")) else { return };
    let ext = if target.contains("windows") { ".exe" } else { "" };
    let path = std::path::PathBuf::from(format!("binaries/vixi-node-{target}{ext}"));
    println!("cargo:rerun-if-changed={}", path.display());
    // Only the first bytes are read: the real sidecar is ~15 MB.
    let is_placeholder = |p: &std::path::Path| {
        use std::io::Read;
        let mut head = vec![0u8; PLACEHOLDER_MARK.len()];
        std::fs::File::open(p).and_then(|mut f| f.read_exact(&mut head)).is_ok() && head == PLACEHOLDER_MARK.as_bytes()
    };
    if profile == "release" {
        if is_placeholder(&path) {
            panic!("{} is the debug-build placeholder, not the node: build it first (scripts/build-mac-release.sh / scripts/linux/Dockerfile)", path.display());
        }
        return;
    }
    if path.exists() {
        return;
    }
    let body = format!("{PLACEHOLDER_MARK}\necho 'vixi-node placeholder: this debug build has no node sidecar (run scripts/build-mac-release.sh for the real one)' >&2\nexit 1\n");
    let _ = std::fs::create_dir_all("binaries");
    if std::fs::write(&path, body).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
        }
        println!("cargo:warning=no {}: wrote a placeholder (debug build only)", path.display());
    }
}

/// Every command the UI may call. Each one is allowed per window in capabilities/*.json (no window gets a command it
/// does not need: the quick-ask and approval windows cannot read secrets, files or the node).
const COMMANDS: &[&str] = &[
    "app_info", "server_discover", "server_choose", "window_ready", "open_chat_window", "window_set_chat", "window_set_sidebar", "chat_windows", "windows_reopen", "session_state", "secret_get", "secret_set", "secret_delete", "pick_files", "read_picked", "open_external", "save_file_target", "save_file", "local_login", "notify", "automation_result", "copy_text", "native_approve",
    "computer_state", "computer_set_app", "computer_allow_all", "computer_set_folder", "computer_add_folder", "computer_remove_folder",
    "computer_set_approval", "computer_full_access_get", "computer_full_access_set", "computer_set_browser", "runner_status", "runner_set", "runner_set_preferred", "coding_keys", "coding_key_set", "coding_key_clear", "coding_key_check", "factory_bridge", "computer_request_access", "computer_stop", "computer_resume", "approver_enroll", "pair_start", "pair_cancel", "pair_status", "remove_computer",
    "node_control", "autostart_get", "autostart_set", "update_check", "update_install", "open_logs",
    "quickask_submit", "quickask_hide", "approval_current", "approval_decide", "set_tray_next",
];
