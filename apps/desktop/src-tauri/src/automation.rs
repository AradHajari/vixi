//! Debug builds only, and only with `VIXI_AUTOMATION_DIR` set: lets a test script drive the main window without Accessibility
//! rights. The script writes JavaScript to `<dir>/eval.js`; it runs in the main web view; the page reports back through
//! `automation_result`, which writes `<dir>/result.txt`. Compiled to nothing in release builds.

use tauri::AppHandle;

#[cfg(debug_assertions)]
fn dir() -> Option<std::path::PathBuf> {
    std::env::var_os("VIXI_AUTOMATION_DIR").filter(|d| !d.is_empty()).map(Into::into)
}
#[cfg(not(debug_assertions))]
fn dir() -> Option<std::path::PathBuf> {
    None
}

pub fn start(app: AppHandle) {
    let Some(d) = dir() else { return };
    let _ = std::fs::create_dir_all(&d);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(250));
        // `resize` holds "WxH" (logical points): lets a script test narrow layouts without Accessibility rights.
        if let Ok(r) = std::fs::read_to_string(d.join("resize")) {
            let _ = std::fs::remove_file(d.join("resize"));
            if let (Some((w, h)), Some(win)) = (r.trim().split_once('x'), tauri::Manager::get_webview_window(&app, crate::windows::MAIN)) {
                if let (Ok(w), Ok(h)) = (w.parse::<f64>(), h.parse::<f64>()) {
                    let _ = win.set_size(tauri::LogicalSize::new(w, h));
                }
            }
        }
        // `trigger` holds one command: `quickask` (what the shortcut does), `ask:<text>` (what Enter in Quick Ask does), `shortcuts`.
        if let Ok(t) = std::fs::read_to_string(d.join("trigger")) {
            let _ = std::fs::remove_file(d.join("trigger"));
            let t = t.trim();
            if t == "quickask" {
                crate::windows::toggle_quickask(&app);
            } else if let Some(text) = t.strip_prefix("ask:") {
                crate::windows::quick_ask_submit(&app, text);
            } else if t == "quit" {
                crate::quit(&app); // the same path as Cmd+Q: stops the helper, saves window state
            } else if t == "newwindow" {
                crate::windows::new_window(&app); // File > New Window
            } else if let Some(chat) = t.strip_prefix("open:") {
                // "Open in New Window" from outside any window: a window on that chat, or the one that has it.
                let r = crate::windows::open_chat(&app, Some(chat.to_owned()), None, None);
                let _ = std::fs::write(d.join("result.txt"), format!("{r:?}"));
            } else if let Some(label) = t.strip_prefix("close:") {
                // Cmd+W on that window.
                if let Some(w) = tauri::Manager::get_webview_window(&app, label) {
                    let _ = w.close();
                }
            } else if t == "windows" {
                let list: Vec<_> = tauri::Manager::webview_windows(&app).into_iter().map(|(l, w)| format!("{l}:{}:{}", w.title().unwrap_or_default(), w.is_visible().unwrap_or(false))).collect();
                let _ = std::fs::write(d.join("result.txt"), format!("{}|{:?}", list.join(","), crate::windows::open_chats().into_iter().map(|c| format!("{}={}", c.chat, c.label)).collect::<Vec<_>>()));
            } else if t == "shortcuts" {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                let (a, o) = crate::default_hotkeys();
                let reg = |k: &str| k.parse::<tauri_plugin_global_shortcut::Shortcut>().map(|s| app.global_shortcut().is_registered(s)).unwrap_or(false);
                let _ = std::fs::write(d.join("result.txt"), format!("quickask {a}={} open {o}={}", reg(&a), reg(&o)));
            }
        }
        // `eval.js` runs in the main window; `eval-<label>.js` (eval-win-2.js) in that chat window.
        let mut files = vec![(d.join("eval.js"), crate::windows::MAIN.to_owned())];
        for (label, _) in tauri::Manager::webview_windows(&app) {
            if label.starts_with(crate::chatwin::SECONDARY_PREFIX) {
                files.push((d.join(format!("eval-{label}.js")), label));
            }
        }
        for (f, label) in files {
            let Ok(js) = std::fs::read_to_string(&f) else { continue };
            let _ = std::fs::remove_file(&f);
            let _ = std::fs::remove_file(d.join("result.txt"));
            if let Some(w) = tauri::Manager::get_webview_window(&app, &label) {
                let _ = w.eval(&js);
            }
        }
    });
}

#[tauri::command]
pub fn automation_result(text: String) {
    if let Some(d) = dir() {
        let _ = std::fs::write(d.join("result.txt"), text);
    }
}
