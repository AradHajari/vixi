//! Commands the UI can call (the rest live next to their feature: secrets, files, computer, approvals). Which window may call
//! which is decided in capabilities/*.json; the quick-ask and approval windows get only their own two.

use crate::state::{state, AppState};
use crate::supervisor::{node_command, sidecar_path};
use crate::windows;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_updater::UpdaterExt;

type R<T> = Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    env: &'static str,
    api_url: String,
    edge_url: String,
    web_url: String,
    /// The chosen self-hosted server (none: the build's own cloud), and whether it can be changed here.
    server: Option<crate::server::ServerChoice>,
    server_switch: bool,
    os: &'static str,
    device_name: String,
    tray: bool,
    updates_configured: bool,
    node_bundled: bool,
    native_approval: bool,
    log_dir: String,
}

pub fn os_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(), // the bundle version (tauri.conf or Cargo.toml), the one the updater compares
        env: state.env.name,
        api_url: state.env.api_url.as_str().trim_end_matches('/').to_owned(),
        edge_url: state.env.edge_url.as_str().trim_end_matches('/').to_owned(),
        web_url: state.env.web_url.as_str().trim_end_matches('/').to_owned(),
        server: state.server.clone(),
        server_switch: !crate::env::Env::overridden(),
        os: os_name(),
        device_name: crate::pairing::computer_name(),
        tray: state.tray_ok.load(std::sync::atomic::Ordering::SeqCst),
        updates_configured: update_config().is_some(),
        node_bundled: sidecar_path().is_some_and(|p| p.is_file()),
        native_approval: crate::presence::available(),
        log_dir: state.log_dir.to_string_lossy().into_owned(),
    }
}

/// The UI has registered its listeners: deliver what arrived while it was loading (a Quick Ask from a cold start, a link).
#[tauri::command]
pub fn window_ready(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, AppState>) {
    // Only the main window drains what was queued for it; a chat window just gets the current node status.
    if window.label() == windows::MAIN {
        state.main_ready.store(true, std::sync::atomic::Ordering::SeqCst);
        let queued: Vec<_> = std::mem::take(&mut *state.pending.lock().unwrap_or_else(|e| e.into_inner()));
        for (ev, p) in queued {
            let _ = app.emit_to(windows::MAIN, &ev, p);
        }
    }
    let snap = state.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let _ = app.emit_to(window.label(), "node-status", snap);
}

/// "Open in New Window" / File > New Window: a window on `chat_id` (and helper `run:member`), or the one that already shows it.
#[tauri::command]
pub fn open_chat_window(app: AppHandle, window: tauri::WebviewWindow, chat_id: Option<String>, helper: Option<String>) -> R<String> {
    windows::open_chat(&app, chat_id.filter(|c| !c.is_empty() && c.len() < 200), helper.filter(|h| h.len() < 200), Some(window.label()))
}

/// A window says which chat it shows (and the title to put on it). Some(label) = another window has that chat.
#[tauri::command]
pub fn window_set_chat(app: AppHandle, window: tauri::WebviewWindow, chat_id: Option<String>, helper: Option<String>, title: Option<String>) -> R<Option<String>> {
    windows::report_chat(&app, &window, chat_id.filter(|c| !c.is_empty() && c.len() < 200), helper.filter(|h| h.len() < 200), title)
}

#[tauri::command]
pub fn window_set_sidebar(app: AppHandle, window: tauri::WebviewWindow, open: bool) {
    windows::report_sidebar(&app, window.label(), open);
}

/// Which chats are open in which windows right now.
#[tauri::command]
pub fn chat_windows() -> Vec<windows::OpenChat> {
    windows::open_chats()
}

/// "Reopen windows at launch" (Settings).
#[tauri::command]
pub fn windows_reopen(app: AppHandle, on: Option<bool>) -> bool {
    if let Some(on) = on {
        windows::set_reopen(&app, on);
    }
    windows::reopen_on()
}

/// `<app data>/signed-out`: the app on this machine was signed out (item 75). Present = the node is held until the next sign-in.
/// A marker for the signed-OUT state, not the signed-in one: the window (and so the UI that reports the session) is only built
/// when shown, so a launch at login never hears from the UI, and an app upgraded from a build without the marker must keep its
/// paired node running after a reboot. No marker = never seen signed out = the node may run (an unpaired one is held anyway).
pub fn signed_out_marker(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("signed-out")
}

/// The UI's sign-in state (host-tauri.ts, from the token store): signed out stops the node and holds it until the next sign-in.
/// Kept in a marker file, so a launch at login (no window, no UI yet) knows it before the UI loads.
#[tauri::command]
pub fn session_state(app: AppHandle, state: State<'_, AppState>, signed_in: bool) {
    if let Ok(dir) = app.path().app_data_dir() {
        let marker = signed_out_marker(&dir);
        if signed_in {
            let _ = std::fs::remove_file(&marker);
        } else {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(&marker, b"1\n");
        }
    }
    if !signed_in {
        // Told first: a turn the stop cuts off says "you signed out", not "Vixi restarted while working".
        crate::supervisor::note_stop_reason(&state.api.home, crate::supervisor::StopReason::SignedOut);
    }
    state.sup.session(signed_in);
}

#[tauri::command]
pub fn node_control(state: State<'_, AppState>, action: String) -> R<()> {
    match action.as_str() {
        "start" => state.sup.start(),
        "stop" => state.sup.stop(),
        "restart" => state.sup.restart(),
        _ => return Err("unknown action".into()),
    }
    Ok(())
}

#[tauri::command]
pub fn pair_start(app: AppHandle) -> R<()> {
    crate::pairing::start(&app)
}

#[tauri::command]
pub fn pair_cancel(app: AppHandle) {
    crate::pairing::cancel(&app)
}

/// Where the pairing is right now (the same payload as the `pairing` event), for a UI that missed an event or was reloaded.
#[tauri::command]
pub fn pair_status(app: AppHandle) -> crate::pairing::Status {
    crate::pairing::status(&app)
}

/// Remove this computer from the account (`vixi-node logout`) and stop the helper. Returns the message key of a toast to show when the
/// server could not be reached (the node signed out locally and exits with 4), otherwise nothing.
/// Asks first (a native Sign out / Cancel dialog): one stray click or Enter must not unpair the computer. Cancel changes nothing.
#[tauri::command]
pub async fn remove_computer(app: AppHandle, state: State<'_, AppState>) -> R<Option<&'static str>> {
    if !confirm_sign_out(app).await {
        return Ok(None);
    }
    crate::supervisor::note_stop_reason(&state.api.home, crate::supervisor::StopReason::SignedOut);
    state.sup.stop();
    // The person removed this computer: it is never connected again without an explicit click.
    state.api.mark_setup_done();
    let home = state.api.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bin = sidecar_path().filter(|b| b.is_file()).ok_or("The Vixi AI helper is missing from this installation.")?;
        let out = node_command(&bin, &home).arg("logout").stderr(std::process::Stdio::null()).output().map_err(|e| e.kind().to_string())?;
        Ok(sign_out_toast(out.status.code()))
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn confirm_sign_out(app: AppHandle) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message("Vixi will no longer be able to use this computer until you connect it again.")
            .title("Sign out this computer?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Sign out".into(), "Cancel".into()))
            .blocking_show()
    })
    .await
    .unwrap_or(false)
}

/// Exit code 4 of `vixi-node logout`: signed out here, but Vixi could not be reached to remove the computer from the account.
fn sign_out_toast(code: Option<i32>) -> Option<&'static str> {
    (code == Some(4)).then_some("devices.signOutPartial")
}

/// Async on purpose: after a launch-at-login start (--minimized) the main window does not exist yet and submitting builds it.
/// A sync command runs on the main thread, and building a webview window there deadlocks on Windows (Not Responding, the
/// question lost). An async command runs off the main thread, where the build is handed to the event loop.
#[tauri::command]
pub async fn quickask_submit(app: AppHandle, text: String) -> R<()> {
    let t: String = text.trim().chars().take(4000).collect();
    if t.is_empty() {
        return Ok(());
    }
    windows::quick_ask_submit(&app, &t);
    Ok(())
}

#[tauri::command]
pub fn quickask_hide(app: AppHandle) {
    windows::hide_quickask(&app);
}

/// A system notification (the page asks through Host.notify). Title and body are capped; nothing is clickable.
#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: Option<String>, chat_id: Option<String>) -> R<()> {
    use tauri_plugin_notification::NotificationExt;
    // Every window runs its own notifier: one event must give one notification, and a chat that is in the focused window needs none.
    if notice_is_duplicate(&title, body.as_deref()) {
        return Ok(());
    }
    if let (Some(c), Some(f)) = (chat_id.as_deref(), windows::focused_chat(&app)) {
        if crate::chatwin::root_of(&f) == c {
            return Ok(());
        }
    }
    let mut n = app.notification().builder().title(title.chars().take(120).collect::<String>());
    if let Some(b) = body {
        n = n.body(b.chars().take(400).collect::<String>());
    }
    n.show().map_err(|e| e.to_string())
}

/// The same notification text within a few seconds is the same event seen by another window.
pub fn notice_is_duplicate(title: &str, body: Option<&str>) -> bool {
    static RECENT: std::sync::Mutex<Vec<(std::time::Instant, String)>> = std::sync::Mutex::new(Vec::new());
    let key = format!("{title}\u{1}{}", body.unwrap_or(""));
    let mut r = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    r.retain(|(t, _)| t.elapsed() < std::time::Duration::from_secs(5));
    if r.iter().any(|(_, k)| *k == key) {
        return true;
    }
    r.push((std::time::Instant::now(), key));
    false
}

/// Host.share without a system share sheet: put the text on the clipboard.
#[tauri::command]
pub fn copy_text(app: AppHandle, text: String) -> R<()> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().write_text(text.chars().take(20_000).collect::<String>()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_logs(app: AppHandle) {
    crate::tray::on_menu(&app, "logs");
}

#[tauri::command]
pub fn autostart_get(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn autostart_set(app: AppHandle, enabled: bool) -> R<()> {
    if enabled {
        enable_autostart(&app)
    } else {
        app.autolaunch().disable().map_err(|e| e.to_string())
    }
}

/// Turn launch at login on. On Windows the plugin writes the Run value with the exe path unquoted (`C:\Users\…\Vixi AI\vixi-ai.exe
/// --minimized`, the classic unquoted-path pattern), so it is rewritten quoted right after.
pub fn enable_autostart(app: &AppHandle) -> R<()> {
    app.autolaunch().enable().map_err(|e| e.to_string())?;
    quote_autostart(app);
    Ok(())
}

/// The Run value for launch at login: the executable quoted, then the arguments.
pub fn run_value(exe: &str, args: &[&str]) -> String {
    let mut v = format!("\"{}\"", exe.trim_matches('"'));
    for a in args {
        v.push(' ');
        v.push_str(a);
    }
    v
}

/// Rewrite an existing HKCU Run value quoted (also run at start, which fixes installs that enabled it before this change).
pub fn quote_autostart(app: &AppHandle) {
    #[cfg(windows)]
    {
        const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
        let name = app.package_info().name.clone();
        let Ok(exe) = std::env::current_exe() else { return };
        let want = run_value(&exe.display().to_string(), &["--minimized"]);
        let Ok(key) = windows_registry::CURRENT_USER.open(RUN) else { return };
        match key.get_string(&name) {
            Ok(cur) if cur != want => {
                if let Err(e) = windows_registry::CURRENT_USER.create(RUN).and_then(|k| k.set_string(&name, &want)) {
                    log::info!("launch at login: cannot quote the Run value: {e}");
                }
            }
            _ => {}
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

/// A newer version, downloaded and signature-checked, waiting for "Restart to update".
pub struct PendingUpdate {
    pub update: tauri_plugin_updater::Update,
    pub bytes: Vec<u8>,
}

/// Each channel's updater public key (minisign, as Tauri wants it). Derived from the live-update keys by
/// scripts/release/updater-keys.mjs; the private half never leaves the release machine.
const UPDATER_KEYS: &str = include_str!("../updater-keys.json");
/// The feeds scripts/publish-desktop.mjs writes: `<base>/<channel>/latest-<os>-<arch>.json`.
pub const FEED_BASE: &str = "https://tavix.dev/files/desktop";

/// The channel this binary updates from: the TAVIX_ENV it was built with (production when unset). Pointing a production app
/// at the staging cloud at run time does not move it to staging builds. A `local` build (the dev stack) has no feed: there is
/// no local key in updater-keys.json, so `release_feed` gives nothing and updates stay off.
pub fn build_channel() -> &'static str {
    match option_env!("TAVIX_ENV") {
        Some(e) if e.eq_ignore_ascii_case("staging") => "staging",
        Some(e) if e.eq_ignore_ascii_case("local") => "local",
        _ => "production",
    }
}

/// The `{{target}}` name tauri-plugin-updater uses for this OS.
pub fn updater_os() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "windows",
        _ => "linux",
    }
}

/// A channel's feed for one platform, with that channel's public key.
pub fn release_feed(channel: &str, os: &str, arch: &str) -> Option<(url::Url, String)> {
    let keys: serde_json::Value = serde_json::from_str(UPDATER_KEYS).ok()?;
    let key = keys.get(channel)?.as_str().filter(|k| !k.is_empty())?.to_owned();
    let url = url::Url::parse(&format!("{FEED_BASE}/{channel}/latest-{os}-{arch}.json")).ok()?;
    Some((url, key))
}

/// Where this build looks for updates. A release build: its channel's feed on tavix.dev (QA-006: until then no installed app
/// had a feed). A build may name its own feed instead with VIXI_UPDATER_ENDPOINT + VIXI_UPDATER_PUBKEY at build time (the local
/// test feed, scripts/update-test.sh). Debug builds have none otherwise.
pub fn update_config() -> Option<(url::Url, String)> {
    if let (Some(key), Some(ep)) = (option_env!("VIXI_UPDATER_PUBKEY").filter(|k| !k.is_empty()), option_env!("VIXI_UPDATER_ENDPOINT")) {
        return url::Url::parse(ep).ok().filter(endpoint_allowed).map(|u| (u, key.to_owned()));
    }
    if cfg!(debug_assertions) {
        return None;
    }
    release_feed(build_channel(), updater_os(), std::env::consts::ARCH)
}

/// https only. Debug builds also take a loopback http feed (a local test feed; the plugin additionally needs
/// `plugins.updater.dangerousInsecureTransportProtocol` in the build config, which release configs never set).
pub fn endpoint_allowed(u: &url::Url) -> bool {
    u.scheme() == "https" || (cfg!(debug_assertions) && u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
}

fn updater(app: &AppHandle) -> R<tauri_plugin_updater::Updater> {
    let (ep, key) = update_config().ok_or("Updates are not set up in this build.")?;
    // Windows: the installer replaces files the node holds open (node\python.exe), so stop it before the installer starts.
    let h = app.clone();
    app.updater_builder()
        .pubkey(key)
        .on_before_exit(move || crate::quit_for_restart(&h, crate::supervisor::StopReason::AppRestarted))
        .endpoints(vec![ep])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}

/// Checks the feed and, when it has a newer version, downloads it quietly (the plugin checks the signature and that the signed
/// version is the announced one) and keeps it, so "Restart to update" installs at once. None: this is the latest version.
pub async fn prepare_update(app: &AppHandle) -> R<Option<UpdateInfo>> {
    let st = state(app);
    let _one = st.update_lock.lock().await;
    let Some(found) = updater(app)?.check().await.map_err(|e| e.to_string())? else {
        *st.update.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return Ok(None);
    };
    let info = UpdateInfo { version: found.version.clone(), notes: found.body.clone() };
    let ready = st.update.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|p| p.update.version == found.version);
    if !ready {
        let bytes = found.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
        *st.update.lock().unwrap_or_else(|e| e.into_inner()) = Some(PendingUpdate { update: found, bytes });
    }
    Ok(Some(info))
}

/// Settings → "Check for updates": check, download, and tell the window (the "Restart to update" notice).
#[tauri::command]
pub async fn update_check(app: AppHandle) -> R<Option<UpdateInfo>> {
    let found = prepare_update(&app).await?;
    if let Some(u) = &found {
        windows::emit_main(&app, "update-available", serde_json::json!(u.version));
    }
    Ok(found)
}

/// Install the downloaded update (verified again by the plugin) and restart into it. On Windows the installer takes over and exits the app.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> R<()> {
    let ready = state(&app).update.lock().unwrap_or_else(|e| e.into_inner()).take();
    let p = match ready {
        Some(p) => p,
        None => {
            prepare_update(&app).await?.ok_or("Vixi AI is up to date.")?;
            state(&app).update.lock().unwrap_or_else(|e| e.into_inner()).take().ok_or("No update is ready.")?
        }
    };
    if let Err(e) = p.update.install(&p.bytes) {
        *state(&app).update.lock().unwrap_or_else(|e| e.into_inner()) = Some(p);
        return Err(e.to_string());
    }
    crate::quit_for_restart(&app, crate::supervisor::StopReason::AppRestarted);
    app.restart()
}

#[cfg(test)]
mod tests {
    #[test]
    fn quick_ask_submit_is_async_so_it_never_builds_the_main_window_on_the_main_thread() {
        // Regression (Windows, launch at login): a sync quickask_submit built the main window on the main thread and hung.
        let src = include_str!("cmds.rs");
        assert!(src.contains(concat!("pub async fn ", "quickask_submit(")), "quickask_submit must stay an async command");
        assert!(!src.contains(concat!("pub fn ", "quickask_submit(")));
    }

    #[test]
    fn the_run_value_quotes_the_executable() {
        assert_eq!(
            super::run_value(r"C:\Users\vixi\AppData\Local\Vixi AI\vixi-ai.exe", &["--minimized"]),
            r#""C:\Users\vixi\AppData\Local\Vixi AI\vixi-ai.exe" --minimized"#
        );
        assert_eq!(super::run_value(r#""C:\a b\x.exe""#, &[]), r#""C:\a b\x.exe""#);
    }

    #[test]
    fn a_partial_sign_out_gets_its_own_toast() {
        assert_eq!(super::sign_out_toast(Some(4)), Some("devices.signOutPartial"));
        assert_eq!(super::sign_out_toast(Some(0)), None);
    }

    use super::*;

    #[test]
    fn os_names_are_the_three_the_ui_knows() {
        assert!(["macos", "windows", "linux"].contains(&os_name()));
    }

    #[test]
    fn only_https_feeds_in_release_loopback_http_in_debug() {
        let u = |s: &str| url::Url::parse(s).unwrap();
        assert!(endpoint_allowed(&u("https://updates.example.com/latest.json")));
        assert!(!endpoint_allowed(&u("http://updates.example.com/latest.json")));
        assert_eq!(endpoint_allowed(&u("http://127.0.0.1:8765/latest.json")), cfg!(debug_assertions));
    }

    #[test]
    fn updates_are_off_without_a_build_time_key_and_https_endpoint() {
        // A debug build with neither build-time variable has no feed; a release build falls back to its channel's feed on tavix.dev.
        if option_env!("VIXI_UPDATER_PUBKEY").is_some() || option_env!("VIXI_UPDATER_ENDPOINT").is_some() {
            return;
        }
        if cfg!(debug_assertions) {
            assert!(update_config().is_none());
        } else {
            let (u, k) = update_config().expect("release builds default to the channel feed");
            assert_eq!(Some((u, k)), release_feed(build_channel(), updater_os(), std::env::consts::ARCH));
        }
    }

    #[test]
    fn release_feeds_are_per_channel_and_platform_on_tavix_dev() {
        let (u, k) = release_feed("production", "darwin", "aarch64").unwrap();
        assert_eq!(u.as_str(), "https://tavix.dev/files/desktop/production/latest-darwin-aarch64.json");
        let (s, ks) = release_feed("staging", "windows", "x86_64").unwrap();
        assert_eq!(s.as_str(), "https://tavix.dev/files/desktop/staging/latest-windows-x86_64.json");
        assert_ne!(k, ks, "staging and production are signed with different keys");
        assert!(release_feed("dev", "linux", "x86_64").is_none());
        assert!(release_feed("local", "darwin", "aarch64").is_none(), "a local build never has an update feed");
        assert!(endpoint_allowed(&u));
        assert_eq!(updater_os(), match std::env::consts::OS { "macos" => "darwin", "windows" => "windows", _ => "linux" });
    }

    /// The committed keys are minisign public keys the plugin accepts, and a signature made by scripts/release/updater-lib.mjs
    /// (fixture: throwaway key, seed 0x01 x 32) verifies with the same library tauri-plugin-updater uses, prehashed, with the version.
    #[test]
    fn committed_keys_and_publish_signatures_are_what_the_plugin_verifies() {
        use base64::Engine as _;
        let b64 = |s: &str| String::from_utf8(base64::engine::general_purpose::STANDARD.decode(s).unwrap()).unwrap();
        let keys: serde_json::Value = serde_json::from_str(UPDATER_KEYS).unwrap();
        for ch in ["staging", "production"] {
            minisign_verify::PublicKey::decode(&b64(keys[ch].as_str().unwrap())).expect("valid minisign key");
        }
        let fx: serde_json::Value = serde_json::from_str(include_str!("../fixtures/updater-signature.json")).unwrap();
        let pk = minisign_verify::PublicKey::decode(&b64(fx["pubkey"].as_str().unwrap())).unwrap();
        let sig = minisign_verify::Signature::decode(&b64(fx["signature"].as_str().unwrap())).unwrap();
        let data = fx["data"].as_str().unwrap().as_bytes();
        pk.verify(data, &sig, false).expect("prehashed signature verifies without legacy mode");
        assert!(sig.trusted_comment().split('\t').any(|f| f == format!("version:{}", fx["version"].as_str().unwrap())));
        assert!(pk.verify(b"tampered", &sig, true).is_err());
    }
}

/// macOS: ask for Accessibility / Screen Recording / Automation → Safari (pane "automation") as "Vixi AI Computer Use" (the helper app), then open the right Settings page.
/// Other systems have nothing to grant here: Windows needs none, Linux's accessibility switch lives in the node's own flow.
#[tauri::command]
pub fn computer_request_access(pane: Option<String>) -> R<()> {
    #[cfg(target_os = "macos")]
    {
        if pane.as_deref() == Some("automation") {
            crate::helper_mac::request_safari_automation();
            return Ok(());
        }
        // Through LaunchServices, never as our child: a child is attributed to Vixi AI, so macOS would ask for (and list) "Vixi AI"
        // instead of "Vixi AI Computer Use", the identity the node and the driver really run under.
        let app = crate::helper_mac::helper_app();
        if crate::helper_mac::helper_launcher().is_file() {
            std::process::Command::new("/usr/bin/open")
                .args(["-n", "-g", "-a"]).arg(&app).args(["--args", "--request-access"])
                .spawn().map_err(|e| e.kind().to_string())?;
        }
        let pane = match pane.as_deref() {
            Some("screen") => "Privacy_ScreenCapture",
            _ => "Privacy_Accessibility",
        };
        std::process::Command::new("/usr/bin/open")
            .arg(format!("x-apple.systempreferences:com.apple.preference.security?{pane}"))
            .spawn()
            .map_err(|e| e.kind().to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = pane;
    Ok(())
}
