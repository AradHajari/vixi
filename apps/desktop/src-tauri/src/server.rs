//! The server this app signs in to when the person chose a self-hosted one (sign-in > Server). The webview checks discovery
//! with packages/client/src/server.ts; the rules that decide who may receive tokens are checked again here, when a choice is
//! saved and every time it is loaded. Only the exact chosen origins are added to the CSP and the HTTP scope, never a
//! wildcard, and only at start: changing the server restarts the app. The update feed is not affected.

use crate::env::Env;
use serde::{Deserialize, Serialize};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::utils::config::Csp;
use tauri::{AppHandle, Manager};
use tauri_plugin_http::reqwest;
use url::{Host, Url};

const FILE: &str = "server.json";
const MAX_DISCOVERY_BYTES: usize = 16_384;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerChoice {
    pub origin: String,
    pub api_url: String,
    pub edge_url: String,
    pub web_url: String,
}

fn v4_private(a: Ipv4Addr) -> bool {
    a.is_private()
}
fn v6_private(a: Ipv6Addr) -> bool {
    let s = a.segments()[0];
    (s & 0xfe00) == 0xfc00 || (s & 0xffc0) == 0xfe80
}
fn loopback(u: &Url) -> bool {
    match u.host() {
        Some(Host::Domain(d)) => d == "localhost" || d.ends_with(".localhost"),
        Some(Host::Ipv4(a)) => a.is_loopback(),
        Some(Host::Ipv6(a)) => a.is_loopback(),
        None => false,
    }
}
/// A private network address, never a name: any DNS server can make a name look local.
fn private(u: &Url) -> bool {
    match u.host() {
        Some(Host::Ipv4(a)) => v4_private(a),
        Some(Host::Ipv6(a)) => v6_private(a),
        _ => false,
    }
}
fn official(u: &Url) -> bool {
    u.host_str().is_some_and(|h| h == "tavix.dev" || h.ends_with(".tavix.dev"))
}

/// An http(s) URL in the exact form the webview's rules produce (no credentials, query, fragment or odd spellings).
fn address(raw: &str) -> Option<Url> {
    let x = Url::parse(raw).ok()?;
    let plain = raw.len() <= 300 && raw.is_ascii() && !raw.contains(['?', '#', '@', '\\', '%', ' ', ';', ',', '\'', '"', '*']);
    let same = x.as_str().trim_end_matches('/') == raw.trim_end_matches('/');
    let scheme = x.scheme() == "https" || (x.scheme() == "http" && (loopback(&x) || private(&x)));
    (plain && same && scheme && !official(&x) && x.host().is_some()).then_some(x)
}

fn origin(raw: &str) -> Option<Url> {
    address(raw).filter(|x| x.origin().ascii_serialization() == raw)
}

impl ServerChoice {
    pub fn is_allowed(&self) -> bool {
        let Some(base) = origin(&self.origin) else { return false };
        [&self.api_url, &self.edge_url, &self.web_url].into_iter().all(|raw| {
            address(raw).is_some_and(|x| {
                (x.scheme() == "https" || base.scheme() == "http")
                    && (!loopback(&x) || loopback(&base))
                    && (!private(&x) || private(&base) || loopback(&base))
            })
        })
    }

    fn urls(&self) -> Option<(Url, Url, Url)> {
        Some((address(&self.api_url)?, address(&self.edge_url)?, address(&self.web_url)?))
    }

    /// The scope of everything kept per server: the same hash as serverScope() in packages/client/src/server-scope.ts.
    pub fn scope(&self) -> String {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest([&*self.origin, &*self.api_url, &*self.edge_url].join("\n")))[..32].to_owned()
    }

    pub fn env(&self) -> Option<Env> {
        let (api, edge, web) = self.urls()?;
        Some(Env::self_hosted(api, edge, web))
    }

    /// `origin` of each endpoint, without duplicates: what the HTTP scope and the CSP get.
    fn http_origins(&self) -> Vec<String> {
        let Some((a, e, w)) = self.urls() else { return vec![] };
        let mut v: Vec<String> = [a, e, w].iter().map(|x| x.origin().ascii_serialization()).collect();
        v.sort();
        v.dedup();
        v
    }

    fn patch_policy(&self, policy: &str) -> String {
        let http = self.http_origins();
        let edge = address(&self.edge_url).map(|x| x.origin().ascii_serialization().replacen("http", "ws", 1)).unwrap_or_default();
        let list = http.join(" ");
        policy.replacen("connect-src ", &format!("connect-src {list} {edge} "), 1).replacen("img-src ", &format!("img-src {list} "), 1)
    }

    /// Lets the window reach exactly this server. Call before the app is built.
    pub fn allow_in_csp(&self, config: &mut tauri::Config) {
        let sec = &mut config.app.security;
        for csp in [&mut sec.csp, &mut sec.dev_csp].into_iter().flatten() {
            if let Csp::Policy(p) = csp {
                *p = self.patch_policy(p);
            }
        }
    }

    /// Lets the HTTP plugin reach exactly this server, for the chat windows only.
    pub fn allow_http(&self, app: &AppHandle) -> tauri::Result<()> {
        let allow: Vec<_> = self.http_origins().into_iter().map(|o| serde_json::json!({ "url": o })).collect();
        app.add_capability(
            tauri::ipc::CapabilityBuilder::new("chosen-server").windows(["main", "win-*"]).permission_scoped("http:default", allow, vec![]),
        )
    }
}

/// The app data dir before there is an app (the CSP has to be final before the build): what `app_data_dir()` returns.
/// A debug build can move it (`VIXI_DEV_DATA_DIR`), like chat-windows.json.
pub fn data_dir(identifier: &str) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("VIXI_DEV_DATA_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(d));
    }
    let var = |k: &str| std::env::var_os(k).map(PathBuf::from).filter(|p| p.is_absolute());
    let base = if cfg!(target_os = "macos") {
        var("HOME")?.join("Library/Application Support")
    } else if cfg!(target_os = "windows") {
        var("APPDATA")?
    } else {
        var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))?
    };
    Some(base.join(identifier))
}

fn load(dir: &Path) -> Option<ServerChoice> {
    let raw = std::fs::read(dir.join(FILE)).ok()?;
    serde_json::from_slice::<ServerChoice>(&raw).ok().filter(ServerChoice::is_allowed)
}

fn save(dir: &Path, choice: Option<&ServerChoice>) -> std::io::Result<()> {
    let p = dir.join(FILE);
    match choice {
        Some(c) => {
            std::fs::create_dir_all(dir)?;
            crate::chatwin::write_atomic(&p, &serde_json::to_vec_pretty(c)?)
        }
        None => match std::fs::remove_file(&p) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
}

/// What the app runs on: run-time environment variables first (development), then the saved choice, then the build default.
pub fn resolve(identifier: &str) -> (Env, Option<ServerChoice>) {
    if !Env::overridden() {
        if let Some(c) = data_dir(identifier).and_then(|d| load(&d)) {
            if let Some(env) = c.env() {
                return (env, Some(c));
            }
        }
    }
    (Env::current(), None)
}

#[derive(Serialize)]
pub struct Answer {
    status: u16,
    body: String,
}

/// GET <origin>/.well-known/vixi.json: a fresh client with no cookies, no redirects, a timeout and a size cap.
#[tauri::command]
pub async fn server_discover(server: String) -> Result<Answer, String> {
    let base = origin(&server).ok_or("This server address is not allowed.")?;
    let url = base.join("/.well-known/vixi.json").map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let mut res = client.get(url).header("accept", "application/json").send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_DISCOVERY_BYTES {
            return Err("The answer is too large.".into());
        }
    }
    Ok(Answer { status, body: String::from_utf8_lossy(&body).into_owned() })
}

/// Saves the confirmed server (none: Vixi Cloud) and restarts on it. Nothing of the other server is deleted.
#[tauri::command]
pub async fn server_choose(app: AppHandle, server: Option<ServerChoice>) -> Result<(), String> {
    if Env::overridden() {
        return Err("The server is set by this computer's environment.".into());
    }
    if server.as_ref().is_some_and(|s| !s.is_allowed()) {
        return Err("This server address is not allowed.".into());
    }
    let dir = data_dir(&app.config().identifier).ok_or("No app data folder.")?;
    save(&dir, server.as_ref()).map_err(|e| e.to_string())?;
    crate::quit_for_restart(&app, crate::supervisor::StopReason::AppRestarted);
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(origin: &str, api: &str, edge: &str) -> ServerChoice {
        ServerChoice { origin: origin.into(), api_url: api.into(), edge_url: edge.into(), web_url: origin.into() }
    }

    #[test]
    fn only_safe_servers_are_allowed() {
        let s = "https://vixi.example.com";
        for ok in [
            at(s, "https://vixi.example.com/api", "https://edge.vixi.example.com"),
            at("http://192.168.1.20:8080", "http://192.168.1.20:8080", "http://192.168.1.20:8081"),
            at("http://localhost:8080", "http://localhost:8080", "http://127.0.0.1:8081"),
        ] {
            assert!(ok.is_allowed(), "{ok:?}");
        }
        for bad in [
            at("http://vixi.example.com", s, s),
            at("https://vixi.example.com/", s, s),
            at("https://tavix.dev", s, s),
            at("https://VIXI.example.com", s, s),
            at(s, "http://vixi.example.com", s),
            at(s, "https://api.tavix.dev", s),
            at(s, "https://127.0.0.1", s),
            at(s, "https://10.0.0.1", s),
            at(s, "https://u:p@vixi.example.com", s),
            at(s, "https://vixi.example.com/; script-src *", s),
            at(s, "https://*.example.com", s),
            at("http://vixi.local", "http://vixi.local", "http://vixi.local"),
            at("http://192.168.1.20", "http://localhost:8080", "http://192.168.1.20"),
        ] {
            assert!(!bad.is_allowed(), "{bad:?}");
        }
    }

    #[test]
    fn only_the_exact_origins_are_added_to_the_csp() {
        let c = at("https://vixi.example.com", "https://vixi.example.com/api", "https://edge.vixi.example.com");
        assert_eq!(
            c.patch_policy("default-src 'self'; img-src 'self'; connect-src 'self'"),
            "default-src 'self'; img-src https://edge.vixi.example.com https://vixi.example.com 'self'; connect-src https://edge.vixi.example.com https://vixi.example.com wss://edge.vixi.example.com 'self'"
        );
    }

    #[test]
    fn the_choice_is_checked_again_when_loaded() {
        let d = tempfile_dir();
        let c = at("https://vixi.example.com", "https://vixi.example.com", "https://vixi.example.com");
        save(&d, Some(&c)).unwrap();
        assert_eq!(load(&d), Some(c.clone()));
        std::fs::write(d.join(FILE), serde_json::to_vec(&at("https://vixi.example.com", "https://api.tavix.dev", "https://vixi.example.com")).unwrap()).unwrap();
        assert_eq!(load(&d), None);
        save(&d, None).unwrap();
        save(&d, None).unwrap();
        assert_eq!(load(&d), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn tempfile_dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("vixi-server-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
}
