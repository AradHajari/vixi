//! What may leave the app and what a `tavix://` link may ask for. Only these shapes are acted on.

use url::Url;

/// Only these schemes may be handed to the system opener. Never `file:`, `javascript:` or custom handlers.
pub fn safe_to_open_externally(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "mailto")
}

/// A `tavix://` or `vixi://` link, accepted for the webview to interpret (it maps names to screens and checks the sign-in return).
/// Anything else, or anything oversized, is dropped here.
pub fn accept_deep_link(raw: &str) -> Option<String> {
    if raw.len() > 8192 {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    if !matches!(u.scheme(), "tavix" | "vixi") {
        return None;
    }
    Some(u.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_schemes_open_outside() {
        for ok in ["https://tavix.dev", "http://127.0.0.1:1/x", "mailto:support@tavix.dev"] {
            assert!(safe_to_open_externally(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "ssh://host", "tavix://computer", "x-apple.systempreferences:com.apple.preference"] {
            assert!(!safe_to_open_externally(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn only_our_schemes_reach_the_webview() {
        assert!(accept_deep_link("tavix://auth/callback?exchange=abc").is_some());
        assert!(accept_deep_link("vixi://chat?q=hello").is_some());
        for bad in ["https://tavix.dev", "javascript:alert(1)", "tavix", ""] {
            assert!(accept_deep_link(bad).is_none(), "{bad}");
        }
        assert!(accept_deep_link(&format!("tavix://chat?q={}", "a".repeat(9000))).is_none());
    }
}
