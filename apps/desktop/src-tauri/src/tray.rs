//! Tray icon with the computer's status (connected, paused, needs approval) and a menu that mirrors the macOS menu bar item.

use crate::state::{state, Snapshot, Tray};
use crate::windows;
use serde_json::json;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

const RESUME_REASON: &str = "Let Vixi control this computer again";

const ID: &str = "vixi-tray";
const BASE_ICON: &[u8] = include_bytes!("../icons/64x64.png");
const TEMPLATE_ICON: &[u8] = include_bytes!("../icons/tray-template@2x.png");

/// The next calendar event the web layer computed (`set_tray_next`): (menu text, join URL). None hides the row.
static NEXT: Mutex<Option<(String, Option<String>)>> = Mutex::new(None);

/// Only web links open from the tray (a meeting URL never runs a custom scheme or a file).
fn safe_join_url(url: Option<String>) -> Option<String> {
    url.map(|u| u.trim().to_string()).filter(|u| u.len() <= 2048 && (u.starts_with("https://") || u.starts_with("http://")))
}

/// "Next: 10:30 Standup · Join" (title capped so the menu stays narrow).
fn next_text(title: &str, join: bool) -> String {
    let t: String = title.trim().chars().take(60).collect();
    if join {
        format!("Next: {t} · Join")
    } else {
        format!("Next: {t}")
    }
}

/// The page tells the tray what is next on the calendar (apps/desktop/src/tray-next.ts). `title` None or empty clears it.
#[tauri::command]
pub fn set_tray_next(app: AppHandle, title: Option<String>, url: Option<String>) {
    let next = title.filter(|t| !t.trim().is_empty()).map(|t| (t, safe_join_url(url)));
    {
        let mut cur = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        if *cur == next {
            return;
        }
        *cur = next;
    }
    let snap = state(&app).snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone();
    refresh(&app, &snap);
}

pub fn label(t: Tray) -> &'static str {
    match t {
        Tray::Connected => "This computer is ready for Vixi",
        Tray::Paused => "Computer control is stopped",
        Tray::NeedsApproval => "Vixi is waiting for your approval",
        Tray::NotConnected => "This computer is not connected",
    }
}

fn dot_color(t: Tray) -> [u8; 3] {
    match t {
        Tray::Connected => [0x2e, 0xbd, 0x59],
        Tray::Paused => [0xef, 0x40, 0x36],
        Tray::NeedsApproval => [0xf5, 0xa6, 0x23],
        Tray::NotConnected => [0x8e, 0x8e, 0x93],
    }
}

/// The app icon with a small status dot in the lower right corner.
pub fn icon_with_dot(base: &Image<'_>, t: Tray) -> Image<'static> {
    let (w, h) = (base.width() as i32, base.height() as i32);
    let mut px = base.rgba().to_vec();
    let r = (w.min(h) as f32 * 0.22).max(3.0);
    let (cx, cy) = (w as f32 - r - 1.0, h as f32 - r - 1.0);
    let c = dot_color(t);
    for y in 0..h {
        for x in 0..w {
            let d = (((x as f32 + 0.5) - cx).powi(2) + ((y as f32 + 0.5) - cy).powi(2)).sqrt();
            let i = ((y * w + x) * 4) as usize;
            if d <= r {
                px[i..i + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
            } else if d <= r + 1.5 {
                px[i..i + 4].copy_from_slice(&[0x0b, 0x0b, 0x10, 255]); // ink ring so the dot reads on any taskbar
            }
        }
    }
    Image::new_owned(px, w as u32, h as u32)
}

fn menu(app: &AppHandle, snap: &Snapshot) -> tauri::Result<Menu<tauri::Wry>> {
    let stopped = snap.tray == Tray::Paused;
    let m = Menu::new(app)?;
    m.append(&MenuItem::with_id(
        app,
        "status",
        label(snap.tray),
        false,
        None::<&str>,
    )?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    m.append(&MenuItem::with_id(
        app,
        "open",
        "Open Vixi AI",
        true,
        None::<&str>,
    )?)?;
    m.append(&MenuItem::with_id(app, "newwindow", "New Window", true, None::<&str>)?)?;
    m.append(&MenuItem::with_id(app, "quickask", "Quick Ask", true, None::<&str>)?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    let next = NEXT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some((title, url)) = next {
        m.append(&MenuItem::with_id(app, "next-event", next_text(&title, url.is_some()), true, None::<&str>)?)?;
    }
    m.append(&MenuItem::with_id(app, "go-calendar", "Open Calendar", true, None::<&str>)?)?;
    m.append(&MenuItem::with_id(app, "go-automations", "Automations", true, None::<&str>)?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    m.append(&MenuItem::with_id(
        app,
        "computer",
        "This computer…",
        true,
        None::<&str>,
    )?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    if stopped {
        m.append(&MenuItem::with_id(
            app,
            "resume",
            "Turn computer control back on",
            true,
            None::<&str>,
        )?)?;
    } else {
        m.append(&MenuItem::with_id(
            app,
            "stop",
            "Emergency stop",
            snap.reachable,
            None::<&str>,
        )?)?;
    }
    #[cfg(target_os = "macos")]
    if let Some((id, text)) = agent_menu_item() {
        m.append(&PredefinedMenuItem::separator(app)?)?;
        m.append(&MenuItem::with_id(app, id, text, true, None::<&str>)?)?;
    }
    m.append(&MenuItem::with_id(
        app,
        "update",
        "Check for updates",
        true,
        None::<&str>,
    )?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    m.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Vixi AI",
        true,
        None::<&str>,
    )?)?;
    Ok(m)
}

/// The opt-in LaunchAgent migration items (macOS). Shown only for an installed app: "take over" while another app (the Swift
/// Mac app) owns the agent, "give back" once this app has taken it over and a saved copy exists. Nothing happens until clicked
/// and confirmed.
#[cfg(target_os = "macos")]
fn agent_menu_item() -> Option<(&'static str, &'static str)> {
    use crate::helper_mac::{agent_owner, agent_plist_path, swift_backup_path, AgentOwner};
    let exe = std::env::current_exe().ok()?;
    let installed = exe.starts_with("/Applications") || exe.starts_with(std::env::var_os("HOME").map(std::path::PathBuf::from)?.join("Applications"));
    if !installed {
        return None;
    }
    let bin = crate::supervisor::sidecar_path().filter(|b| b.is_file())?;
    match agent_owner(&bin, std::fs::read_to_string(agent_plist_path()).ok().as_deref()) {
        AgentOwner::Other => Some(("agent-takeover", "Use this app for the computer helper…")),
        AgentOwner::Us if swift_backup_path().is_file() => Some(("agent-giveback", "Give the computer helper back to the Mac app…")),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn agent_migrate(app: &AppHandle, take: bool) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let h = app.clone();
    std::thread::spawn(move || {
        let (title, body, yes) = if take {
            ("Use this app for the computer helper?", "The Vixi AI Mac app currently runs the helper that lets Vixi work on this computer. This restarts the helper for a moment, and this app then runs it. You can give it back from the same menu.", "Use this app")
        } else {
            ("Give the computer helper back?", "The helper goes back to the Vixi AI Mac app and restarts for a moment.", "Give it back")
        };
        let ok = h.dialog().message(body).title(title).buttons(MessageDialogButtons::OkCancelCustom(yes.into(), "Cancel".into())).blocking_show();
        if !ok {
            return;
        }
        let r = if take {
            let st = state(&h);
            match (std::env::current_exe(), crate::supervisor::sidecar_path()) {
                (Ok(exe), Some(bin)) => crate::helper_mac::take_over_agent(&exe, &bin, &st.api.home, &st.log_dir.join("node.log")),
                _ => Err("This app's helper was not found.".into()),
            }
        } else {
            crate::helper_mac::give_back_agent()
        };
        if let Err(e) = r {
            h.dialog().message(e).title("Vixi AI").blocking_show();
        }
    });
}

/// Run a menu action (tray or window menu bar).
pub fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => windows::show_main(app),
        "computer" | "go-devices" => windows::show_route(app, "devices"),
        "go-chat" | "newchat" => windows::show_route(app, "chat"),
        "go-connections" => windows::show_route(app, "connections"),
        "go-payments" => windows::show_route(app, "payments"),
        "go-settings" | "settings" => windows::show_route(app, "settings"),
        "go-calendar" => windows::show_route(app, "calendar"),
        "go-automations" => windows::show_route(app, "automations"),
        "next-event" => {
            let url = NEXT.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|(_, u)| u.clone());
            match url {
                Some(u) => {
                    if let Err(e) = crate::files::open_url(app, &u) {
                        log::info!("join link not opened: {e}");
                    }
                }
                None => windows::show_route(app, "calendar"),
            }
        }
        "newwindow" => windows::new_window(app),
        "quickask" => windows::toggle_quickask(app),
        "stop" => {
            let h = app.clone();
            std::thread::spawn(move || {
                let _ = state(&h).api.request("stop", json!({}), Duration::from_secs(10));
            });
        }
        // Resuming needs the Touch ID proof when an approval key is enrolled (the node refuses a bare "resume" with
        // proof_required), exactly like the in-app button (computer_resume).
        "resume" => {
            let h = app.clone();
            std::thread::spawn(move || {
                if let Err(e) = crate::computer::with_proof(&h, "resume", "", RESUME_REASON, json!({})) {
                    log::info!("tray resume failed: {e}");
                    use tauri_plugin_notification::NotificationExt;
                    let _ = h.notification().builder().title("Computer control is still off").body(e).show();
                    windows::show_route(&h, "devices");
                }
            });
        }
        "update" => {
            windows::show_main(app);
            let h = app.clone();
            tauri::async_runtime::spawn(async move {
                use tauri_plugin_notification::NotificationExt;
                let say = |title: &str, body: String| {
                    let _ = h.notification().builder().title(title).body(body).show();
                };
                match crate::cmds::prepare_update(&h).await {
                    Ok(Some(u)) => windows::emit_main(&h, "update-available", json!(u.version)),
                    Ok(None) => say("Vixi AI is up to date", format!("You have the latest version ({}).", h.package_info().version)),
                    Err(e) => {
                        log::info!("update check failed: {e}");
                        say("Couldn’t check for updates", "Try again later, or download the latest Vixi AI from tavix.dev.".into());
                    }
                }
            });
        }
        "reload" => {
            if let Some(w) = app.get_webview_window(windows::MAIN) {
                let _ = w.eval("location.reload()");
            }
        }
        "back" => {}
        "logs" => {
            let dir = state(app).log_dir.clone();
            use tauri_plugin_opener::OpenerExt;
            let _ = app.opener().open_path(dir.to_string_lossy(), None::<&str>);
        }
        #[cfg(target_os = "macos")]
        "agent-takeover" => agent_migrate(app, true),
        #[cfg(target_os = "macos")]
        "agent-giveback" => agent_migrate(app, false),
        "quit" => crate::quit(app),
        _ => {}
    }
}

/// Create the tray icon. Returns false when the desktop cannot show one (Linux without AppIndicator).
pub fn create(app: &AppHandle) -> bool {
    let attempt =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> tauri::Result<()> {
            let snap = Snapshot::default();
            let base = Image::from_bytes(BASE_ICON)?;
            let first = if cfg!(target_os = "macos") { Image::from_bytes(TEMPLATE_ICON)?.to_owned() } else { icon_with_dot(&base, Tray::NotConnected) };
            TrayIconBuilder::with_id(ID)
                .icon(first)
                .icon_as_template(cfg!(target_os = "macos"))
                .tooltip(label(Tray::NotConnected))
                .menu(&menu(app, &snap)?)
                .show_menu_on_left_click(cfg!(target_os = "macos"))
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {
                        if !cfg!(target_os = "macos") {
                            windows::show_main(tray.app_handle());
                        }
                    }
                })
                .build(app)?;
            Ok(())
        }));
    match attempt {
        Ok(Ok(())) => true,
        Ok(Err(e)) => {
            log::warn!("no tray icon: {e}");
            false
        }
        Err(_) => {
            log::warn!("no tray icon: the desktop has no status notifier");
            false
        }
    }
}

pub fn refresh(app: &AppHandle, snap: &Snapshot) {
    if !state(app).tray_ok.load(Ordering::SeqCst) {
        return;
    }
    let Some(tray) = app.tray_by_id(ID) else {
        return;
    };
    if cfg!(target_os = "macos") {
        // A template image cannot carry a colour: a needs-approval mark goes next to it as text.
        let _ = tray.set_title(if snap.tray == Tray::NeedsApproval { Some("●") } else { None::<&str> });
    } else if let Ok(base) = Image::from_bytes(BASE_ICON) {
        let _ = tray.set_icon(Some(icon_with_dot(&base, snap.tray)));
    }
    let _ = tray.set_tooltip(Some(label(snap.tray)));
    if let Ok(m) = menu(app, snap) {
        let _ = tray.set_menu(Some(m));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tray's "Turn computer control back on" must go through the Touch ID proof like the in-app button; a bare
    /// request is refused with proof_required once an approval key is enrolled (local_api.py "resume").
    #[test]
    fn tray_resume_signs_like_the_app_button() {
        let src = include_str!("tray.rs");
        let arm = &src[src.find("\"resume\" => {").expect("resume arm")..];
        let arm = &arm[..arm.find("\n        }\n").unwrap()];
        assert!(arm.contains("with_proof(&h, \"resume\""), "{arm}");
        assert!(include_str!("computer.rs").contains("with_proof(&app, \"resume\", \"\", \"Let Vixi control this computer again\""));
        assert_eq!(RESUME_REASON, "Let Vixi control this computer again");
    }

    #[test]
    fn next_event_text_and_join_url() {
        assert_eq!(next_text("10:30 Standup", true), "Next: 10:30 Standup · Join");
        assert_eq!(next_text("10:30 Standup", false), "Next: 10:30 Standup");
        assert_eq!(next_text(&"x".repeat(100), false).chars().count(), 66);
        assert_eq!(safe_join_url(Some(" https://meet.google.com/a ".into())), Some("https://meet.google.com/a".into()));
        assert_eq!(safe_join_url(Some("file:///etc/passwd".into())), None);
        assert_eq!(safe_join_url(Some("zoommtg://x".into())), None);
    }

    #[test]
    fn dot_is_drawn_in_the_corner_and_nowhere_else() {
        let base = Image::new_owned(vec![10; 32 * 32 * 4], 32, 32);
        let out = icon_with_dot(&base, Tray::Connected);
        let px = out.rgba();
        assert_eq!(&px[0..4], &[10, 10, 10, 10], "top-left untouched");
        let i = ((28 * 32 + 28) * 4) as usize;
        assert_eq!(&px[i..i + 4], &[0x2e, 0xbd, 0x59, 255], "bottom-right dot");
    }
}
