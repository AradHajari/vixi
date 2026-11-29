//! The three windows: the app (`main`), the Quick Ask panel and the approval sheet. All load the same bundled UI (`index.html`)
//! and pick their screen from the URL hash. Nothing remote is ever loaded.

use crate::chatwin::{self, Frame, Open, Registry, Win, SECONDARY_PREFIX};
use crate::state::state;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const MAIN: &str = "main";
pub const QUICKASK: &str = "quickask";
pub const APPROVAL: &str = "approval";
pub const TITLE: &str = "Vixi AI";

fn build_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    reg().adopt(Win { label: MAIN.into(), chat: None, title: String::new(), sidebar: true, frame: None });
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .inner_size(1100.0, 760.0)
        .min_inner_size(720.0, 520.0)
        .center()
        // The UI handles drops itself (HTML5 file drop on the thread); Tauri's own drop handler would swallow them.
        .disable_drag_drop_handler()
        .build()
}

/// Which chat each window shows (chatwin.rs). Shared by every window, so "open this chat" can focus the one that has it.
static REG: LazyLock<Mutex<Registry>> = LazyLock::new(|| Mutex::new(Registry::default()));
/// Set while the app quits: windows closing then must not erase the saved set (they are what the next launch reopens).
pub static QUITTING: AtomicBool = AtomicBool::new(false);
/// "Reopen windows at launch" (default on), kept with the saved windows.
static REOPEN: AtomicBool = AtomicBool::new(true);
static LAST_PERSIST: Mutex<Option<std::time::Instant>> = Mutex::new(None);

fn reg() -> MutexGuard<'static, Registry> {
    REG.lock().unwrap_or_else(|e| e.into_inner())
}

/// A window of the chat app (the first one, or any "New Window"): not Quick Ask, not the approval sheet.
pub fn is_chat_window(label: &str) -> bool {
    label == MAIN || label.starts_with(SECONDARY_PREFIX)
}

/// `chat-windows.json`. A debug build can keep it elsewhere (`VIXI_DEV_DATA_DIR`) so a test copy never touches the installed app's.
/// Each server has its own file: a chat id of one server is never asked of another.
fn state_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    let file = match app.try_state::<crate::state::AppState>().and_then(|s| s.server.as_ref().map(|c| c.scope())) {
        Some(scope) => format!("chat-windows-{scope}.json"),
        None => "chat-windows.json".to_owned(),
    };
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("VIXI_DEV_DATA_DIR").filter(|d| !d.is_empty()) {
        let d = std::path::PathBuf::from(d);
        let _ = std::fs::create_dir_all(&d);
        return Some(d.join(file));
    }
    let d = app.path().app_data_dir().ok()?;
    let _ = std::fs::create_dir_all(&d);
    Some(d.join(file))
}

fn persist(app: &AppHandle) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let Some(p) = state_path(app) else { return };
    let r = reg();
    let saved = chatwin::Saved { reopen: REOPEN.load(Ordering::SeqCst), windows: r.saved(), last_size: r.last_size };
    drop(r);
    if let Err(e) = chatwin::save(&p, &saved) {
        log::warn!("cannot save the window list: {e}");
    }
}

fn screen_size(app: &AppHandle) -> (f64, f64) {
    app.primary_monitor().ok().flatten().map(|m| { let s = m.size().to_logical::<f64>(m.scale_factor()); (s.width, s.height) }).unwrap_or((1440.0, 900.0))
}

fn frame_of(w: &WebviewWindow) -> Option<Frame> {
    let sf = w.scale_factor().ok()?;
    let p = w.outer_position().ok()?.to_logical::<f64>(sf);
    let s = w.inner_size().ok()?.to_logical::<f64>(sf);
    Some(Frame { x: p.x, y: p.y, w: s.width, h: s.height })
}

fn front_chat_window(app: &AppHandle) -> Option<WebviewWindow> {
    let all = app.webview_windows();
    all.values().find(|w| is_chat_window(w.label()) && w.is_focused().unwrap_or(false)).cloned()
        .or_else(|| all.values().filter(|w| is_chat_window(w.label()) && w.is_visible().unwrap_or(false)).min_by_key(|w| w.label().to_owned()).cloned())
}

/// Tell every window which chats are open where (sidebar marks, "focus instead of duplicate").
fn broadcast(app: &AppHandle) {
    let list: Vec<Value> = reg().open_chats().into_iter().map(|(chat, label)| json!({"chat": chat, "label": label})).collect();
    let _ = app.emit("chat-windows", list);
}

/// Send an event to every chat window (not Quick Ask or the approval sheet): node status, pairing.
pub fn emit_chat_windows(app: &AppHandle, event: &str, payload: impl serde::Serialize + Clone) {
    for (label, _) in app.webview_windows() {
        if is_chat_window(&label) {
            let _ = app.emit_to(label, event, payload.clone());
        }
    }
}

fn pct(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~|:".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn focus(w: &WebviewWindow) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

fn build_chat_window(app: &AppHandle, win: &Win) -> tauri::Result<WebviewWindow> {
    let (chat, helper) = match win.chat.as_deref() {
        Some(k) => match k.split_once('|') { Some((c, h)) => (Some(c), Some(h)), None => (Some(k), None) },
        None => (None, None),
    };
    let mut url = format!("index.html?win={}&sb={}", pct(&win.label), if win.sidebar { 1 } else { 0 });
    if let Some(c) = chat { url.push_str(&format!("&chat={}", pct(c))); }
    if let Some(h) = helper { url.push_str(&format!("&helper={}", pct(h))); }
    let (w, h) = win.frame.map(|f| (f.w, f.h)).unwrap_or_else(|| reg().size_for_new());
    let mut b = WebviewWindowBuilder::new(app, &win.label, WebviewUrl::App(url.into()))
        .title(if win.title.is_empty() { TITLE } else { &win.title })
        .inner_size(w, h)
        .min_inner_size(chatwin::MIN_SIZE.0, chatwin::MIN_SIZE.1)
        .disable_drag_drop_handler();
    b = match win.frame {
        Some(f) => b.position(f.x, f.y),
        None => b.center(),
    };
    b.build()
}

/// Open a window on `chat` (None = an empty new chat), or bring forward the one that already has it. Returns its label.
/// `from`: the window that asked. If it is the one showing the chat, the chat MOVES to the new window (that window gets
/// a new empty chat; like "Move Tab to New Window"). A chat shown by any other window is focused there, never duplicated.
pub fn open_chat(app: &AppHandle, chat: Option<String>, helper: Option<String>, from: Option<&str>) -> Result<String, String> {
    let key = chat.map(|c| chatwin::helper_key(&c, helper.as_deref()));
    if let (Some(k), Some(f)) = (key.as_deref(), from) {
        let mut r = reg();
        if r.get(f).and_then(|w| w.chat.as_deref()) == Some(k) {
            let _ = r.set_chat(f, None);
        }
    }
    let sidebar = false; // a secondary window is chat-focused: its sidebar starts closed
    let front = front_chat_window(app);
    let outcome = reg().open(key, sidebar);
    match outcome {
        Open::Focus(label) => {
            if let Some(w) = app.get_webview_window(&label) {
                focus(&w);
            }
            Ok(label)
        }
        Open::New(label) => {
            let mut win = reg().get(&label).cloned().ok_or("window vanished")?;
            let size = reg().size_for_new();
            let (x, y) = chatwin::cascade(front.as_ref().and_then(frame_of), size, screen_size(app));
            win.frame = Some(Frame { x, y, w: size.0, h: size.1 });
            match build_chat_window(app, &win) {
                Ok(w) => {
                    reg().set_frame(&label, win.frame.unwrap());
                    focus(&w);
                    broadcast(app);
                    persist(app);
                    Ok(label)
                }
                Err(e) => {
                    reg().remove(&label);
                    Err(format!("cannot open a window: {e}"))
                }
            }
        }
    }
}

/// A window the person closed (or that is gone): free its chat, remember its frame size, update the saved list.
pub fn forget(app: &AppHandle, label: &str) {
    if QUITTING.load(Ordering::SeqCst) || label == MAIN {
        return;
    }
    if reg().remove(label).is_some() {
        broadcast(app);
        persist(app);
    }
}

/// A secondary window moved or was resized: keep its frame (written to disk at most about twice a second).
pub fn note_frame(app: &AppHandle, w: &tauri::Window) {
    let label = w.label();
    if !label.starts_with(SECONDARY_PREFIX) || w.is_minimized().unwrap_or(false) || w.is_fullscreen().unwrap_or(false) {
        return;
    }
    let Some(webview) = app.get_webview_window(label) else { return };
    let Some(f) = frame_of(&webview) else { return };
    reg().set_frame(label, f);
    let mut last = LAST_PERSIST.lock().unwrap_or_else(|e| e.into_inner());
    if last.is_none_or(|t| t.elapsed() > std::time::Duration::from_millis(500)) {
        *last = Some(std::time::Instant::now());
        drop(last);
        persist(app);
    }
}

/// Reopen the windows of the last run (the setting is on by default); the main window comes back through its own state.
pub fn restore(app: &AppHandle) {
    let Some(p) = state_path(app) else { return };
    let saved = chatwin::load(&p);
    REOPEN.store(saved.reopen, Ordering::SeqCst);
    if let Some(sz) = saved.last_size {
        reg().last_size = Some(sz);
    }
    for win in chatwin::plan_restore(&saved, screen_size(app)) {
        reg().adopt(win.clone());
        if let Err(e) = build_chat_window(app, &win) {
            log::warn!("cannot restore a window: {e}");
            reg().remove(&win.label);
        }
    }
    broadcast(app);
}

pub fn set_reopen(app: &AppHandle, on: bool) {
    REOPEN.store(on, Ordering::SeqCst);
    persist(app);
}
pub fn reopen_on() -> bool {
    REOPEN.load(Ordering::SeqCst)
}

#[derive(serde::Serialize)]
pub struct OpenChat {
    pub chat: String,
    pub label: String,
}

pub fn open_chats() -> Vec<OpenChat> {
    reg().open_chats().into_iter().map(|(chat, label)| OpenChat { chat, label }).collect()
}

/// A window says which chat it shows now (and its title): the registry, the native title and every sidebar follow.
/// Ok(Some(label)) = that chat already has another window; the caller shows that one instead.
pub fn report_chat(app: &AppHandle, window: &WebviewWindow, chat: Option<String>, helper: Option<String>, title: Option<String>) -> Result<Option<String>, String> {
    let label = window.label().to_owned();
    let key = chat.map(|c| chatwin::helper_key(&c, helper.as_deref()));
    {
        let mut r = reg();
        if r.get(&label).is_none() {
            r.adopt(Win { label: label.clone(), chat: None, title: String::new(), sidebar: label == MAIN, frame: None });
        }
        if let Err(other) = r.set_chat(&label, key) {
            drop(r);
            if let Some(w) = app.get_webview_window(&other) {
                focus(&w);
            }
            return Ok(Some(other));
        }
    }
    let t = title.map(|t| t.chars().take(120).collect::<String>()).filter(|t| !t.trim().is_empty());
    reg().set_title(&label, t.as_deref().unwrap_or(""));
    let _ = window.set_title(t.as_deref().unwrap_or(TITLE));
    broadcast(app);
    persist(app);
    Ok(None)
}

pub fn report_sidebar(app: &AppHandle, label: &str, open: bool) {
    reg().set_sidebar(label, open);
    persist(app);
}

/// The chat in the focused window (a finished turn there needs no notification).
pub fn focused_chat(app: &AppHandle) -> Option<String> {
    let w = app.webview_windows().into_values().find(|w| is_chat_window(w.label()) && w.is_focused().unwrap_or(false))?;
    reg().get(w.label()).and_then(|x| x.chat.clone())
}

pub fn new_window(app: &AppHandle) {
    if let Err(e) = open_chat(app, None, None, None) {
        log::error!("{e}");
    }
}

pub fn show_main(app: &AppHandle) {
    let w = app.get_webview_window(MAIN).map(Ok).unwrap_or_else(|| build_main(app));
    match w {
        Ok(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        Err(e) => log::error!("cannot open the main window: {e}"),
    }
}

/// Send an event to the main window now, or when its UI says it is listening (`window_ready`).
pub fn emit_main(app: &AppHandle, event: &str, payload: Value) {
    let st = state(app);
    if st.main_ready.load(Ordering::SeqCst) {
        let _ = app.emit_to(MAIN, event, payload);
    } else {
        st.pending.lock().unwrap_or_else(|e| e.into_inner()).push((event.to_owned(), payload));
    }
}

/// Open a screen by its deep-link name (chat, connections, payments, devices, settings…): the webview maps it to a route.
pub fn show_route(app: &AppHandle, screen: &str) {
    // A menu item acts on the window in front: a chat window that has focus gets its own route, otherwise the main window.
    if let Some(w) = front_chat_window(app).filter(|w| w.label() != MAIN && w.is_focused().unwrap_or(false)) {
        focus(&w);
        let _ = app.emit_to(w.label(), "deep-link", Value::String(format!("tavix://{screen}")));
        return;
    }
    show_main(app);
    emit_main(app, "deep-link", Value::String(format!("tavix://{screen}")));
}

pub fn quick_ask_submit(app: &AppHandle, text: &str) {
    hide_quickask(app);
    show_main(app);
    emit_main(app, "quick-ask", json!({"text": text}));
}

pub fn toggle_quickask(app: &AppHandle) {
    // The shortcut fires while another app is in front: without activating this one the panel shows but takes no typing.
    #[cfg(target_os = "macos")]
    {
        let _ = app.show();
    }
    if let Some(w) = app.get_webview_window(QUICKASK) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            return;
        }
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit_to(QUICKASK, "quickask-shown", ());
        return;
    }
    let built = WebviewWindowBuilder::new(app, QUICKASK, WebviewUrl::App("index.html#quickask".into()))
        .title(TITLE)
        .inner_size(640.0, 64.0)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .center()
        .build();
    match built {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => log::error!("cannot open Quick Ask: {e}"),
    }
}

pub fn hide_quickask(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(QUICKASK) {
        let _ = w.hide();
    }
}

pub fn show_approval(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(APPROVAL) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, APPROVAL, WebviewUrl::App("index.html#approval".into()))
        .title(TITLE)
        .inner_size(460.0, 420.0)
        .resizable(false)
        .always_on_top(true)
        .center()
        .build();
    if let Err(e) = built {
        log::error!("cannot open the approval sheet: {e}");
    }
}

pub fn hide_approval(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(APPROVAL) {
        let _ = w.hide();
    }
}
