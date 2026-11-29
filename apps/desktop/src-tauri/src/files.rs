//! Files in (system dialog, then a read of exactly those paths) and links out (default browser, safe schemes only).

use crate::nav::safe_to_open_externally;
use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{ipc::Response, AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize)]
pub struct PickedMeta {
    path: String,
    name: String,
    size: u64,
    mime: String,
}

/// MIME type from the extension, for the types a chat accepts; everything else is a generic binary.
pub fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("heic") => "image/heic",
        Some("pdf") => "application/pdf",
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("csv") => "text/csv",
        Some("json") => "application/json",
        Some("html" | "htm") => "text/html",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("mp4") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

/// `accept` entries like `image/*` or `.pdf` become dialog extensions. A wildcard group maps to its usual extensions.
pub fn extensions_for(accept: &[String]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for a in accept {
        let a = a.trim().to_ascii_lowercase();
        let add: &[&str] = match a.as_str() {
            "image/*" => &["png", "jpg", "jpeg", "gif", "webp", "heic"],
            "audio/*" => &["mp3", "m4a", "wav"],
            "video/*" => &["mp4", "mov"],
            "text/*" => &["txt", "md", "csv", "html"],
            _ => &[],
        };
        if !add.is_empty() {
            out.extend(add.iter().map(|s| s.to_string()));
        } else if let Some(ext) = a.strip_prefix('.') {
            if !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                out.push(ext.to_owned());
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

#[tauri::command]
pub async fn pick_files(app: AppHandle, state: State<'_, AppState>, accept: Vec<String>, multiple: bool) -> Result<Vec<PickedMeta>, String> {
    let exts = extensions_for(&accept);
    let paths: Vec<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file().set_title("Choose files for Vixi AI");
        if !exts.is_empty() {
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            d = d.add_filter("Files", &refs);
        }
        let picked = if multiple { d.blocking_pick_files().unwrap_or_default() } else { d.blocking_pick_file().into_iter().collect() };
        picked.into_iter().filter_map(|p| p.into_path().ok()).collect()
    })
    .await
    .map_err(|e| e.to_string())?;
    let mut out = vec![];
    let mut allowed = state.picked.lock().unwrap_or_else(|e| e.into_inner());
    for p in paths {
        let Ok(meta) = std::fs::metadata(&p) else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
        out.push(PickedMeta { path: p.to_string_lossy().into_owned(), name, size: meta.len(), mime: mime_for(&p).into() });
        allowed.insert(p);
    }
    Ok(out)
}

/// Raw bytes of a file the user picked in this run. Any other path is refused: the web view cannot read the disk.
#[tauri::command]
pub async fn read_picked(state: State<'_, AppState>, path: String) -> Result<Response, String> {
    let p = PathBuf::from(&path);
    if !state.picked.lock().unwrap_or_else(|e| e.into_inner()).contains(&p) {
        return Err("That file was not chosen in this window.".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let len = std::fs::metadata(&p).map_err(|e| e.kind().to_string())?.len();
        if len > MAX_BYTES {
            return Err("That file is larger than 64 MB.".into());
        }
        std::fs::read(&p).map_err(|e| e.kind().to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

/// A safe default file name: no path parts, no control characters, never empty.
pub fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_owned();
    if cleaned.is_empty() { "download".into() } else { cleaned.chars().take(200).collect() }
}

/// Largest file `save_file` writes (the bytes arrive as one raw IPC body, not a JSON number array).
pub const MAX_SAVE_BYTES: u64 = 1024 * 1024 * 1024;

/// Save paths the person has just chosen in the system dialog and that have not been written yet.
static SAVE_GRANTS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Host.saveFile step 1: the person picks where it goes in the system dialog (nothing is sent or written without that
/// choice, and a cancel costs no transfer). Returns the chosen path, or null on cancel.
#[tauri::command]
pub async fn save_file_target(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let name = clean_name(&name);
    // Debug builds only: drive the save without a dialog (automation), into a directory the test names.
    #[cfg(debug_assertions)]
    let forced = std::env::var_os("VIXI_SAVE_TARGET_DIR").map(|d| PathBuf::from(d).join(&name));
    #[cfg(not(debug_assertions))]
    let forced: Option<PathBuf> = None;
    let path = if forced.is_some() { forced } else { tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_file_name(&name).blocking_save_file().and_then(|p| p.into_path().ok()))
        .await
        .map_err(|e| e.to_string())? };
    let Some(path) = path else { return Ok(None) };
    let mut g = SAVE_GRANTS.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() >= 8 {
        g.remove(0);
    }
    g.push(path.clone());
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Host.saveFile step 2: raw bytes as the request body (binary IPC, no JSON), the granted path in the `x-save-path` header
/// (percent-encoded). A path that was not just chosen in the dialog is refused; each grant is used once.
#[tauri::command]
pub async fn save_file(request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Expected raw bytes.".into()) };
    if bytes.len() as u64 > MAX_SAVE_BYTES {
        return Err("That file is too large to save from here (limit 1 GB).".into());
    }
    let raw = request.headers().get("x-save-path").and_then(|v| v.to_str().ok()).ok_or("No save location.")?;
    let path = PathBuf::from(percent_encoding::percent_decode_str(raw).decode_utf8().map_err(|_| "Bad save location.")?.into_owned());
    {
        let mut g = SAVE_GRANTS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(i) = g.iter().position(|p| *p == path) else { return Err("That location was not chosen in the save dialog.".into()) };
        g.remove(i);
    }
    // Written in place (no copy of a possibly huge body); the IPC handler already runs off the UI thread.
    std::fs::write(path, bytes).map_err(|e| e.kind().to_string())?;
    Ok(true)
}

pub fn open_url(app: &AppHandle, raw: &str) -> Result<(), String> {
    let u = url::Url::parse(raw).map_err(|_| "not a link".to_string())?;
    if !safe_to_open_externally(&u) {
        return Err("That kind of link can't be opened from here.".into());
    }
    app.opener().open_url(u.as_str(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    open_url(&app, &url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mime_follows_the_extension() {
        assert_eq!(mime_for(Path::new("/a/B.PNG")), "image/png");
        assert_eq!(mime_for(Path::new("x.pdf")), "application/pdf");
        assert_eq!(mime_for(Path::new("noext")), "application/octet-stream");
    }

    #[test]
    fn save_names_are_plain_file_names() {
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\x\\report.pdf"), "report.pdf");
        assert_eq!(clean_name("  .hidden "), "hidden");
        assert_eq!(clean_name("///"), "download");
        assert_eq!(clean_name("a:b*c.txt"), "abc.txt");
    }

    #[test]
    fn accept_lists_become_dialog_extensions() {
        assert_eq!(extensions_for(&["image/*".into(), ".PDF".into(), ".t$t".into(), "*/*".into()]), ["gif", "heic", "jpeg", "jpg", "pdf", "png", "webp"]);
        assert!(extensions_for(&[]).is_empty());
    }
}
