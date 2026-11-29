//! Client for the node's local control API (python/hermes_node/src/hermes_node/local_api.py): JSON lines over
//! `<home>/node.sock` (Unix) or, when the node publishes one (`<home>/node.endpoint`, the Windows form), loopback TCP.
//! Every op except `ping` carries the per-start token from `<home>/control.token`. The token is read here, in Rust, on
//! every request: the web view never sees it.

use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// Operations the shell may send. Anything else is refused before it reaches the node.
pub const ALLOWED_OPS: &[&str] = &[
    "ping", "status", "activity", "apps.set", "apps.untrust", "approval.set", "stop", "resume", "approvals.list", "approvals.resolve",
    "approver.challenge", "approver.enroll", "apps.installed", "runner.status", "runner.set", "browsers.set",
    "coder.keys", "coder.set_key", "coder.clear_key", "coder.check", "factory.bridge",
];

#[derive(Debug, Deserialize)]
struct Endpoint {
    host: String,
    port: u16,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ApiError {
    /// No node is listening (not started, or still starting).
    NotRunning,
    /// The node answered `ok: false`.
    Failed(String),
    /// The node refused with a machine code (`proof_required`, `approver_not_enrolled`, `signature_invalid`, ...).
    Refused { code: String, message: String },
    /// Anything else: bad JSON, timeouts, refused op.
    Other(String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::NotRunning => write!(f, "The Vixi AI helper is not running."),
            ApiError::Failed(m) | ApiError::Other(m) | ApiError::Refused { message: m, .. } => write!(f, "{m}"),
        }
    }
}

/// `$HERMES_NODE_HOME`, else the folder the Mac app already uses on macOS (`~/Library/Application Support/Tavix/node`, so a
/// paired Mac stays paired), else `%APPDATA%\Vixi\node` on Windows, else `~/.hermes-node`: the node's own default.
pub fn default_home() -> PathBuf {
    if let Some(h) = std::env::var_os("HERMES_NODE_HOME").filter(|h| !h.is_empty()) {
        return PathBuf::from(h);
    }
    // Windows: `%APPDATA%\Vixi\node`, the node's own default (python/hermes_node osutil.default_home), so
    // `vixi-node chat` in a terminal finds the app's pairing.
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA").filter(|a| !a.is_empty()) {
            return PathBuf::from(appdata).join("Vixi").join("node");
        }
    }
    let base = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default();
    if cfg!(target_os = "macos") {
        return base.join("Library/Application Support/Tavix/node");
    }
    base.join(".hermes-node")
}

/// Marker file in the node home, written by this app only (the node ignores it).
const SETUP_DONE: &str = "setup-done";
/// Launch at login was switched on once, after the first pairing; later the person's own choice (Settings) stands.
const AUTOSTART_SET: &str = "autostart-set";

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// The node's own default control API (python/hermes_node config.py DEFAULT_API), used when config.json names none.
const NODE_DEFAULT_API: &str = "https://api.tavix.dev";

#[derive(Clone, Debug)]
pub struct NodeApi {
    pub home: PathBuf,
    /// The cloud this build talks to. The node home does not depend on the channel, so a staging (or prod) build would
    /// otherwise run a node paired with the other cloud: such a pairing counts as not paired here.
    pub expect_api: Option<String>,
}

impl NodeApi {
    pub fn new(home: PathBuf) -> Self {
        Self { home, expect_api: None }
    }

    pub fn for_api(mut self, api_url: &str) -> Self {
        self.expect_api = Some(api_url.trim_end_matches('/').to_owned());
        self
    }

    /// Paired with this build's cloud: the node's tokens are in `tokens.json`, or in the Keychain with the `paired.json`
    /// marker next to them, and its config.json names the same API (see `expect_api`).
    pub fn paired(&self) -> bool {
        (self.home.join("tokens.json").is_file() || self.home.join("paired.json").is_file()) && !self.other_cloud()
    }

    /// The node home is paired with another cloud than this build's (a staging build on a prod-paired computer, or the
    /// reverse). The node is then not started, and a new pairing replaces that one.
    pub fn other_cloud(&self) -> bool {
        let Some(want) = self.expect_api.as_deref() else { return false };
        let raw = std::fs::read_to_string(self.home.join("config.json")).unwrap_or_default();
        let have = serde_json::from_str::<Value>(&raw).ok()
            .and_then(|v| v.get("api_url").and_then(Value::as_str).map(|s| s.trim_end_matches('/').to_owned()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| NODE_DEFAULT_API.to_owned());
        have != want
    }

    /// The account removed this computer: the node wrote `revoked.json` and exited. It must not be started again until a
    /// new pairing deletes the file.
    pub fn revoked(&self) -> bool {
        self.home.join("revoked.json").is_file()
    }

    pub fn clear_revoked(&self) {
        let _ = std::fs::remove_file(self.home.join("revoked.json"));
    }

    /// The account device id this computer was paired as (`deviceId` in `paired.json`, else in `tokens.json`; only that field is
    /// read). The banner checks it against the account's devices to tell whether THIS computer is still linked (items 29/77).
    pub fn device_id(&self) -> Option<String> {
        ["paired.json", "tokens.json"].iter().find_map(|f| {
            let raw = std::fs::read_to_string(self.home.join(f)).ok()?;
            let v = serde_json::from_str::<Value>(&raw).ok()?;
            v.get("deviceId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned)
        })
    }

    /// `link.json`: the running node's own view of its connection to Vixi (state, last error, next retry). None with a node
    /// that does not write it yet. It is only as fresh as the node: callers trust it while the local API answers.
    pub fn link(&self) -> Option<Value> {
        let raw = std::fs::read_to_string(self.home.join("link.json")).ok()?;
        serde_json::from_str::<Value>(&raw).ok().filter(Value::is_object)
    }

    /// This computer was paired at least once (or the person removed it): from then on connecting is an explicit click.
    pub fn setup_done(&self) -> bool {
        self.home.join(SETUP_DONE).is_file()
    }

    /// True exactly once per node home: the first pairing turns on launch at login, a later one leaves it as the person set it.
    pub fn first_autostart(&self) -> bool {
        let p = self.home.join(AUTOSTART_SET);
        if p.is_file() {
            return false;
        }
        let _ = std::fs::create_dir_all(&self.home);
        std::fs::write(&p, b"1\n").is_ok()
    }

    pub fn mark_setup_done(&self) {
        if !self.setup_done() {
            let _ = std::fs::create_dir_all(&self.home);
            let _ = std::fs::write(self.home.join(SETUP_DONE), b"1\n");
        }
    }

    fn control_token(&self) -> Option<String> {
        std::fs::read_to_string(self.home.join("control.token")).ok().map(|t| t.trim().to_owned()).filter(|t| !t.is_empty())
    }

    /// Send one request and wait for its answer.
    pub fn request(&self, op: &str, fields: Value, timeout: Duration) -> Result<Value, ApiError> {
        if !ALLOWED_OPS.contains(&op) {
            return Err(ApiError::Other(format!("operation not allowed: {op}")));
        }
        match read_endpoint(&self.home) {
            Ok(ep) => {
                let addr: SocketAddr = format!("{}:{}", ep.host, ep.port).parse().map_err(|_| ApiError::Other("bad endpoint file".into()))?;
                if !addr.ip().is_loopback() {
                    return Err(ApiError::Other("endpoint is not a loopback address".into()));
                }
                let s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|_| ApiError::NotRunning)?;
                let token = self.control_token();
                exchange(s.try_clone().map_err(io)?, s, op, fields, token.as_deref(), timeout)
            }
            Err(ApiError::NotRunning) => self.request_unix(op, fields, timeout),
            Err(e) => Err(e),
        }
    }

    #[cfg(unix)]
    fn request_unix(&self, op: &str, fields: Value, timeout: Duration) -> Result<Value, ApiError> {
        let s = std::os::unix::net::UnixStream::connect(self.home.join("node.sock")).map_err(|_| ApiError::NotRunning)?;
        let token = self.control_token();
        exchange(s.try_clone().map_err(io)?, s, op, fields, token.as_deref(), timeout)
    }

    #[cfg(not(unix))]
    fn request_unix(&self, _op: &str, _fields: Value, _timeout: Duration) -> Result<Value, ApiError> {
        Err(ApiError::NotRunning)
    }
}

fn io(e: std::io::Error) -> ApiError {
    ApiError::Other(format!("local API: {}", e.kind()))
}

fn read_endpoint(home: &Path) -> Result<Endpoint, ApiError> {
    let raw = std::fs::read_to_string(home.join("node.endpoint")).map_err(|_| ApiError::NotRunning)?;
    serde_json::from_str(&raw).map_err(|_| ApiError::Other("unreadable node.endpoint".into()))
}

trait Timeouts {
    fn set_timeouts(&self, t: Duration) -> std::io::Result<()>;
}
impl Timeouts for TcpStream {
    fn set_timeouts(&self, t: Duration) -> std::io::Result<()> {
        self.set_read_timeout(Some(t))?;
        self.set_write_timeout(Some(Duration::from_secs(5)))
    }
}
#[cfg(unix)]
impl Timeouts for std::os::unix::net::UnixStream {
    fn set_timeouts(&self, t: Duration) -> std::io::Result<()> {
        self.set_read_timeout(Some(t))?;
        self.set_write_timeout(Some(Duration::from_secs(5)))
    }
}

fn exchange<W, R>(w: W, r: R, op: &str, fields: Value, token: Option<&str>, timeout: Duration) -> Result<Value, ApiError>
where
    W: Write + Timeouts,
    R: Read + Timeouts,
{
    w.set_timeouts(timeout).map_err(io)?;
    r.set_timeouts(timeout).map_err(io)?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let mut req = match fields {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    req.insert("op".into(), json!(op));
    req.insert("id".into(), json!(id));
    if let Some(t) = token {
        req.insert("token".into(), json!(t));
    }
    let mut line = serde_json::to_vec(&Value::Object(req)).map_err(|_| ApiError::Other("bad request".into()))?;
    line.push(b'\n');
    let mut w = w;
    w.write_all(&line).map_err(io)?;
    w.flush().map_err(io)?;
    let mut out = String::new();
    BufReader::new(r).read_line(&mut out).map_err(io)?;
    parse_reply(&out)
}

pub fn parse_reply(line: &str) -> Result<Value, ApiError> {
    let v: Value = serde_json::from_str(line.trim()).map_err(|_| ApiError::Other("The Vixi AI helper sent an unreadable answer.".into()))?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(v.get("result").cloned().unwrap_or(Value::Null))
    } else {
        let message = v.get("error").and_then(Value::as_str).unwrap_or("request failed").to_owned();
        match v.get("code").and_then(Value::as_str) {
            Some(code) => Err(ApiError::Refused { code: code.to_owned(), message }),
            None => Err(ApiError::Failed(message)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_id_comes_from_the_pairing_marker_then_the_tokens() {
        let d = tempfile::tempdir().unwrap();
        let api = NodeApi::new(d.path().into());
        assert_eq!(api.device_id(), None);
        std::fs::write(d.path().join("tokens.json"), r#"{"accessToken":"x","deviceId":"dev_tok"}"#).unwrap();
        assert_eq!(api.device_id().as_deref(), Some("dev_tok"));
        std::fs::write(d.path().join("paired.json"), r#"{"paired":true,"deviceId":"dev_kc"}"#).unwrap();
        assert_eq!(api.device_id().as_deref(), Some("dev_kc"));
        std::fs::write(d.path().join("paired.json"), r#"{"paired":true,"deviceId":null}"#).unwrap();
        assert_eq!(api.device_id().as_deref(), Some("dev_tok"));
    }

    #[cfg(unix)]
    fn fake_unix_node(home: &Path, reply: impl Fn(&Value) -> Value + Send + 'static) -> std::thread::JoinHandle<Value> {
        let l = std::os::unix::net::UnixListener::bind(home.join("node.sock")).unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut line = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            let mut out = reply(&req).to_string();
            out.push('\n');
            s.write_all(out.as_bytes()).unwrap();
            req
        })
    }

    #[cfg(unix)]
    #[test]
    fn unix_socket_sends_the_control_token_and_returns_the_result() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("control.token"), "sekret\n").unwrap();
        let h = fake_unix_node(d.path(), |r| json!({"id": r["id"], "ok": true, "result": {"pong": true}}));
        let out = NodeApi::new(d.path().into()).request("status", json!({"x": 1}), Duration::from_secs(5)).unwrap();
        assert_eq!(out, json!({"pong": true}));
        let req = h.join().unwrap();
        assert_eq!((req["token"].as_str(), req["op"].as_str(), req["x"].as_i64()), (Some("sekret"), Some("status"), Some(1)));
    }

    #[test]
    fn tcp_endpoint_is_used_when_published_and_node_errors_are_reported() {
        let d = tempfile::tempdir().unwrap();
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        std::fs::write(d.path().join("node.endpoint"), json!({"host": "127.0.0.1", "port": l.local_addr().unwrap().port()}).to_string()).unwrap();
        std::fs::write(d.path().join("control.token"), "t\n").unwrap();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut line = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
            s.write_all(b"{\"id\":1,\"ok\":false,\"error\":\"unauthorized\"}\n").unwrap();
            serde_json::from_str::<Value>(&line).unwrap()
        });
        let err = NodeApi::new(d.path().into()).request("status", json!({}), Duration::from_secs(5)).unwrap_err();
        assert_eq!(err, ApiError::Failed("unauthorized".into()));
        assert_eq!(h.join().unwrap()["token"], "t");
    }

    #[test]
    fn no_node_means_not_running_unknown_ops_and_remote_endpoints_are_refused() {
        let d = tempfile::tempdir().unwrap();
        let api = NodeApi::new(d.path().into());
        assert_eq!(api.request("ping", json!({}), Duration::from_secs(1)).unwrap_err(), ApiError::NotRunning);
        assert!(matches!(api.request("computer.invoke", json!({}), Duration::from_secs(1)), Err(ApiError::Other(_))));
        std::fs::write(d.path().join("node.endpoint"), r#"{"host":"10.0.0.5","port":80}"#).unwrap();
        assert!(matches!(api.request("ping", json!({}), Duration::from_secs(1)), Err(ApiError::Other(_))));
    }

    #[test]
    fn machine_codes_are_kept() {
        let e = parse_reply(r#"{"id":1,"ok":false,"error":"needs a proof","code":"proof_required"}"#).unwrap_err();
        assert_eq!(e, ApiError::Refused { code: "proof_required".into(), message: "needs a proof".into() });
        assert_eq!(parse_reply(r#"{"ok":true}"#).unwrap(), Value::Null);
    }

    #[test]
    fn paired_follows_tokens_json_or_the_keychain_marker() {
        let d = tempfile::tempdir().unwrap();
        let api = NodeApi::new(d.path().into());
        assert!(!api.paired());
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        assert!(api.paired());
        let k = tempfile::tempdir().unwrap();
        let api = NodeApi::new(k.path().into());
        std::fs::write(k.path().join("paired.json"), "{}").unwrap();
        assert!(api.paired());
    }

    /// A staging build on a computer paired with prod (or the reverse) must not run that node: it counts as not paired.
    #[test]
    fn a_pairing_with_another_cloud_is_not_this_builds_pairing() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        let staging = NodeApi::new(d.path().into()).for_api("https://api-staging.vixi.example/");
        let prod = NodeApi::new(d.path().into()).for_api("https://api.tavix.dev");
        // No api_url in config.json: the node uses prod.
        assert!(prod.paired() && !staging.paired() && staging.other_cloud());
        std::fs::write(d.path().join("config.json"), r#"{"api_url":"https://api-staging.vixi.example"}"#).unwrap();
        assert!(staging.paired() && !prod.paired());
        assert!(NodeApi::new(d.path().into()).paired(), "no expectation: any pairing counts");
    }

    #[test]
    fn revoked_link_and_setup_markers_are_plain_files() {
        let d = tempfile::tempdir().unwrap();
        let api = NodeApi::new(d.path().join("node"));
        assert!(!api.revoked() && api.link().is_none() && !api.setup_done());
        api.mark_setup_done();
        assert!(api.setup_done());
        assert!(api.first_autostart(), "the first pairing turns launch at login on");
        assert!(!api.first_autostart(), "only once: a later pairing keeps the person's choice");
        std::fs::write(api.home.join("revoked.json"), "{}").unwrap();
        assert!(api.revoked());
        api.clear_revoked();
        assert!(!api.revoked());
        std::fs::write(api.home.join("link.json"), r#"{"state":"backoff","next_retry_s":8}"#).unwrap();
        assert_eq!(api.link().unwrap()["state"], "backoff");
        std::fs::write(api.home.join("link.json"), "not json").unwrap();
        assert!(api.link().is_none());
    }
}
