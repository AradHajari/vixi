//! Multi-window chats: every chat window is another webview of the same bundled UI. This module is the Rust-side registry
//! (which window shows which chat: one chat never has two windows), the restore planning, and the persisted window state
//! (`chat-windows.json`, written atomically). The pure parts are tested below; `windows.rs` creates the actual windows.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const SECONDARY_PREFIX: &str = "win-";
/// A new window is placed this far down and right of the one in front.
pub const CASCADE_PX: f64 = 28.0;
pub const DEFAULT_SIZE: (f64, f64) = (960.0, 720.0);
pub const MIN_SIZE: (f64, f64) = (560.0, 420.0);
/// More windows than this are not reopened at launch (each one is a web view).
pub const MAX_RESTORED: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// One open chat window. `chat` is the chat key: a chat id, or `<chat id>|<run>:<member>` for a helper's window (`helper_of`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Win {
    pub label: String,
    pub chat: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub sidebar: bool,
    #[serde(default)]
    pub frame: Option<Frame>,
}

#[derive(Debug, PartialEq)]
pub enum Open {
    /// The chat already has a window: bring it forward.
    Focus(String),
    /// A new window was registered under this label.
    New(String),
}

#[derive(Default)]
pub struct Registry {
    pub wins: Vec<Win>,
    next: u32,
    /// Size of the last secondary window the person resized (new windows start with it).
    pub last_size: Option<(f64, f64)>,
}

/// The chat key of a helper's window: the root chat plus the helper (`?s=<chat>&helper=<run>:<member>`).
pub fn helper_key(chat: &str, helper: Option<&str>) -> String {
    match helper.filter(|h| !h.is_empty()) {
        Some(h) => format!("{chat}|{h}"),
        None => chat.to_owned(),
    }
}

/// The chat id a key belongs to (a helper window belongs to its root chat for notifications).
pub fn root_of(key: &str) -> &str {
    key.split('|').next().unwrap_or(key)
}

impl Registry {
    pub fn find_chat(&self, chat: &str) -> Option<&Win> {
        self.wins.iter().find(|w| w.chat.as_deref() == Some(chat))
    }
    pub fn get(&self, label: &str) -> Option<&Win> {
        self.wins.iter().find(|w| w.label == label)
    }
    fn get_mut(&mut self, label: &str) -> Option<&mut Win> {
        self.wins.iter_mut().find(|w| w.label == label)
    }
    fn fresh_label(&mut self) -> String {
        loop {
            self.next += 1;
            let l = format!("{SECONDARY_PREFIX}{}", self.next);
            if self.get(&l).is_none() {
                return l;
            }
        }
    }
    /// Ask for a window on `chat` (None = an empty new chat). A chat that is already open is focused, never duplicated.
    pub fn open(&mut self, chat: Option<String>, sidebar: bool) -> Open {
        if let Some(c) = chat.as_deref() {
            if let Some(w) = self.find_chat(c) {
                return Open::Focus(w.label.clone());
            }
        }
        let label = self.fresh_label();
        self.wins.push(Win { label: label.clone(), chat, title: String::new(), sidebar, frame: None });
        Open::New(label)
    }
    /// Register a window that already exists (the main window, or one restored at launch).
    pub fn adopt(&mut self, win: Win) {
        if let Some(n) = win.label.strip_prefix(SECONDARY_PREFIX).and_then(|n| n.parse::<u32>().ok()) {
            self.next = self.next.max(n);
        }
        self.wins.retain(|w| w.label != win.label);
        self.wins.push(win);
    }
    /// A window moved to another chat (None = a new empty chat). Err(label) when that chat already has another window:
    /// the caller focuses it instead.
    pub fn set_chat(&mut self, label: &str, chat: Option<String>) -> Result<(), String> {
        if let Some(c) = chat.as_deref() {
            if let Some(other) = self.find_chat(c).filter(|w| w.label != label) {
                return Err(other.label.clone());
            }
        }
        if let Some(w) = self.get_mut(label) {
            w.chat = chat;
        }
        Ok(())
    }
    pub fn set_title(&mut self, label: &str, title: &str) {
        if let Some(w) = self.get_mut(label) {
            w.title = title.to_owned();
        }
    }
    pub fn set_sidebar(&mut self, label: &str, open: bool) {
        if let Some(w) = self.get_mut(label) {
            w.sidebar = open;
        }
    }
    pub fn set_frame(&mut self, label: &str, f: Frame) {
        if label.starts_with(SECONDARY_PREFIX) {
            self.last_size = Some((f.w, f.h));
        }
        if let Some(w) = self.get_mut(label) {
            w.frame = Some(f);
        }
    }
    pub fn remove(&mut self, label: &str) -> Option<Win> {
        let i = self.wins.iter().position(|w| w.label == label)?;
        Some(self.wins.remove(i))
    }
    /// What the UI needs: which chat is open in which window.
    pub fn open_chats(&self) -> Vec<(String, String)> {
        self.wins.iter().filter_map(|w| w.chat.clone().map(|c| (c, w.label.clone()))).collect()
    }
    pub fn size_for_new(&self) -> (f64, f64) {
        self.last_size.unwrap_or(DEFAULT_SIZE)
    }
    /// The secondary windows to persist (the main window keeps its frame in the window-state plugin).
    pub fn saved(&self) -> Vec<Win> {
        self.wins.iter().filter(|w| w.label.starts_with(SECONDARY_PREFIX)).cloned().collect()
    }
}

/// Where a new window goes: down and right of the one in front, wrapping to the top-left when it would leave the screen.
pub fn cascade(front: Option<Frame>, size: (f64, f64), screen: (f64, f64)) -> (f64, f64) {
    let Some(f) = front else { return (80.0, 80.0) };
    let (mut x, mut y) = (f.x + CASCADE_PX, f.y + CASCADE_PX);
    if x + size.0 > screen.0 || y + size.1 > screen.1 {
        x = 40.0 + (x % 120.0).min(80.0);
        y = 40.0 + (y % 120.0).min(80.0);
    }
    (x, y)
}

/// Keep a saved frame on the screen (a display that is gone, or a smaller one): size capped to the screen, position moved in.
pub fn clamp_frame(f: Frame, screen: (f64, f64)) -> Frame {
    let w = f.w.clamp(MIN_SIZE.0, screen.0.max(MIN_SIZE.0));
    let h = f.h.clamp(MIN_SIZE.1, screen.1.max(MIN_SIZE.1));
    Frame { x: f.x.clamp(0.0, (screen.0 - w).max(0.0)), y: f.y.clamp(0.0, (screen.1 - h).max(0.0)), w, h }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Saved {
    /// "Reopen windows at launch" (default on).
    #[serde(default = "yes")]
    pub reopen: bool,
    #[serde(default)]
    pub windows: Vec<Win>,
    #[serde(default)]
    pub last_size: Option<(f64, f64)>,
}
fn yes() -> bool {
    true
}

/// Which windows to open at launch: none when the setting is off; never two on one chat; frames kept on the screen; at most MAX_RESTORED.
pub fn plan_restore(saved: &Saved, screen: (f64, f64)) -> Vec<Win> {
    if !saved.reopen {
        return vec![];
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for w in &saved.windows {
        if !w.label.starts_with(SECONDARY_PREFIX) {
            continue;
        }
        if let Some(c) = &w.chat {
            if !seen.insert(c.clone()) {
                continue;
            }
        }
        let mut w = w.clone();
        w.frame = w.frame.map(|f| clamp_frame(f, screen));
        out.push(w);
        if out.len() == MAX_RESTORED {
            break;
        }
    }
    out
}

pub fn load(p: &Path) -> Saved {
    std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Saved { reopen: true, ..Default::default() })
}

/// Write to a temp file in the same folder, then rename over the target: a crash or two writers never leave half a file.
pub fn write_atomic(p: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let tmp: PathBuf = p.with_extension(format!("tmp{}-{}", std::process::id(), SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    std::fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, p).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

pub fn save(p: &Path, s: &Saved) -> std::io::Result<()> {
    write_atomic(p, serde_json::to_string_pretty(s).unwrap_or_default().as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(r: &mut Registry, id: &str) -> Open {
        r.open(Some(id.into()), false)
    }

    #[test]
    fn a_chat_never_gets_two_windows() {
        let mut r = Registry::default();
        let Open::New(a) = chat(&mut r, "c1") else { panic!() };
        assert_eq!(chat(&mut r, "c1"), Open::Focus(a.clone()));
        let Open::New(b) = chat(&mut r, "c2") else { panic!() };
        assert_ne!(a, b);
        assert_eq!(r.wins.len(), 2);
        // An empty new window is always new.
        assert!(matches!(r.open(None, false), Open::New(_)));
        assert!(matches!(r.open(None, false), Open::New(_)));
    }

    #[test]
    fn main_window_counts_and_conflicts_are_reported() {
        let mut r = Registry::default();
        r.adopt(Win { label: "main".into(), chat: Some("c1".into()), title: String::new(), sidebar: true, frame: None });
        assert_eq!(chat(&mut r, "c1"), Open::Focus("main".into()));
        let Open::New(w) = chat(&mut r, "c2") else { panic!() };
        // The new window cannot move onto c1 (the main window has it) ...
        assert_eq!(r.set_chat(&w, Some("c1".into())), Err("main".into()));
        assert_eq!(r.get(&w).unwrap().chat.as_deref(), Some("c2"));
        // ... but can start a new chat, and then c2 is free for another window.
        assert!(r.set_chat(&w, None).is_ok());
        assert!(matches!(chat(&mut r, "c2"), Open::New(_)));
        // The same window may re-report its own chat.
        assert!(r.set_chat("main", Some("c1".into())).is_ok());
    }

    #[test]
    fn closing_frees_the_chat_and_labels_are_not_reused_while_open() {
        let mut r = Registry::default();
        let Open::New(a) = chat(&mut r, "c1") else { panic!() };
        assert!(r.remove(&a).is_some());
        let Open::New(b) = chat(&mut r, "c1") else { panic!() };
        assert_ne!(a, b);
        assert_eq!(r.open_chats(), vec![("c1".to_string(), b)]);
    }

    #[test]
    fn helper_windows_are_keyed_by_chat_and_helper() {
        let mut r = Registry::default();
        let k = helper_key("c1", Some("run1:m2"));
        assert_eq!(k, "c1|run1:m2");
        assert_eq!(root_of(&k), "c1");
        assert_eq!(helper_key("c1", None), "c1");
        assert!(matches!(chat(&mut r, "c1"), Open::New(_)));
        assert!(matches!(chat(&mut r, &k), Open::New(_)));
        assert!(matches!(chat(&mut r, &k), Open::Focus(_)));
    }

    #[test]
    fn restore_plan_dedupes_clamps_and_respects_the_setting() {
        let big = Frame { x: 5000.0, y: 4000.0, w: 3000.0, h: 2000.0 };
        let mk = |l: &str, c: Option<&str>, f: Option<Frame>| Win { label: l.into(), chat: c.map(Into::into), title: "t".into(), sidebar: false, frame: f };
        let saved = Saved {
            reopen: true,
            windows: vec![mk("win-1", Some("a"), Some(big)), mk("win-2", Some("a"), None), mk("main", Some("z"), None), mk("win-3", None, None)],
            last_size: None,
        };
        let plan = plan_restore(&saved, (1440.0, 900.0));
        assert_eq!(plan.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["win-1", "win-3"]);
        let f = plan[0].frame.unwrap();
        assert!(f.w <= 1440.0 && f.h <= 900.0 && f.x + f.w <= 1440.0 + 0.01 && f.y + f.h <= 900.0 + 0.01);
        assert!(plan_restore(&Saved { reopen: false, ..saved.clone() }, (1440.0, 900.0)).is_empty());
        let many = Saved { reopen: true, windows: (0..30).map(|i| mk(&format!("win-{i}"), Some(&format!("c{i}")), None)).collect(), last_size: None };
        assert_eq!(plan_restore(&many, (1440.0, 900.0)).len(), MAX_RESTORED);
    }

    #[test]
    fn restored_labels_do_not_collide_with_new_ones() {
        let mut r = Registry::default();
        r.adopt(Win { label: "win-7".into(), chat: Some("a".into()), title: String::new(), sidebar: false, frame: None });
        let Open::New(l) = chat(&mut r, "b") else { panic!() };
        assert_eq!(l, "win-8");
    }

    #[test]
    fn cascade_offsets_and_wraps() {
        let f = Frame { x: 100.0, y: 100.0, w: 900.0, h: 700.0 };
        assert_eq!(cascade(Some(f), (900.0, 700.0), (1920.0, 1200.0)), (128.0, 128.0));
        let (x, y) = cascade(Some(Frame { x: 1000.0, y: 500.0, ..f }), (900.0, 700.0), (1440.0, 900.0));
        assert!(x < 200.0 && y < 200.0, "{x},{y}");
        assert_eq!(cascade(None, (900.0, 700.0), (1440.0, 900.0)), (80.0, 80.0));
    }

    #[test]
    fn state_file_round_trips_and_writes_are_atomic() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("chat-windows.json");
        assert!(load(&p).reopen, "default on");
        let s = Saved { reopen: false, windows: vec![Win { label: "win-1".into(), chat: Some("a".into()), title: "A".into(), sidebar: true, frame: Some(Frame { x: 1.0, y: 2.0, w: 3.0, h: 4.0 }) }], last_size: Some((800.0, 600.0)) };
        save(&p, &s).unwrap();
        let back = load(&p);
        assert!(!back.reopen && back.windows == s.windows && back.last_size == s.last_size);
        // Many concurrent writers: the file is always a whole document and no temp files are left.
        let hs: Vec<_> = (0..16).map(|i| { let p = p.clone(); std::thread::spawn(move || { for _ in 0..20 { write_atomic(&p, format!("{{\"reopen\":true,\"windows\":[],\"i\":{i}}}").as_bytes()).unwrap(); } }) }).collect();
        for h in hs { h.join().unwrap(); }
        assert!(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&p).unwrap()).is_ok());
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1);
    }
}
