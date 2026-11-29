//! The Computer page's backend: everything it shows and changes goes through the node's local API (permissions, allowed
//! apps, approval, stop/resume) or the `vixi-node workspaces` CLI (folders), with the Touch ID proofs the node demands for
//! anything that weakens protection. The web view only ever sees the result.

use crate::approver::{b64u, enroll_message, op_message, params_text, SignError};
use crate::nodeapi::ApiError;
use crate::state::state;
use crate::supervisor::{node_command, sidecar_path};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

type R<T> = Result<T, String>;

/// Mirror of `NEVER_ALLOW_HARD` / `NEVER_ALLOW_PREFIXES` in python/hermes_node/src/hermes_node/tools/computer/driver.py (lowercase):
/// Vixi's own app and driver, never allowable (docs/AUTO-MODE.md). Protected apps (Finder, Terminal, PowerShell, Keychain…) can be
/// allowed; the node asks before every action in them unless an Auto chat allows `protected_apps`. A unit test parses driver.py and
/// fails when the two drift. The node stays the authority: it drops these silently anyway.
pub const NEVER_ALLOW: &[&str] = &["com.trycua.driver", "dev.tavix.mac"];
pub const NEVER_ALLOW_PREFIXES: &[&str] = &["dev.tavix.", "com.tavix.", "dev.hermes.", "com.hermes.", "com.trycua.", "app.tavix."];

pub fn never_allowed(id: &str) -> bool {
    let low = id.to_ascii_lowercase();
    NEVER_ALLOW.contains(&low.as_str()) || NEVER_ALLOW_PREFIXES.iter().any(|p| low.starts_with(p))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
    pub never: bool,
}

/// Apps the person can allow: every .app in the standard folders with a bundle id (macOS). Windows/Linux: the node lists them
/// (`installed_apps`), so this scan is empty there.
#[cfg(not(target_os = "macos"))]
pub fn scan_installed_apps() -> Vec<InstalledApp> {
    vec![]
}

#[cfg(target_os = "macos")]
pub fn scan_installed_apps() -> Vec<InstalledApp> {
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", &format!("{home}/Applications")].map(PathBuf::from);
        let mut seen = BTreeSet::new();
        let mut out = vec![];
        for d in dirs {
            let Ok(rd) = std::fs::read_dir(&d) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("app") {
                    continue;
                }
                if let Some(app) = read_bundle(&p) {
                    if seen.insert(app.id.to_ascii_lowercase()) {
                        out.push(app);
                    }
                }
            }
        }
        out.sort_by_key(|a| a.name.to_lowercase());
        out
    }
}

/// The apps the Computer page lists. macOS scans its own folders; Windows and Linux ask the node (`apps.installed`), which lists them
/// through cua-driver (Start-Menu and Store apps, XDG desktop entries) under the ids it enforces, with its own never-allow flags.
fn installed_apps(app: &AppHandle) -> Vec<InstalledApp> {
    if cfg!(target_os = "macos") {
        return scan_installed_apps();
    }
    match state(app).api.request("apps.installed", json!({}), Duration::from_secs(45)) {
        Ok(v) => parse_node_apps(&v),
        Err(_) => vec![],
    }
}

/// `{"apps": [{"id", "name", "never"}]}` from the node -> rows (anything malformed is skipped).
pub fn parse_node_apps(v: &Value) -> Vec<InstalledApp> {
    v.get("apps")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    let id = x.get("id")?.as_str()?.to_owned();
                    let name = x.get("name").and_then(Value::as_str).unwrap_or(&id).to_owned();
                    let never = x.get("never").and_then(Value::as_bool).unwrap_or(false) || never_allowed(&id);
                    Some(InstalledApp { id, name, never })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn read_bundle(app: &Path) -> Option<InstalledApp> {
    let v = plist::Value::from_file(app.join("Contents/Info.plist")).ok()?;
    let d = v.as_dictionary()?;
    let id = d.get("CFBundleIdentifier")?.as_string()?.to_owned();
    if id.is_empty() || !id.contains('.') {
        return None;
    }
    let name = d.get("CFBundleDisplayName").or_else(|| d.get("CFBundleName")).and_then(|n| n.as_string()).map(str::to_owned)
        .unwrap_or_else(|| app.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| id.clone()));
    Some(InstalledApp { never: never_allowed(&id), id, name })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    pub path: String,
    pub enabled: bool,
}

/// The node knows only the folders that are on. Folders the person switched off are remembered here so the toggle can bring them
/// back; the page lists both.
pub fn merge_folders(on: &[String], off: &BTreeSet<String>) -> Vec<Folder> {
    let mut v: Vec<Folder> = on.iter().map(|p| Folder { path: p.clone(), enabled: true }).collect();
    v.extend(off.iter().filter(|p| !on.contains(p)).map(|p| Folder { path: p.clone(), enabled: false }));
    v
}

fn off_file(app: &AppHandle) -> PathBuf {
    state(app).log_dir.parent().map(|p| p.join("folders-off.json")).unwrap_or_else(|| PathBuf::from("folders-off.json"))
}
fn read_off(app: &AppHandle) -> BTreeSet<String> {
    std::fs::read_to_string(off_file(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
fn write_off(app: &AppHandle, s: &BTreeSet<String>) {
    if let Some(p) = off_file(app).parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let _ = std::fs::write(off_file(app), serde_json::to_string(s).unwrap_or_default());
}

fn run_cli(home: &Path, args: &[&str]) -> R<(i32, String)> {
    let bin = sidecar_path().filter(|b| b.is_file()).ok_or("The Vixi AI helper is missing from this installation.")?;
    let out = node_command(&bin, home).args(args).stderr(std::process::Stdio::null()).output().map_err(|e| e.kind().to_string())?;
    Ok((out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stdout).into_owned()))
}

pub fn parse_workspaces(out: &str) -> Vec<String> {
    out.lines().map(str::trim).filter(|l| !l.is_empty() && *l != "(no workspaces)").map(str::to_owned).collect()
}

fn api_err(e: ApiError) -> String {
    e.to_string()
}

/// Ask without a proof first (removing an app or turning protection ON needs none); if the node says it needs one, sign and retry.
pub(crate) fn with_proof(app: &AppHandle, op: &str, ptext: &str, reason: &str, fields: Value) -> R<Value> {
    let st = state(app);
    let t = Duration::from_secs(15);
    match st.api.request(op, fields.clone(), t) {
        Err(ApiError::Refused { code, .. }) if code == "proof_required" => {
            let signer = st.signer.as_ref().ok_or("This computer's approval key is not set up yet. Open the Computer page and turn on approvals.")?;
            let ch = st.api.request("approver.challenge", json!({}), t).map_err(api_err)?;
            let challenge = ch.get("challenge").and_then(Value::as_str).ok_or("The helper sent no challenge.")?.to_owned();
            let ts = crate::approvals::now_s();
            let sig = match signer.sign(&op_message(op, ptext, &challenge, ts), reason) {
                Ok(s) => s,
                Err(SignError::Cancelled) => return Err("cancelled".into()),
                Err(e) => return Err(e.to_string()),
            };
            let mut f = fields;
            f["proof"] = json!({"challenge": challenge, "ts": ts, "sig": b64u(&sig)});
            st.api.request(op, f, t).map_err(api_err)
        }
        other => other.map_err(api_err),
    }
}

/// First launch: one Touch ID prompt enrols this computer's key (the node checks that the key signed its challenge).
pub fn enroll(app: &AppHandle) -> R<()> {
    let st = state(app);
    let signer = st.signer.as_ref().ok_or("This computer has no secure approval key.")?;
    let t = Duration::from_secs(15);
    let status = st.api.request("status", json!({"fresh": false}), t).map_err(api_err)?;
    let node_id = status.get("node_id").and_then(Value::as_str).ok_or("The helper did not say who it is.")?.to_owned();
    let pubkey = signer.public_key().map_err(|e| e.to_string())?;
    let ch = st.api.request("approver.challenge", json!({}), t).map_err(api_err)?;
    let challenge = ch.get("challenge").and_then(Value::as_str).ok_or("The helper sent no challenge.")?.to_owned();
    let ts = crate::approvals::now_s();
    let sig = signer.sign(&enroll_message(&node_id, &challenge, &pubkey, ts), "Set up Vixi AI to ask for your Touch ID before Vixi acts on this computer");
    let sig = match sig {
        Ok(s) => s,
        Err(SignError::Cancelled) => return Err("cancelled".into()),
        Err(e) => return Err(e.to_string()),
    };
    st.api.request("approver.enroll", json!({"public_key": pubkey, "challenge": challenge, "ts": ts, "sig": b64u(&sig)}), t).map_err(api_err)?;
    Ok(())
}

#[tauri::command]
pub async fn approver_enroll(app: AppHandle) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || enroll(&app)).await.map_err(|e| e.to_string())?
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ComputerState {
    reachable: bool,
    paired: bool,
    node_id: Option<String>,
    name: String,
    accessibility: bool,
    screen_recording: bool,
    installed: bool,
    approval: bool,
    stopped: bool,
    allowed: Vec<String>,
    apps: Vec<InstalledApp>,
    folders: Vec<Folder>,
    accessed_today: Vec<String>,
    /// Browsers Vixi may use on this computer (`Config.browsers` on the node: "safari" when its switch is on).
    browsers: Vec<String>,
    /// "ready" | "needs_enrolment" | "mismatch" | "unsupported" | "no_key"
    approver: String,
    /// The account removed this computer (`revoked.json`): the helper stays down until it is connected again.
    revoked: bool,
    /// First-ever setup: never paired here and never removed, so the app may connect this computer without asking.
    auto_connect: bool,
    /// The supervisor's state ("running", "external", "starting", "backoff", "paused", "missing", "revoked", "unpaired", "stopped").
    helper: Option<crate::supervisor::SupState>,
    /// The node's connection to Vixi, in its own words (Contract F `link`), while its local API answers.
    link: Option<Value>,
    /// The account device this computer was paired as (None before pairing, or with a node that never recorded it).
    device_id: Option<String>,
}

/// The node's `link` report: from its live status when it has one, else `link.json` (trusted only while the node answers, which
/// is when callers pass a status).
pub fn link_of(status: Option<&Value>, api: &crate::nodeapi::NodeApi) -> Option<Value> {
    let status = status?;
    status.get("link").filter(|l| l.is_object()).cloned().or_else(|| api.link())
}

pub fn approver_state(status: Option<&Value>, my_key_id: Option<&str>, has_signer: bool) -> &'static str {
    let Some(a) = status.and_then(|s| s.get("approver")) else { return "unsupported" };
    if !has_signer {
        return "no_key";
    }
    if a.get("enrolled").and_then(Value::as_bool) != Some(true) {
        return "needs_enrolment";
    }
    if my_key_id.is_some() && a.get("key_id").and_then(Value::as_str) == my_key_id { "ready" } else { "mismatch" }
}

/// "Calculator · typed 12" for the last actions of the last day, newest last. No clock formatting here: the page shows lines.
pub fn accessed_today(activity: &Value, now: f64) -> Vec<String> {
    let rows = activity.as_array().cloned().unwrap_or_default();
    let mut out: Vec<String> = rows
        .iter()
        .filter(|r| r.get("ts").and_then(Value::as_f64).is_some_and(|t| now - t < 86_400.0))
        .filter_map(|r| {
            let tool = r.get("tool").and_then(Value::as_str)?;
            let sum = r.get("summary").and_then(Value::as_str).unwrap_or("");
            Some(format!("{tool} · {}", sum.chars().take(80).collect::<String>()))
        })
        .collect();
    let n = out.len();
    out.drain(..n.saturating_sub(8));
    out
}

/// The light form (the default: what the banner and the host poll) is a few file checks and one local `status` call. `full: true`
/// (a page that lists apps and folders) also runs the workspaces CLI, scans the installed apps and reads today's activity.
/// `fresh: true` (only while a visible screen asks the person to grant a permission) makes the node probe macOS permissions now
/// instead of answering from its cache (items 21/69).
#[tauri::command]
pub async fn computer_state(app: AppHandle, full: Option<bool>, fresh: Option<bool>) -> ComputerState {
    tauri::async_runtime::spawn_blocking(move || build_state(&app, full.unwrap_or(false), fresh.unwrap_or(false))).await.unwrap_or_default()
}

fn build_state(app: &AppHandle, full: bool, fresh: bool) -> ComputerState {
    let st = state(app);
    let t = Duration::from_secs(5);
    let paired = st.api.paired();
    let revoked = st.api.revoked();
    let mut s = ComputerState { paired, revoked, auto_connect: !paired && !revoked && !st.api.setup_done(), helper: Some(st.sup.state()), ..Default::default() };
    s.device_id = if paired { st.api.device_id() } else { None };
    if full {
        let on: Vec<String> = run_cli(&st.api.home, &["workspaces", "list"]).map(|(_, o)| parse_workspaces(&o)).unwrap_or_default();
        s.folders = merge_folders(&on, &read_off(app));
        s.apps = installed_apps(app);
    }
    let status = st.api.request("status", json!({ "fresh": fresh }), t).ok();
    s.link = link_of(status.as_ref(), &st.api);
    if let Some(v) = &status {
        s.reachable = true;
        s.node_id = v.get("node_id").and_then(Value::as_str).map(str::to_owned);
        s.name = v.get("name").and_then(Value::as_str).unwrap_or("This computer").to_owned();
        let c = v.get("computer").cloned().unwrap_or(Value::Null);
        let b = |k: &str| c.get(k).and_then(Value::as_bool).unwrap_or(false);
        s.accessibility = c.pointer("/permissions/accessibility").and_then(Value::as_bool).unwrap_or(false);
        s.screen_recording = c.pointer("/permissions/screen_recording").and_then(Value::as_bool).unwrap_or(false);
        s.installed = b("installed");
        s.approval = b("approval");
        s.stopped = b("stopped");
        s.browsers = strings(v.get("browsers"));
        s.allowed = c.get("apps").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        if full {
            if let Ok(a) = st.api.request("activity", json!({}), t) {
                s.accessed_today = accessed_today(&a, now_f());
            }
        }
    }
    let key_id = st.signer.as_ref().and_then(|g| g.public_key().ok()).and_then(|k| crate::approver::key_id(&k));
    s.approver = approver_state(status.as_ref(), key_id.as_deref(), st.signer.is_some()).to_owned();
    s
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default()
}

fn now_f() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

fn current_allowed(app: &AppHandle) -> R<Vec<String>> {
    let v = state(app).api.request("status", json!({"fresh": false}), Duration::from_secs(5)).map_err(api_err)?;
    Ok(v.pointer("/computer/apps").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default())
}

fn set_apps(app: &AppHandle, apps: &[String], reason: &str) -> R<Vec<String>> {
    let v = with_proof(app, "apps.set", &params_text("apps.set", apps, false), reason, json!({"apps": apps}))?;
    Ok(v.get("apps").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default())
}

#[tauri::command]
pub async fn computer_set_app(app: AppHandle, app_id: String, allowed: bool) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        if allowed && never_allowed(&app_id) {
            return Err("That app can never be allowed.".to_string());
        }
        let mut cur = current_allowed(&app)?;
        cur.retain(|a| !a.eq_ignore_ascii_case(&app_id));
        if allowed {
            cur.push(app_id);
        }
        set_apps(&app, &cur, "Let Vixi use these apps on this computer").map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Everything that can be allowed. The node drops the apps it never allows; the page is told how many that was.
#[tauri::command]
pub async fn computer_allow_all(app: AppHandle) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let all: Vec<String> = installed_apps(&app).into_iter().map(|a| a.id).collect();
        let got = set_apps(&app, &all, "Let Vixi use all apps on this computer")?;
        Ok(json!({"allowed": got.len(), "never": all.len().saturating_sub(got.len())}))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings → "Full access to this computer": `policy.terminal_confinement` in the node's config.json. "strict" (default) boxes
/// every shell command into the allowed folders; "off" lets Vixi's terminal and files reach everything the person can. Nothing the
/// agent can reach writes this: only this command, after the person confirms in a native dialog (the node reads it at start, so it
/// restarts afterwards).
fn confinement_path(app: &AppHandle) -> PathBuf {
    state(app).api.home.join("config.json")
}

#[tauri::command]
pub async fn computer_full_access_get(app: AppHandle) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::read_to_string(confinement_path(&app)).ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.pointer("/policy/terminal_confinement").and_then(Value::as_str).map(|m| m == "off"))
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn computer_full_access_set(app: AppHandle, on: bool) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        if on {
            use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind};
            let ok = app.dialog().message("Vixi will be able to run any command and read or change any file on this computer that you can, including your passwords' keychain and SSH keys. Only turn this on if you trust what Vixi is asked to do. You can turn it off again here at any time.")
                .title("Give Vixi full access to this computer?").kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Turn on".into(), "Cancel".into())).blocking_show();
            if !ok { return Err("cancelled".to_string()); }
        }
        let path = confinement_path(&app);
        let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let mut v: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        v["policy"]["terminal_confinement"] = json!(if on { "off" } else { "strict" });
        let out = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, out).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)); }
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        restart_node(&app);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_set_approval(app: AppHandle, on: bool) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let reason = if on { "Ask before Vixi acts on this computer" } else { "Stop asking before Vixi acts on this computer" };
        with_proof(&app, "approval.set", &params_text("approval.set", &[], on), reason, json!({"on": on})).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings → "Run Vixi on this computer" (docs/perf/on-device-offload.md): the node's on-device runner. `None` while the
/// helper is not running (or is too old to have a runner).
#[tauri::command]
pub async fn runner_status(app: AppHandle) -> Option<Value> {
    tauri::async_runtime::spawn_blocking(move || state(&app).api.request("runner.status", json!({}), Duration::from_secs(5)).ok()).await.ok().flatten()
}

#[tauri::command]
pub async fn runner_set(app: AppHandle, on: bool) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        state(&app).api.request("runner.set", json!({"on": on}), Duration::from_secs(10))
            .map_err(|e| if e.to_string().contains("unknown op") { "Update the Vixi AI app to run Vixi on this computer.".to_string() } else { api_err(e) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings → Coding agents → API key (docs: qa-archive/software-factory/SETTINGS-AGENTS-API.md). The key goes from the page to
/// the node over the local socket and into the Keychain-backed store there; it is never logged, returned or sent to the cloud.
fn coder_op(app: &AppHandle, op: &str, fields: Value, secs: u64) -> R<Value> {
    state(app).api.request(op, fields, Duration::from_secs(secs))
        .map_err(|e| if e.to_string().contains("unknown op") { "Update the Vixi AI app to add API keys.".to_string() } else { api_err(e) })
}

#[tauri::command]
pub async fn coding_keys(app: AppHandle) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || coder_op(&app, "coder.keys", json!({}), 5)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn coding_key_set(app: AppHandle, agent: String, key: String) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || coder_op(&app, "coder.set_key", json!({"agent": agent, "key": key}), 10)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn coding_key_clear(app: AppHandle, agent: String) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || coder_op(&app, "coder.clear_key", json!({"agent": agent}), 10)).await.map_err(|e| e.to_string())?
}

/// The live test: a tiny real turn through the tool with the saved key in its environment (up to ~40 s).
#[tauri::command]
pub async fn coding_key_check(app: AppHandle, agent: String) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || coder_op(&app, "coder.check", json!({"agent": agent}), 60)).await.map_err(|e| e.to_string())?
}

/// The page's loopback bridge to the node's factory ops: the node starts it on demand; the page gets its URL and token here.
#[tauri::command]
pub async fn factory_bridge(app: AppHandle, origin: String) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || coder_op(&app, "factory.bridge", json!({"origins": [origin]}), 10)).await.map_err(|e| e.to_string())?
}

/// Settings → "Prefer this computer": placement rank 1 when several of the person's computers are on
/// (docs/handoffs/multi-device.md §2).
#[tauri::command]
pub async fn runner_set_preferred(app: AppHandle, preferred: bool) -> R<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        // Only `preferred`: the node keeps its own on/off when `on` is absent (local_api.py runner.set). Reading the status
        // first and sending it back would switch a stopped runner on whenever that read failed.
        state(&app).api.request("runner.set", json!({"preferred": preferred}), Duration::from_secs(10))
            .map_err(|e| if e.to_string().contains("unknown op") { "Update the Vixi AI app to use this.".to_string() } else { api_err(e) })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_stop(app: AppHandle) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || state(&app).api.request("stop", json!({}), Duration::from_secs(10)).map(|_| ()).map_err(api_err)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_resume(app: AppHandle) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || with_proof(&app, "resume", "", "Let Vixi control this computer again", json!({})).map(|_| ())).await.map_err(|e| e.to_string())?
}

fn restart_node(app: &AppHandle) {
    state(app).sup.restart(); // the node advertises its browsers when it connects; the supervisor also restarts a launchd-run node
}

/// The Safari switch (Connections → Safari in the app). Turning it on weakens protection, so the node asks for a Touch ID
/// proof when an approval key is enrolled; off needs none. The node advertises its browsers when it connects, so it is
/// restarted afterwards. Returns the browsers now on.
#[tauri::command]
pub async fn computer_set_browser(app: AppHandle, browser: String, on: bool) -> R<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        // "vixi-chrome": the helper's own Chrome window, driven without the extension (hermes_node/tools/chrome_cdp.py).
        let label = match browser.as_str() {
            "safari" => "Safari",
            "vixi-chrome" => "its own Chrome window",
            _ => return Err("Only Safari or the Vixi Chrome window can be switched on here.".to_string()),
        };
        let reason = if on { format!("Let Vixi use {label}") } else { format!("Stop Vixi using {label}") };
        let ptext = params_text("browsers.set", std::slice::from_ref(&browser), on);
        let v = with_proof(&app, "browsers.set", &ptext, &reason, json!({"browser": browser, "on": on}))
            .map_err(|e| if e.contains("unknown op") || e.contains("browsers.set needs one of") { format!("Update the Vixi AI app to turn on {label}.") } else { e })?;
        restart_node(&app);
        // Turning Safari on is when Vixi asks for Automation → Safari: macOS's prompt, and the Automation page unless it is already allowed.
        #[cfg(target_os = "macos")]
        if on && browser == "safari" {
            crate::helper_mac::request_safari_automation();
        }
        Ok(strings(v.get("browsers")))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_add_folder(app: AppHandle) -> R<Option<Folder>> {
    let a2 = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || a2.dialog().file().set_title("Choose a folder Vixi may work in").blocking_pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()) else { return Ok(None) };
    change_folder(&app, true, &path).await?;
    let mut off = read_off(&app);
    if off.remove(&path) {
        write_off(&app, &off);
    }
    Ok(Some(Folder { path, enabled: true }))
}

async fn change_folder(app: &AppHandle, add: bool, path: &str) -> R<()> {
    if path.trim().is_empty() || path.len() > 4096 {
        return Err("Choose a folder.".into());
    }
    let (home, path) = (state(app).api.home.clone(), path.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        let (code, out) = run_cli(&home, &["workspaces", if add { "add" } else { "remove" }, &path])?;
        if code != 0 {
            return Err(out.trim().to_owned());
        }
        Ok(()) // the running node reloads config.json by itself on its next call
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_set_folder(app: AppHandle, path: String, enabled: bool) -> R<()> {
    change_folder(&app, enabled, &path).await?;
    let mut off = read_off(&app);
    if enabled { off.remove(&path); } else { off.insert(path); }
    write_off(&app, &off);
    Ok(())
}

#[tauri::command]
pub async fn computer_remove_folder(app: AppHandle, path: String) -> R<()> {
    let _ = change_folder(&app, false, &path).await; // may already be off
    let mut off = read_off(&app);
    off.remove(&path);
    write_off(&app, &off);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_list_matches_the_nodes_policy_file() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../python/hermes_node/src/hermes_node/tools/computer/driver.py");
        let src = std::fs::read_to_string(&path).expect("driver.py");
        let src = src.as_str();
        let start = src.find("NEVER_ALLOW_HARD = {").expect("NEVER_ALLOW_HARD") + "NEVER_ALLOW_HARD = {".len();
        let body = &src[start..start + src[start..].find('}').unwrap()];
        let mut py: Vec<String> = body
            .lines()
            .map(|l| l.split('#').next().unwrap_or(""))
            .flat_map(|l| l.split(',').map(|x| x.trim().trim_matches('"').to_owned()).collect::<Vec<_>>())
            .filter(|x| !x.is_empty())
            .collect();
        py.sort();
        let mut rs: Vec<String> = NEVER_ALLOW.iter().map(|s| s.to_string()).collect();
        rs.sort();
        assert_eq!(rs, py, "NEVER_ALLOW drifted from driver.py");
        let pstart = src.find("NEVER_ALLOW_PREFIXES = (").unwrap() + "NEVER_ALLOW_PREFIXES = (".len();
        let pbody = &src[pstart..pstart + src[pstart..].find(')').unwrap()];
        let mut pp: Vec<String> = pbody.split(',').map(|x| x.trim().trim_matches('"').to_owned()).filter(|x| !x.is_empty()).collect();
        pp.sort();
        let mut pr: Vec<String> = NEVER_ALLOW_PREFIXES.iter().map(|s| s.to_string()).collect();
        pr.sort();
        assert_eq!(pr, pp);
    }

    #[test]
    fn node_app_rows_keep_the_nodes_ids_and_never_flags() {
        let v = json!({"apps": [{"id": "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", "name": "Notepad", "never": false},
                                {"id": "regedit.exe", "name": "Registry Editor", "never": true}, {"name": "no id"},
                                {"id": "dev.tavix.desktop", "name": "Vixi AI"}]});
        let rows = parse_node_apps(&v);
        assert_eq!(rows.len(), 3);
        assert!(!rows[0].never && rows[0].name == "Notepad");
        assert!(rows[1].never && rows[2].never);
    }

    #[test]
    fn never_allowed_is_case_insensitive_and_prefix_aware() {
        assert!(never_allowed("Dev.Tavix.Mac") && never_allowed("com.trycua.driver"));
        assert!(never_allowed("dev.tavix.desktop"));
        assert!(!never_allowed("com.apple.Finder"));       // protected, not hard: allowable, the node asks (docs/AUTO-MODE.md)
        assert!(!never_allowed("com.apple.calculator"));
    }

    #[test]
    fn folders_off_are_listed_after_the_ones_on() {
        let off: BTreeSet<String> = ["/b".to_string(), "/a".to_string()].into();
        assert_eq!(merge_folders(&["/a".into(), "/c".into()], &off), vec![
            Folder { path: "/a".into(), enabled: true }, Folder { path: "/c".into(), enabled: true }, Folder { path: "/b".into(), enabled: false }]);
        assert_eq!(parse_workspaces("(no workspaces)\n"), Vec::<String>::new());
        assert_eq!(parse_workspaces("/x\n\n /y \n"), ["/x", "/y"]);
    }

    #[test]
    fn approver_state_follows_the_nodes_view_of_the_key() {
        let st = |enrolled: bool, id: &str| json!({"approver": {"enrolled": enrolled, "required": true, "key_id": id}});
        assert_eq!(approver_state(None, None, true), "unsupported");
        assert_eq!(approver_state(Some(&st(false, "")), Some("k"), false), "no_key");
        assert_eq!(approver_state(Some(&st(false, "")), Some("k"), true), "needs_enrolment");
        assert_eq!(approver_state(Some(&st(true, "k")), Some("k"), true), "ready");
        assert_eq!(approver_state(Some(&st(true, "other")), Some("k"), true), "mismatch");
    }

    #[test]
    fn accessed_today_keeps_the_last_day_and_the_last_eight() {
        let rows: Vec<Value> = (0..12).map(|i| json!({"ts": 99_000.0 + i as f64, "tool": "click", "summary": format!("n{i}")})).chain([json!({"ts": 1.0, "tool": "old", "summary": "x"})]).collect();
        let out = accessed_today(&Value::Array(rows), 100_000.0);
        assert_eq!(out.len(), 8);
        assert_eq!(out.last().unwrap(), "click · n11");
        assert!(!out.iter().any(|l| l.starts_with("old")));
    }
}
