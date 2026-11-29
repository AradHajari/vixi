//! One-click connect for Claude Code and Codex from this Mac's own CLIs: the UI asks, this runs the vendor's official
//! login (`claude setup-token`, `codex login`) as the user, in their browser, and hands back only the resulting credential.

use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Serialize, Default)]
pub struct LocalLogin {
    /// `sk-ant-oat…` from `claude setup-token`.
    token: Option<String>,
    /// Contents of `~/.codex/auth.json` (ChatGPT login).
    auth_json: Option<String>,
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// The CLI binary: the usual install spots first, then whatever the user's login shell resolves.
fn find_cli(name: &str) -> Option<PathBuf> {
    let h = home()?;
    let spots = [
        h.join(".local/bin").join(name),
        h.join(".claude/local").join(name),
        h.join(".bun/bin").join(name),
        h.join(".npm-global/bin").join(name),
        PathBuf::from("/opt/homebrew/bin").join(name),
        PathBuf::from("/usr/local/bin").join(name),
    ];
    if let Some(p) = spots.into_iter().find(|p| p.is_file()) {
        return Some(p);
    }
    let out = Command::new("/bin/zsh").args(["-lc", &format!("command -v {name}")]).output().ok()?;
    let p = PathBuf::from(String::from_utf8_lossy(&out.stdout).lines().last()?.trim());
    p.is_file().then_some(p)
}

/// ANSI escapes and carriage returns out, so a token printed through a terminal UI can be matched.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) { break; }
                }
            } else if chars.peek() == Some(&']') {
                for n in chars.by_ref() {
                    if n == '\x07' { break; }
                }
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

/// First `sk-ant-oat…` token in the text (the terminal may have wrapped it: whitespace inside the token run is removed).
pub fn find_claude_token(text: &str) -> Option<String> {
    let clean = strip_ansi(text);
    let start = clean.find("sk-ant-oat")?;
    let mut tok = String::new();
    let mut it = clean[start..].chars().peekable();
    while let Some(c) = it.next() {
        let is_tok = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
        if is_tok(c) { tok.push(c); }
        // A single newline straight into more token characters is a terminal wrap; a blank line or a space ends it. Real tokens are ~108 chars.
        else if c == '\n' && tok.len() < 100 && it.peek().is_some_and(|n| is_tok(*n)) { continue; }
        else { break; }
    }
    (tok.len() >= 40).then_some(tok)
}

fn claude_setup_token() -> Result<String, String> {
    let bin = find_cli("claude").ok_or("Claude Code isn't installed on this computer. Install it, or paste a token instead.")?;
    // A pty (via script) so the CLI's interactive login runs; wide, so the token is not wrapped.
    let mut child = Command::new("/usr/bin/script")
        .args(["-q", "/dev/null", "/bin/sh", "-c", &format!("stty cols 500 2>/dev/null; exec '{}' setup-token", bin.display())])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|e| format!("couldn't start Claude Code: {e}"))?;
    let mut out = child.stdout.take().ok_or("no output")?;
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = out.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() { break; }
        }
    });
    let started = Instant::now();
    let mut seen = String::new();
    let result = loop {
        if started.elapsed() > LOGIN_TIMEOUT { break Err("Timed out waiting for the Claude sign-in. Try again, or paste a token instead.".to_string()); }
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(b) => {
                seen.push_str(&String::from_utf8_lossy(&b));
                // Give the rest of a token that arrives in two chunks a moment to land.
                if let Some(t) = find_claude_token(&seen) {
                    std::thread::sleep(Duration::from_millis(400));
                    while let Ok(b) = rx.try_recv() { seen.push_str(&String::from_utf8_lossy(&b)); }
                    break Ok(find_claude_token(&seen).unwrap_or(t));
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break Err("Claude Code stopped before it printed a token. Try again, or paste a token instead.".to_string()),
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    result
}

fn codex_login() -> Result<String, String> {
    let path = home().ok_or("no home folder")?.join(".codex/auth.json");
    let usable = |s: &str| s.contains("\"refresh_token\"") && s.contains("\"access_token\"");
    if let Ok(s) = std::fs::read_to_string(&path) {
        if usable(&s) { return Ok(s); }
    }
    // Not signed in with ChatGPT yet: run the official login (opens the browser), then read the file it writes.
    let bin = find_cli("codex").ok_or("Codex isn't installed on this computer. Use the code option instead.")?;
    let mut child = Command::new(bin).arg("login").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|e| format!("couldn't start Codex: {e}"))?;
    let started = Instant::now();
    loop {
        if let Ok(Some(_)) = child.try_wait() { break; }
        if started.elapsed() > LOGIN_TIMEOUT { let _ = child.kill(); let _ = child.wait(); return Err("Timed out waiting for the Codex sign-in.".into()); }
        std::thread::sleep(Duration::from_millis(500));
    }
    match std::fs::read_to_string(&path) {
        Ok(s) if usable(&s) => Ok(s),
        _ => Err("Codex signed in without ChatGPT (an API key?). Use the code option instead.".into()),
    }
}

#[tauri::command]
pub async fn local_login(which: String) -> Result<LocalLogin, String> {
    // $HOME, /bin/zsh and BSD `script` below are macOS-only (the UI offers this button on macOS only, host-tauri.ts).
    if !cfg!(target_os = "macos") {
        return Err(UNSUPPORTED.into());
    }
    tauri::async_runtime::spawn_blocking(move || match which.as_str() {
        "claude_code" => claude_setup_token().map(|t| LocalLogin { token: Some(t), ..Default::default() }),
        "codex" => codex_login().map(|a| LocalLogin { auth_json: Some(a), ..Default::default() }),
        _ => Err("unknown connection".to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

const UNSUPPORTED: &str = "Connecting automatically works on macOS for now. Paste a token or use the code option instead.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_do_not_name_a_mac_and_other_systems_are_refused_plainly() {
        let src = include_str!("localcli.rs");
        assert!(!src.contains(concat!("on this ", "Mac.")), "error text must be OS-neutral");
        if !cfg!(target_os = "macos") {
            let r = tauri::async_runtime::block_on(local_login("codex".into()));
            assert_eq!(r.err().as_deref(), Some(UNSUPPORTED));
        }
    }

    #[test]
    fn finds_a_token_through_ansi_and_wrapping() {
        let t = "\x1b[1mYour OAuth token\x1b[0m (valid for one year):\r\n\r\nsk-ant-oat01-AbCdEfGhIjKlMnOpQr\r\nStUvWxYz0123456789_-abcdefghijklmnop\r\n\r\nStore this token";
        assert_eq!(find_claude_token(t).unwrap(), "sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdefghijklmnop");
    }

    #[test]
    fn no_token_yet() {
        assert!(find_claude_token("Opening browser to sign in…").is_none());
        assert!(find_claude_token("sk-ant-oat01-short").is_none());
    }
}
