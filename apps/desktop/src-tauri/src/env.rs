//! Which Vixi AI cloud the app talks to. Production by default; `TAVIX_ENV=staging` (run time or build time) switches every
//! host together, `TAVIX_ENV=local` points at the local dev stack (scripts/dev up; `VIXI_LOCAL_HOST` moves it, loopback only),
//! and `TAVIX_API_URL` + `TAVIX_EDGE_URL` point at a local mock (the evidence run). There is no remote UI
//! URL: the interface is the bundled `@vixi/ui`.

use url::Url;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Env {
    pub name: &'static str,
    pub app_url: Url,
    /// The public web origin: return URLs, shareable links.
    pub web_url: Url,
    pub api_url: Url,
    pub edge_url: Url,
    trusted: Vec<String>,
}

fn u(s: &str) -> Url {
    Url::parse(s).expect("static url")
}

impl Env {
    pub fn production() -> Self {
        Self {
            name: "production",
            app_url: u("https://app.tavix.dev/app"),
            web_url: u("https://tavix.dev"),
            api_url: u("https://api.tavix.dev"),
            edge_url: u("https://edge.tavix.dev"),
            trusted: ["app.tavix.dev", "tavix.dev", "www.tavix.dev", "api.tavix.dev", "edge.tavix.dev"].map(String::from).to_vec(),
        }
    }

    pub fn staging() -> Self {
        Self {
            name: "staging",
            app_url: u("https://app-staging.vixi.example/app"),
            web_url: u("https://www-staging.vixi.example"),
            api_url: u("https://api-staging.vixi.example"),
            edge_url: u("https://edge-staging.vixi.example"),
            trusted: ["app-staging.vixi.example", "www-staging.vixi.example", "api-staging.vixi.example", "edge-staging.vixi.example"].map(String::from).to_vec(),
        }
    }

    /// The local dev stack's direct loopback ports (infra/dev/ENDPOINTS.md; the web clients' copy is apps/shell/local-stack.mjs).
    pub const LOCAL_PORTS: (u16, u16, u16) = (18080, 18081, 18300); // control API, edge, website

    /// The local dev stack on `host` (VIXI_LOCAL_HOST, default localhost). A non-loopback host falls back to localhost.
    pub fn local(host: Option<&str>) -> Self {
        let host = host.map(str::trim).filter(|h| is_loopback(h)).unwrap_or("localhost");
        let (api, edge, web) = Self::LOCAL_PORTS;
        let at = |port: u16| u(&format!("http://{host}:{port}"));
        Self {
            name: "local",
            app_url: u(&format!("http://{host}:{web}/app")),
            web_url: at(web),
            api_url: at(api),
            edge_url: at(edge),
            trusted: vec![host.to_string()],
        }
    }

    /// A local mock or dev server: both URLs must be loopback http(s).
    pub fn custom(api: &str, edge: &str) -> Option<Self> {
        let (api, edge) = (Url::parse(api).ok()?, Url::parse(edge).ok()?);
        let loopback = |x: &Url| x.host_str().is_some_and(is_loopback) && matches!(x.scheme(), "http" | "https");
        if !loopback(&api) || !loopback(&edge) {
            return None;
        }
        let trusted = vec![api.host_str()?.to_string()];
        Some(Self { name: "custom", app_url: api.clone(), web_url: api.clone(), api_url: api, edge_url: edge, trusted })
    }

    /// A self-hosted server the person confirmed (server.rs checked it): exactly its three endpoints.
    pub fn self_hosted(api: Url, edge: Url, web: Url) -> Self {
        let mut app = web.clone();
        app.path_segments_mut().expect("http url").pop_if_empty().push("app");
        Self { name: "self-hosted", app_url: app, web_url: web, api_url: api, edge_url: edge, trusted: vec![] }
    }

    /// A run-time variable picks the server (development): it wins over the saved choice. A build-time default does not.
    pub fn overridden() -> bool {
        std::env::var_os("TAVIX_ENV").is_some() || (std::env::var_os("TAVIX_API_URL").is_some() && std::env::var_os("TAVIX_EDGE_URL").is_some())
    }

    pub fn from_name(name: &str) -> Self {
        if name.eq_ignore_ascii_case("staging") {
            Self::staging()
        } else if name.eq_ignore_ascii_case("local") {
            Self::local(std::env::var("VIXI_LOCAL_HOST").ok().as_deref())
        } else {
            Self::production()
        }
    }

    /// Run-time variables first, then the build-time default, then production.
    pub fn current() -> Self {
        if let (Ok(a), Ok(e)) = (std::env::var("TAVIX_API_URL"), std::env::var("TAVIX_EDGE_URL")) {
            if let Some(c) = Self::custom(&a, &e) {
                return c;
            }
        }
        let pick = std::env::var("TAVIX_ENV").ok().or_else(|| option_env!("TAVIX_ENV").map(str::to_owned));
        Self::from_name(pick.as_deref().unwrap_or("production"))
    }

    /// Hosts the app may stay on. Anything else opens in the default browser.
    pub fn is_trusted(&self, url: &Url) -> bool {
        if self.name == "self-hosted" {
            return [&self.web_url, &self.api_url, &self.edge_url].iter().any(|x| x.origin() == url.origin());
        }
        let scheme_ok = url.scheme() == "https" || (matches!(self.name, "custom" | "local") && url.scheme() == "http");
        scheme_ok && url.host_str().is_some_and(|h| self.trusted.iter().any(|t| t.eq_ignore_ascii_case(h)))
    }

    /// `https://app.tavix.dev/app/connect/browser?code=…`: the page that approves a computer's pairing code.
    pub fn connect_url(&self, code: &str) -> Url {
        let mut x = self.app_url.clone();
        x.path_segments_mut().expect("https url").pop_if_empty().extend(["connect", "browser"]);
        x.query_pairs_mut().append_pair("code", code);
        x
    }
}

/// localhost, 127.0.0.1, ::1 and any `*.localhost` name (RFC 6761: always loopback).
fn is_loopback(h: &str) -> bool {
    let h = h.to_ascii_lowercase();
    matches!(h.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]") || h.ends_with(".localhost")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusts_only_https_on_vixi_hosts() {
        let e = Env::production();
        for ok in ["https://app.tavix.dev/app", "https://tavix.dev/", "https://API.tavix.dev/v1/x"] {
            assert!(e.is_trusted(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in ["http://app.tavix.dev/", "https://app-staging.vixi.example/", "https://tavix.dev.evil.example/", "https://evil-tavix.dev/", "tavix://open"] {
            assert!(!e.is_trusted(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn staging_is_separate_and_custom_must_be_loopback() {
        let s = Env::from_name("Staging");
        assert_eq!(s.name, "staging");
        assert!(!s.is_trusted(&Url::parse("https://app.tavix.dev/app").unwrap()));
        assert_eq!(Env::from_name("anything else").name, "production");
        assert!(Env::custom("http://127.0.0.1:4010", "http://127.0.0.1:4011").is_some());
        assert!(Env::custom("https://api.evil.example", "http://127.0.0.1:4011").is_none());
    }

    #[test]
    fn local_is_the_dev_stack_on_loopback_only() {
        let l = Env::local(None);
        assert_eq!((l.name, l.api_url.as_str(), l.edge_url.as_str()), ("local", "http://localhost:18080/", "http://localhost:18081/"));
        assert_eq!(l.app_url.as_str(), "http://localhost:18300/app");
        assert!(l.is_trusted(&Url::parse("http://localhost:18300/app").unwrap()));
        assert!(!l.is_trusted(&Url::parse("https://app.tavix.dev/app").unwrap()));
        assert_eq!(Env::local(Some("127.0.0.1")).api_url.as_str(), "http://127.0.0.1:18080/");
        assert_eq!(Env::local(Some("evil.example")).api_url.as_str(), "http://localhost:18080/");
        assert!(Env::custom("http://api.vixi.localhost", "http://edge.vixi.localhost").is_some());
        assert!(Env::custom("http://vixi.localhost.evil.example", "http://edge.vixi.localhost").is_none());
    }

    #[test]
    fn a_self_hosted_server_trusts_only_its_own_origins() {
        let e = Env::self_hosted(u("https://vixi.example.com/api"), u("https://edge.vixi.example.com"), u("https://vixi.example.com"));
        assert_eq!(e.connect_url("AB").as_str(), "https://vixi.example.com/app/connect/browser?code=AB");
        assert!(e.is_trusted(&u("https://vixi.example.com/app")));
        for bad in ["http://vixi.example.com/", "https://vixi.example.com:8443/", "https://other.vixi.example.com/", "https://app.tavix.dev/"] {
            assert!(!e.is_trusted(&u(bad)), "{bad}");
        }
    }

    #[test]
    fn connect_url_carries_the_code() {
        assert_eq!(Env::production().connect_url("ABCD-2345").as_str(), "https://app.tavix.dev/app/connect/browser?code=ABCD-2345");
    }
}
