//! Vixi AI for macOS, Windows and Linux: a Tauri 2 shell around the bundled `@vixi/ui` app and the `vixi-node` sidecar.

pub mod approvals;
pub mod automation;
pub mod approver;
pub mod chatwin;
pub mod cmds;
pub mod computer;
pub mod env;
pub mod files;
pub mod localcli;
#[cfg(target_os = "macos")]
pub mod helper_mac;
pub mod nav;
pub mod nodeapi;
pub mod pairing;
pub mod poller;
pub mod presence;
pub mod secrets;
pub mod server;
pub mod state;
pub mod supervisor;
pub mod tray;
pub mod windows;

use state::{state, AppState, Snapshot};
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use supervisor::{Config, SupState, Supervisor};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

/// Act on a `tavix://` / `vixi://` link (from the OS, a second launch, or a click inside the web app). The webview decides what
/// it means (a screen to open, or the sign-in return that Host.authSession is waiting for).
pub fn handle_deep_link(app: &AppHandle, raw: &str) {
    match nav::accept_deep_link(raw) {
        Some(link) => {
            windows::show_main(app);
            windows::emit_main(app, "deep-link", serde_json::Value::String(link));
        }
        None => log::warn!("ignored an unknown deep link"),
    }
}

/// Stop the helper (waiting for it) and exit.
pub fn quit(app: &AppHandle) {
    windows::QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    quit_for_restart(app, supervisor::StopReason::AppQuit);
    app.exit(0);
}

/// `reason`: why the node stops (told to the agent first, so a turn it cuts off says so): quitting, or an update restart.
pub fn quit_for_restart(app: &AppHandle, reason: supervisor::StopReason) {
    let st = state(app);
    supervisor::note_stop_reason(&st.api.home, reason);
    pairing::cancel_now(&st);
    st.sup.quit();
    let t = std::time::Instant::now();
    while st.sup.state() != SupState::Stopped && t.elapsed() < Duration::from_secs(6) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, label: &str, key: Option<&str>| MenuItem::with_id(app, id, label, true, key);
    let vixi = Submenu::with_items(
        app,
        windows::TITLE,
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Vixi AI"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("settings", "Settings…", Some("CmdOrCtrl+,"))?,
            &item("update", "Check for updates", None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Quit Vixi AI", Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[&item("newwindow", "New Window", Some("CmdOrCtrl+N"))?, &item("newchat", "New chat", Some("CmdOrCtrl+Shift+O"))?, &item("quickask", "Quick Ask", None)?, &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::close_window(app, None)?],
    )?;
    // Without an Edit menu macOS gives the web view no Copy / Paste / Select all shortcuts.
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let go = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &item("go-chat", "Chat", Some("CmdOrCtrl+1"))?,
            &item("go-connections", "Connections", Some("CmdOrCtrl+2"))?,
            &item("go-payments", "Payments", Some("CmdOrCtrl+3"))?,
            &item("go-devices", "Devices", Some("CmdOrCtrl+4"))?,
            &item("go-settings", "Settings", Some("CmdOrCtrl+5"))?,
        ],
    )?;
    let view = Submenu::with_items(app, "View", true, &[&item("reload", "Reload", Some("CmdOrCtrl+R"))?, &PredefinedMenuItem::fullscreen(app, None)?])?;
    // macOS fills this menu with the open windows (by title) below the fixed items.
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, Some("Zoom"))?, &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::bring_all_to_front(app, None)?, &PredefinedMenuItem::separator(app)?, &item("open", "Show Vixi AI", None)?])?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp()?;
    let help = Submenu::with_items(app, "Help", true, &[&item("logs", "Open the log folder", None)?])?;
    Menu::with_items(app, &[&vixi, &file, &edit, &go, &view, &window, &help])
}

/// How often a running app looks for a new version (also once shortly after launch).
const UPDATE_EVERY: Duration = Duration::from_secs(4 * 3600);

/// Quiet updates: shortly after launch and then every few hours, check the feed and download a newer version in the background;
/// once it is ready, the window shows "Restart to update" and the system gets one notification per version.
fn background_update_check(app: AppHandle) {
    if cmds::update_config().is_none() {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(45));
        let mut told: Option<String> = None;
        loop {
            match tauri::async_runtime::block_on(cmds::prepare_update(&app)) {
                Ok(Some(u)) => {
                    if told.as_deref() != Some(u.version.as_str()) {
                        let _ = app.notification().builder().title("A Vixi AI update is ready").body(format!("Restart Vixi AI to use version {}.", u.version)).show();
                        told = Some(u.version.clone());
                    }
                    windows::emit_main(&app, "update-available", serde_json::json!(u.version));
                }
                Ok(None) => {}
                Err(e) => log::info!("update check failed: {e}"),
            }
            std::thread::sleep(UPDATE_EVERY);
        }
    });
}

/// This app's version (the bundle version the updater compares), set once at start. The node gets it as VIXI_APP_VERSION and
/// reports it, so Devices can tell a self-updating install from an old one that must be reinstalled.
static APP_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub fn app_version() -> Option<&'static str> {
    APP_VERSION.get().map(String::as_str)
}

/// Default global shortcuts: Quick Ask and "bring Vixi AI forward". macOS keeps the Swift app's ⌥Space and ⌃⌥Space; elsewhere Alt+Space
/// belongs to the window menu, so Ctrl+Alt+Space asks and Ctrl+Alt+Shift+Space opens. `VIXI_QUICK_ASK_HOTKEY` overrides the first.
pub fn default_hotkeys() -> (String, String) {
    let ask = std::env::var("VIXI_QUICK_ASK_HOTKEY").ok().filter(|s| s.parse::<Shortcut>().is_ok());
    if cfg!(target_os = "macos") {
        (ask.unwrap_or_else(|| "Alt+Space".into()), "Control+Alt+Space".into())
    } else {
        (ask.unwrap_or_else(|| "Control+Alt+Space".into()), "Control+Alt+Shift+Space".into())
    }
}

fn register_hotkeys(app: &AppHandle) {
    let (ask, open) = default_hotkeys();
    let (ask_s, open_s): (Option<Shortcut>, Option<Shortcut>) = (ask.parse().ok(), open.parse().ok());
    for (name, s) in [("Quick Ask", ask_s), ("open", open_s)] {
        match s {
            Some(s) => {
                if let Err(e) = app.global_shortcut().register(s) {
                    log::warn!("could not register the {name} shortcut: {e}");
                }
            }
            None => log::warn!("bad {name} shortcut"),
        }
    }
}

pub fn run() {
    let minimized = std::env::args().any(|a| a == "--minimized");
    let mut ctx = tauri::generate_context!();
    let (env, server) = server::resolve(&ctx.config().identifier);
    if let Some(s) = &server {
        s.allow_in_csp(ctx.config_mut());
    }
    let _ = APP_VERSION.set(ctx.package_info().version.to_string());
    let (ask_key, open_key) = default_hotkeys();
    let (ask_sc, open_sc): (Option<Shortcut>, Option<Shortcut>) = (ask_key.parse().ok(), open_key.parse().ok());

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // tavix:// and vixi:// links in argv are forwarded to the deep-link plugin by the single-instance `deep-link` feature.
            windows::show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if Some(*shortcut) == ask_sc {
                        windows::toggle_quickask(app);
                    } else if Some(*shortcut) == open_sc {
                        windows::show_main(app);
                    }
                })
                .build(),
        )
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: Some("vixi".into()) }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                ])
                .max_file_size(2_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::default().with_denylist(&[windows::QUICKASK, windows::APPROVAL]).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_plugin_macos_permissions::init());
    }

    builder
        .invoke_handler(tauri::generate_handler![
            cmds::app_info,
            server::server_discover,
            server::server_choose,
            cmds::window_ready,
            cmds::open_chat_window,
            cmds::window_set_chat,
            cmds::window_set_sidebar,
            cmds::chat_windows,
            cmds::windows_reopen,
            cmds::session_state,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            files::pick_files,
            files::read_picked,
            files::open_external,
            files::save_file_target,
            files::save_file,
            localcli::local_login,
            cmds::notify,
            automation::automation_result,
            cmds::copy_text,
            approvals::native_approve,
            computer::computer_state,
            computer::computer_set_app,
            computer::computer_allow_all,
            computer::computer_set_folder,
            computer::computer_add_folder,
            computer::computer_remove_folder,
            computer::computer_set_approval,
            computer::computer_full_access_get,
            computer::computer_full_access_set,
            computer::computer_set_browser,
            computer::runner_status,
            computer::runner_set,
            computer::runner_set_preferred,
            computer::coding_keys,
            computer::coding_key_set,
            computer::coding_key_clear,
            computer::coding_key_check,
            computer::factory_bridge,
            computer::computer_stop,
            computer::computer_resume,
            computer::approver_enroll,
            cmds::computer_request_access,
            cmds::pair_start,
            cmds::pair_cancel,
            cmds::pair_status,
            cmds::remove_computer,
            cmds::node_control,
            cmds::autostart_get,
            cmds::autostart_set,
            cmds::update_check,
            cmds::update_install,
            cmds::open_logs,
            cmds::quickask_submit,
            cmds::quickask_hide,
            approvals::approval_current,
            approvals::approval_decide,
            tray::set_tray_next,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Some(s) = &server {
                s.allow_http(&handle)?;
            }
            let log_dir = app.path().app_log_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let api = nodeapi::NodeApi::new(nodeapi::default_home()).for_api(env.api_url.as_str());
            let sidecar = supervisor::sidecar_path();

            // macOS: the node runs under the helper app's identity through a LaunchAgent; the supervisor then only watches it.
            // Who owns the node is asked every time it has to come up (supervisor::ExternalOp), not decided once here: a Mac
            // paired (or paired again) after launch gets its agent installed and restarted then.
            #[cfg(target_os = "macos")]
            let external: Option<supervisor::External> = {
                let exe = std::env::current_exe().unwrap_or_default();
                if let (Some(bin), Ok(res)) = (sidecar.as_ref().filter(|b| b.is_file()), app.path().resource_dir()) {
                    let existing = std::fs::read_to_string(helper_mac::agent_plist_path()).ok();
                    if helper_mac::may_manage_agent(&exe, bin, existing.as_deref()) {
                        let _ = helper_mac::sync_helper(&res.join("VixiAIComputerUse.zip"));
                        if let Err(e) = helper_mac::sync_driver(&res.join("CuaDriver.zip"), &api.home) {
                            log::warn!("cua-driver not installed: {e}");
                        }
                    } else {
                        log::info!("not touching the LaunchAgent: this is a dev build or another app owns it");
                    }
                }
                let (bin, home, log_file, api2) = (sidecar.clone(), api.home.clone(), log_dir.join("node.log"), api.clone());
                let f: supervisor::External = Arc::new(move |op: supervisor::ExternalOp| match op {
                    supervisor::ExternalOp::Ensure => match bin.as_ref().filter(|b| b.is_file()) {
                        Some(bin) => helper_mac::own_or_watch(&exe, bin, &home, &log_file, api2.paired()),
                        None => helper_mac::agent_runs_home(&home),
                    },
                    supervisor::ExternalOp::Restart => helper_mac::is_loaded() && helper_mac::restart(),
                    supervisor::ExternalOp::Stop => bin.as_ref().is_some_and(|bin| helper_mac::stop_agent(&exe, bin)),
                });
                Some(f)
            };
            #[cfg(not(target_os = "macos"))]
            let external: Option<supervisor::External> = None;
            let (sup, _thread) = Supervisor::spawn(
                Config { api: api.clone(), bin: sidecar, log_file: log_dir.join("node.log"), external, signed_in: !cmds::signed_out_marker(&data_dir).is_file() },
                Arc::new(|s| log::info!("helper state: {s:?}")),
            );
            // A computer that is already paired (or was removed by the account, or is paired with the other cloud) never
            // auto-connects again: replacing a pairing is the person's click.
            if api.paired() || api.revoked() || api.other_cloud() {
                api.mark_setup_done();
            }
            app.manage(AppState {
                env,
                server,
                api,
                sup,
                log_dir,
                tray_ok: AtomicBool::new(false),
                pairing: Mutex::new(None),
                pairing_cancelled: AtomicBool::new(false),
                pairing_status: Mutex::new(pairing::Status::default()),
                snapshot: Mutex::new(Snapshot::default()),
                picked: Mutex::new(HashSet::new()),
                approval: Mutex::new(approvals::Current::default()),
                signer: presence::default_signer(&data_dir),
                main_ready: AtomicBool::new(false),
                pending: Mutex::new(vec![]),
                update: Mutex::new(None),
                update_lock: tauri::async_runtime::Mutex::new(()),
            });

            app.set_menu(app_menu(&handle)?)?;
            app.on_menu_event(|app, ev| tray::on_menu(app, ev.id().as_ref()));

            let want_tray = std::env::var_os("VIXI_NO_TRAY").is_none();
            let tray_ok = want_tray && tray::create(&handle);
            state(&handle).tray_ok.store(tray_ok, std::sync::atomic::Ordering::SeqCst);

            register_hotkeys(&handle);
            let h2 = handle.clone();
            app.deep_link().on_open_url(move |ev| {
                for u in ev.urls() {
                    handle_deep_link(&h2, u.as_str());
                }
            });
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for u in urls {
                    handle_deep_link(&handle, u.as_str());
                }
            }

            automation::start(handle.clone());
            poller::start(handle.clone());
            background_update_check(handle.clone());
            // Installs that turned launch at login on before the Run value was quoted get it quoted now (Windows only).
            {
                use tauri_plugin_autostart::ManagerExt as _;
                if app.autolaunch().is_enabled().unwrap_or(false) {
                    cmds::quote_autostart(&handle);
                }
            }

            // Started by "launch at login" (--minimized): live in the tray. Without a tray there is nowhere to hide.
            if !minimized || !tray_ok {
                windows::show_main(&handle);
                windows::restore(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label().starts_with(chatwin::SECONDARY_PREFIX) => {
                // A chat window really closes (Cmd+W): its chat is free for another window and it leaves the saved list.
                let _ = api;
                windows::forget(window.app_handle(), window.label());
            }
            WindowEvent::Destroyed if window.label().starts_with(chatwin::SECONDARY_PREFIX) => windows::forget(window.app_handle(), window.label()),
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => windows::note_frame(window.app_handle(), window),
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let tray_ok = window.app_handle().state::<AppState>().tray_ok.load(std::sync::atomic::Ordering::SeqCst);
                if tray_ok || window.label() != windows::MAIN {
                    let _ = window.hide();
                } else {
                    let _ = window.minimize(); // no tray: keep the app (and the helper) reachable from the taskbar
                }
            }
            WindowEvent::Focused(focused) => {
                if window.label() == windows::QUICKASK && !*focused {
                    let _ = window.hide();
                }
                if windows::is_chat_window(window.label()) {
                    let _ = window.app_handle().emit_to(window.label(), "visibility", *focused);
                }
            }
            _ => {}
        })
        .build(ctx)
        .expect("error while building Vixi AI")
        .run(|app, event| match event {
            RunEvent::ExitRequested { api, code, .. } if code.is_none() => api.prevent_exit(),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => windows::show_main(app),
            RunEvent::Exit => {
                if let Some(st) = app.try_state::<AppState>() {
                    pairing::cancel_now(&st);
                    st.sup.quit();
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_hotkeys_parse_and_differ() {
        let (ask, open) = default_hotkeys();
        assert!(ask.parse::<Shortcut>().is_ok(), "{ask}");
        assert!(open.parse::<Shortcut>().is_ok(), "{open}");
        assert_ne!(ask, open);
    }

    /// Every command in generate_handler! must be in build.rs COMMANDS (so its allow-* permission is generated) and allowed
    /// by at least one capability: Tauri refuses any app command without an ACL entry, so a missing one fails every call.
    #[test]
    fn every_handler_command_is_allowed_somewhere() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let lib = std::fs::read_to_string(dir.join("src/lib.rs")).unwrap();
        let build = std::fs::read_to_string(dir.join("build.rs")).unwrap();
        let caps: String = std::fs::read_dir(dir.join("capabilities")).unwrap()
            .map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap()).collect();
        let start = lib.find("generate_handler![").unwrap();
        let body = &lib[start + "generate_handler![".len()..];
        let body = &body[..body.find(']').unwrap()];
        let names: Vec<&str> = body.split(',').map(str::trim).filter(|s| !s.is_empty())
            .map(|s| s.rsplit("::").next().unwrap()).collect();
        assert!(names.len() > 30, "parsed {names:?}");
        for n in names {
            assert!(build.contains(&format!("\"{n}\"")), "{n} is not in build.rs COMMANDS");
            let perm = format!("\"allow-{}\"", n.replace('_', "-"));
            assert!(caps.contains(&perm), "{n} is not allowed by any capability ({perm})");
            assert!(dir.join(format!("permissions/autogenerated/{n}.toml")).is_file(), "no generated permission for {n}");
        }
    }
}
