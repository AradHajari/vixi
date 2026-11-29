//! Pairing this computer with the signed-in account: run `vixi-node login --json`, read the one-time code it reports, and hand
//! the code to the UI, which approves it with the person's session (`client.approveNode(code)`). The code is only ever emitted
//! for a process this app started; the node then stores its tokens and the supervisor (re)starts it. A helper that predates
//! `--json` is run again the old way and its human output is read instead. Every step is kept in `AppState.pairing_status`
//! and emitted as the `pairing` event, so the UI can also ask (`pair_status`) and never depends on one event arriving.

use crate::state::{state, AppState};
use crate::supervisor::{group, node_command, sidecar_path};
use serde::Serialize;
use serde_json::Value;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, Receiver};
use tauri::AppHandle;

/// Where the pairing is. `state`: "idle" (none yet), "starting" (waiting for a code), "code" (waiting for approval),
/// "approved" (the account approved; the node is saving its tokens), "done", "failed" (with `reason` and `message`), "cancelled".
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Status {
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Machine reason of a failure: `expired`, `upgrade_required`, another server code, or `failed`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Default for Status {
    fn default() -> Self {
        Self::of("idle")
    }
}

impl Status {
    pub fn of(state: &'static str) -> Self {
        Self { state, code: None, url: None, reason: None, message: None }
    }
    pub fn failed(reason: &str, message: &str) -> Self {
        Self { reason: Some(reason.to_owned()), message: Some(message.to_owned()), ..Self::of("failed") }
    }
}

/// Pairing codes look like `ABCD-2345`.
pub fn valid_code(c: &str) -> bool {
    let b: Vec<char> = c.chars().collect();
    let ok = |ch: &char| ch.is_ascii_alphanumeric();
    match b.len() {
        8 => b.iter().all(ok),
        9 => b[4] == '-' && b[..4].iter().all(ok) && b[5..].iter().all(ok),
        _ => false,
    }
}

/// One line of `vixi-node login` output, in either form.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    Code { code: String, url: Option<String> },
    Approved,
    Error { code: String, message: String },
    /// This helper does not know `--json` (argparse: "unrecognized arguments: --json").
    NoJson,
    Other,
}

/// The human line: "Approve in the Vixi app: Settings → Add a computer → code ABCD-2345".
pub fn parse_code(line: &str) -> Option<String> {
    let idx = line.find("code ")? + 5;
    let cand: String = line[idx..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    valid_code(&cand).then_some(cand)
}

/// `--json` prints one object per line (`{"event":"code"|"approved"|"error", ...}`); anything else is the human output.
pub fn parse_line(line: &str) -> Line {
    let l = line.trim();
    if l.starts_with('{') {
        if let Ok(v) = serde_json::from_str::<Value>(l) {
            let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
            return match v.get("event").and_then(Value::as_str) {
                Some("code") => match text("code").filter(|c| valid_code(c)) {
                    Some(code) => Line::Code { code, url: text("url") },
                    None => Line::Other,
                },
                Some("approved") => Line::Approved,
                Some("error") => Line::Error { code: text("code").unwrap_or_else(|| "failed".into()), message: text("message").unwrap_or_default() },
                _ => Line::Other,
            };
        }
    }
    if let Some(code) = parse_code(l) {
        return Line::Code { code, url: None };
    }
    if let Some(rest) = l.strip_prefix("Pairing failed: ") {
        let (code, message) = rest.split_once(": ").unwrap_or(("failed", rest));
        return Line::Error { code: code.trim().to_owned(), message: message.trim().to_owned() };
    }
    if l.starts_with("Paired as ") {
        return Line::Approved;
    }
    if l.contains("unrecognized arguments") && l.contains("--json") {
        return Line::NoJson;
    }
    Line::Other
}

/// What to tell the person for a failure the node (or the server through it) reported.
pub fn failure(code: &str, message: &str) -> Status {
    match code {
        "upgrade_required" => Status::failed(code, if message.is_empty() { "Your plan does not include another computer. Upgrade to connect this one." } else { message }),
        "expired" | "pairing_expired" => Status::failed("expired", "The code expired before it was approved. Try again."),
        _ if message.is_empty() => Status::failed(code, "Pairing did not finish. Check your internet connection and try again."),
        _ => Status::failed(code, message),
    }
}

pub fn computer_name() -> String {
    for k in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(v) = std::env::var(k) {
            if !v.trim().is_empty() {
                return v.trim().chars().take(60).collect();
            }
        }
    }
    if let Ok(o) = std::process::Command::new("hostname").output() {
        let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
        if !s.is_empty() {
            return s.chars().take(60).collect();
        }
    }
    "My computer".into()
}

fn set_status(app: &AppHandle, s: Status) {
    *state(app).pairing_status.lock().unwrap_or_else(|e| e.into_inner()) = s.clone();
    crate::windows::emit_chat_windows(app, "pairing", s.clone());
}

pub fn status(app: &AppHandle) -> Status {
    state(app).pairing_status.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Start `vixi-node login` and return its output, line by line (stdout and stderr together).
fn spawn_login(app: &AppHandle, bin: &Path, json: bool) -> Result<Receiver<String>, String> {
    let st = state(app);
    let mut cmd = node_command(&bin.to_path_buf(), &st.api.home);
    cmd.arg("login");
    if json {
        cmd.arg("--json");
    }
    cmd.args(["--api", st.env.api_url.as_str().trim_end_matches('/'), "--edge", st.env.edge_url.as_str().trim_end_matches('/')])
        // Plain http to the private addresses the person confirmed (server.rs checked them); the helper refuses it otherwise.
        .args(st.server.as_ref().filter(|s| s.origin.starts_with("http://")).map(|_| "--lan-http"))
        .args(["--name", &computer_name()])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Its own process group (Job Object on Windows): killing only the PyInstaller onefile launcher would orphan the Python
    // child, which keeps the pipes open, so the reader never ends and the pairing stays "in progress".
    group::prepare(&mut cmd);
    group::own_process_group(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("Could not start the Vixi AI helper: {}", e.kind()))?;
    let g = group::Group::adopt(&child);
    let (out, err) = (child.stdout.take(), child.stderr.take());
    *st.pairing.lock().unwrap_or_else(|e| e.into_inner()) = Some((child, g));

    let (tx, rx) = channel::<String>();
    for r in [out.map(|o| Box::new(o) as Box<dyn std::io::Read + Send>), err.map(|e| Box::new(e) as Box<dyn std::io::Read + Send>)].into_iter().flatten() {
        let tx = tx.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(r).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
    }
    Ok(rx)
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    let st = state(app);
    if st.pairing.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        return Err("Pairing is already in progress.".into());
    }
    let bin = sidecar_path().filter(|b| b.is_file()).ok_or("The Vixi AI helper is missing from this installation.")?;
    st.pairing_cancelled.store(false, Ordering::SeqCst);
    let rx = spawn_login(app, &bin, true)?;
    set_status(app, Status::of("starting"));
    let app = app.clone();
    std::thread::spawn(move || follow(app, bin, rx));
    Ok(())
}

/// Read the login's output to its end and report every step. Runs once more without `--json` for a helper that refuses the flag.
fn follow(app: AppHandle, bin: std::path::PathBuf, mut rx: Receiver<String>) {
    let mut json = true;
    loop {
        let mut shown = false;
        let mut no_json = false;
        let mut error: Option<(String, String)> = None;
        while let Ok(line) = rx.recv() {
            match parse_line(&line) {
                Line::Code { code, url } if !shown => {
                    shown = true;
                    set_status(&app, Status { code: Some(code), url, ..Status::of("code") });
                }
                Line::Approved if shown => {
                    let cur = status(&app);
                    if cur.state == "code" {
                        set_status(&app, Status { state: "approved", ..cur });
                    }
                }
                Line::Error { code, message } => error = Some((code, message)),
                Line::NoJson => no_json = true,
                _ => {}
            }
        }
        let st = state(&app);
        let exit = take_status(&st);
        let cancelled = st.pairing_cancelled.swap(false, Ordering::SeqCst);
        if json && no_json && !shown && !cancelled {
            log::info!("the helper does not know `login --json`: reading its plain output");
            json = false;
            match spawn_login(&app, &bin, false) {
                Ok(r) => {
                    rx = r;
                    continue;
                }
                Err(e) => {
                    set_status(&app, Status::failed("failed", &e));
                    return;
                }
            }
        }
        let next = match (cancelled, exit, error) {
            (true, _, _) | (_, None, _) => Status::of("cancelled"),
            (_, Some(s), _) if s.success() => {
                // Paired: the old "removed" marker goes, connecting is from now on an explicit click, and whoever runs the
                // node (launchd or this app) is asked again and restarted so it picks up the new tokens.
                st.api.clear_revoked();
                st.api.mark_setup_done();
                st.sup.restart();
                enable_autostart_once(&app);
                Status::of("done")
            }
            (_, _, Some((code, message))) => failure(&code, &message),
            (_, Some(s), None) if s.code() == Some(2) => failure("expired", ""),
            (_, Some(_), None) => failure("failed", ""),
        };
        set_status(&app, next);
        log::info!("pairing finished");
        return;
    }
}

/// After the first pairing, launch at login (minimized), so a reboot does not leave this computer offline until the app
/// is opened. Once only (a marker in the node home): turning it off afterwards is respected. Not for dev builds.
fn enable_autostart_once(app: &AppHandle) {
    if cfg!(debug_assertions) || !state(app).api.first_autostart() {
        return;
    }
    if let Err(e) = crate::cmds::enable_autostart(app) {
        log::info!("launch at login not enabled: {e}");
    }
}

fn take_status(st: &AppState) -> Option<std::process::ExitStatus> {
    let mut g = st.pairing.lock().unwrap_or_else(|e| e.into_inner());
    let (mut c, _group) = g.take()?;
    c.wait().ok()
}

/// "Cancel" in the UI: ends the login in the background (terminating waits up to three seconds), so the command returns now.
pub fn cancel(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || cancel_now(&state(&app)));
}

/// End a running login and its whole process tree: SIGTERM to its group, SIGKILL after three seconds (Job Object on Windows).
/// Also called when the app quits, so no orphaned login outlives it.
pub fn cancel_now(st: &AppState) {
    let mut g = st.pairing.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((c, group)) = g.as_mut() {
        st.pairing_cancelled.store(true, Ordering::SeqCst);
        group.terminate(c);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_code_in_the_node_output() {
        // The exact line python/hermes_node/src/hermes_node/cli.py prints.
        assert_eq!(parse_code("Approve in the Vixi app: Settings → Add a computer → code ABCD-2345").as_deref(), Some("ABCD-2345"));
        assert_eq!(parse_code("  Expires in 10 min. Waiting for approval…"), None);
        assert_eq!(parse_code("  [ tavix://pair?code=ABCD-2345 ]   (expires in 10 min)"), None);
        assert_eq!(parse_code("Pairing failed: no code available"), None);
    }

    #[test]
    fn code_shapes() {
        assert!(valid_code("ABCD-2345") && valid_code("ABCD2345"));
        assert!(!valid_code("ABCD-23?5") && !valid_code("ABC-2345") && !valid_code(""));
    }

    #[test]
    fn reads_json_events_and_falls_back_to_the_plain_output() {
        assert_eq!(
            parse_line(r#"{"event":"code","code":"ABCD-2345","url":"https://vixi.example/app/connections?pair=ABCD-2345"}"#),
            Line::Code { code: "ABCD-2345".into(), url: Some("https://vixi.example/app/connections?pair=ABCD-2345".into()) }
        );
        assert_eq!(parse_line(r#"{"event":"code","code":"<script>"}"#), Line::Other);
        assert_eq!(parse_line(r#"{"event":"approved","deviceId":"d1"}"#), Line::Approved);
        assert_eq!(
            parse_line(r#"{"event":"error","code":"upgrade_required","message":"Free allows one computer."}"#),
            Line::Error { code: "upgrade_required".into(), message: "Free allows one computer.".into() }
        );
        assert_eq!(parse_line(r#"{"event":"later","x":1}"#), Line::Other);
        assert_eq!(parse_line("Approve in the Vixi app: Settings → Add a computer → code ABCD-2345"), Line::Code { code: "ABCD-2345".into(), url: None });
        assert_eq!(parse_line("Paired as 'Mac' (device d1). Start it with: vixi-node run"), Line::Approved);
        assert_eq!(
            parse_line("Pairing failed: upgrade_required: Free allows one computer."),
            Line::Error { code: "upgrade_required".into(), message: "Free allows one computer.".into() }
        );
        assert_eq!(parse_line("vixi-node: error: unrecognized arguments: --json"), Line::NoJson);
        assert_eq!(parse_line("usage: vixi-node [-h] [--home HOME]"), Line::Other);
    }

    #[test]
    fn failures_keep_their_reason_and_get_plain_words() {
        let up = failure("upgrade_required", "Free allows one computer.");
        assert_eq!((up.state, up.reason.as_deref(), up.message.as_deref()), ("failed", Some("upgrade_required"), Some("Free allows one computer.")));
        assert_eq!(failure("pairing_expired", "x").reason.as_deref(), Some("expired"));
        assert!(failure("network", "").message.unwrap().contains("internet"));
        let v = serde_json::to_value(Status { code: Some("ABCD-2345".into()), ..Status::of("code") }).unwrap();
        assert_eq!(v, serde_json::json!({"state": "code", "code": "ABCD-2345"}));
    }
}
