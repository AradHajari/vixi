//! The signed messages the node (`python/hermes_node/src/hermes_node/approver.py`) verifies, byte for byte: fields joined
//! with "\n", UTF-8, no trailing newline. The test vectors below were produced by the Python functions themselves.
//! Signing (Touch ID) is the `Signer`'s job: Secure Enclave on macOS (Swift), none elsewhere (the node then runs its
//! approvals without a key, behind a Windows Hello / polkit presence check, see presence.rs).

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

pub fn b64u(b: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(b)
}

pub fn approval_message(id: i64, request_id: &str, nonce: &str, allow: bool, summary: &str, ts: i64) -> Vec<u8> {
    ["tavix-approval-v1", &id.to_string(), request_id, nonce, if allow { "allow" } else { "deny" }, &sha256_hex(summary), &ts.to_string()].join("\n").into_bytes()
}

/// What a proof for `op` covers: the apps (sorted, unique, newline-joined) for apps.set, "on"/"off" for approval.set.
pub fn params_text(op: &str, apps: &[String], on: bool) -> String {
    match op {
        "apps.set" => {
            let mut v: Vec<&str> = apps.iter().map(String::as_str).collect();
            v.sort_unstable();
            v.dedup();
            v.join("\n")
        }
        "approval.set" => (if on { "on" } else { "off" }).to_owned(),
        // `apps` carries the one browser name ("safari"): python approver.params_text gives "<browser>\n<on|off>".
        "browsers.set" => format!("{}\n{}", apps.first().map(String::as_str).unwrap_or(""), if on { "on" } else { "off" }),
        _ => String::new(),
    }
}

pub fn op_message(op: &str, params_text: &str, challenge: &str, ts: i64) -> Vec<u8> {
    ["tavix-op-v1", op, &sha256_hex(params_text), challenge, &ts.to_string()].join("\n").into_bytes()
}

pub fn enroll_message(node_id: &str, challenge: &str, public_key: &str, ts: i64) -> Vec<u8> {
    ["tavix-enroll-v1", node_id, challenge, public_key, &ts.to_string()].join("\n").into_bytes()
}

#[derive(Debug, PartialEq, Eq)]
pub enum SignError {
    /// The person declined, timed out or Touch ID locked out: nothing was signed.
    Cancelled,
    Unavailable(String),
}

impl std::fmt::Display for SignError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SignError::Cancelled => write!(f, "Approval was cancelled."),
            SignError::Unavailable(m) => write!(f, "This computer cannot create an approval key: {m}"),
        }
    }
}

/// A key the user must touch to use. `sign` returns an ECDSA P-256 / SHA-256 signature, DER encoded.
pub trait Signer: Send + Sync {
    fn kind(&self) -> &'static str;
    /// Base64url X9.63 uncompressed point. Does not prompt.
    fn public_key(&self) -> Result<String, SignError>;
    /// Prompts with `reason`.
    fn sign(&self, message: &[u8], reason: &str) -> Result<Vec<u8>, SignError>;
}

/// The key id the node reports in `status.approver.key_id`: first 16 hex chars of SHA-256 over the raw public key.
pub fn key_id(public_key_b64u: &str) -> Option<String> {
    let raw = URL_SAFE_NO_PAD.decode(public_key_b64u.trim_end_matches('=')).ok()?;
    Some(hex::encode(Sha256::digest(&raw))[..16].to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_python_verifier_byte_for_byte() {
        assert_eq!(sha256_hex("hello"), "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
        assert_eq!(
            String::from_utf8(approval_message(7, "req1", "nonce1", true, "type hello in Notes", 1700000000)).unwrap(),
            "tavix-approval-v1\n7\nreq1\nnonce1\nallow\n3d3515587ac2b13bbdf2e5976d9af216f812c8456a0dafd1ce0a7393f9dde05f\n1700000000"
        );
        let apps = vec!["b".to_string(), "a".to_string(), "a".to_string()];
        assert_eq!(
            String::from_utf8(op_message("apps.set", &params_text("apps.set", &apps, false), "chal", 1700000000)).unwrap(),
            "tavix-op-v1\napps.set\n7e18f737311b2dc3b2f269dd78396b0351f14fb66efa879f768cb23181883c78\nchal\n1700000000"
        );
        assert_eq!(
            String::from_utf8(op_message("approval.set", &params_text("approval.set", &[], false), "chal", 1700000000)).unwrap(),
            "tavix-op-v1\napproval.set\nb4dc66dde806261bdda8607d8707aa727d308cd80272381a5583f63899918467\nchal\n1700000000"
        );
        assert_eq!(String::from_utf8(enroll_message("node1", "chal", "PUB", 1700000000)).unwrap(), "tavix-enroll-v1\nnode1\nchal\nPUB\n1700000000");
    }

    #[test]
    fn deny_is_a_different_message_and_resume_covers_nothing() {
        assert_ne!(approval_message(1, "r", "n", true, "s", 1), approval_message(1, "r", "n", false, "s", 1));
        assert_eq!(params_text("resume", &[], false), "");
    }

    #[test]
    fn browsers_set_matches_the_python_params_text() {
        let safari = vec!["safari".to_string()];
        assert_eq!(params_text("browsers.set", &safari, true), "safari\non");
        assert_eq!(params_text("browsers.set", &safari, false), "safari\noff");
        assert_eq!(
            String::from_utf8(op_message("browsers.set", &params_text("browsers.set", &safari, true), "chal", 1700000000)).unwrap(),
            "tavix-op-v1\nbrowsers.set\na5b9b99948064396230de57426782e63286d80964441fc12925858e03cfd321c\nchal\n1700000000"
        );
    }

    #[test]
    fn key_id_is_sixteen_hex_chars_of_the_raw_key_hash() {
        let id = key_id(&b64u(&[4u8; 65])).unwrap();
        assert_eq!(id.len(), 16);
        assert!(key_id("***").is_none());
    }
}
