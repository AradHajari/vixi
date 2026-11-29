//! "Is the person there?": the native sign-off before Vixi acts. macOS: Touch ID / login password (Swift, LocalAuthentication);
//! Windows: Windows Hello (`UserConsentVerifier`); Linux: polkit (`pkcheck`, the desktop's own password prompt).
//! Where none exists, `available()` is false, the UI's own Allow button is the only confirmation, and the Host reports
//! `nativeApproval: false` (the UI then shows the in-chat card only).

use crate::approver::{b64u, SignError, Signer};

#[derive(Debug, PartialEq, Eq)]
pub enum Presence {
    Confirmed,
    Cancelled,
    Unavailable,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::ffi::{c_char, CStr, CString};

    extern "C" {
        fn vixi_se_available() -> i32;
        fn vixi_se_public_key(path: *const c_char) -> *mut c_char;
        fn vixi_se_sign(path: *const c_char, message: *const c_char, reason: *const c_char) -> *mut c_char;
        fn vixi_confirm(reason: *const c_char) -> i32;
        fn vixi_free(p: *mut c_char);
    }

    fn take(p: *mut c_char) -> String {
        if p.is_null() {
            return "unavailable:no answer".into();
        }
        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        unsafe { vixi_free(p) };
        s
    }
    fn c(s: &str) -> CString {
        CString::new(s.replace('\0', "")).unwrap_or_default()
    }

    pub fn available() -> bool {
        // canEvaluatePolicy: -1 means no biometrics and no password set.
        true
    }
    pub fn confirm(reason: &str) -> Presence {
        match unsafe { vixi_confirm(c(reason).as_ptr()) } {
            1 => Presence::Confirmed,
            0 => Presence::Cancelled,
            _ => Presence::Unavailable,
        }
    }

    /// The Secure Enclave approval key. The key file lives in the app's own data folder (not the Swift app's: a Keychain
    /// access group belongs to one signing identity).
    pub struct EnclaveSigner {
        pub blob: std::path::PathBuf,
    }
    impl EnclaveSigner {
        pub fn usable() -> bool {
            unsafe { vixi_se_available() == 1 }
        }
    }
    impl Signer for EnclaveSigner {
        fn kind(&self) -> &'static str {
            "secure-enclave"
        }
        fn public_key(&self) -> Result<String, SignError> {
            let r = take(unsafe { vixi_se_public_key(c(&self.blob.to_string_lossy()).as_ptr()) });
            r.strip_prefix("ok:").map(str::to_owned).ok_or_else(|| SignError::Unavailable(r.trim_start_matches("unavailable:").to_owned()))
        }
        fn sign(&self, message: &[u8], reason: &str) -> Result<Vec<u8>, SignError> {
            use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
            let r = take(unsafe { vixi_se_sign(c(&self.blob.to_string_lossy()).as_ptr(), c(&b64u(message)).as_ptr(), c(reason).as_ptr()) });
            if r == "cancelled" {
                return Err(SignError::Cancelled);
            }
            let sig = r.strip_prefix("ok:").ok_or_else(|| SignError::Unavailable(r.trim_start_matches("unavailable:").to_owned()))?;
            URL_SAFE_NO_PAD.decode(sig).map_err(|_| SignError::Unavailable("bad signature".into()))
        }
    }
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use windows::core::HSTRING;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};

    pub fn available() -> bool {
        UserConsentVerifier::CheckAvailabilityAsync().and_then(|a| a.join()).map(|a| a == UserConsentVerifierAvailability::Available).unwrap_or(false)
    }
    pub fn confirm(reason: &str) -> Presence {
        if !available() {
            return Presence::Unavailable;
        }
        match UserConsentVerifier::RequestVerificationAsync(&HSTRING::from(reason)).and_then(|a| a.join()) {
            Ok(UserConsentVerificationResult::Verified) => Presence::Confirmed,
            Ok(_) => Presence::Cancelled,
            Err(_) => Presence::Unavailable,
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::process::Command;

    pub fn available() -> bool {
        which("pkcheck")
    }
    fn which(bin: &str) -> bool {
        std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(bin).is_file()))
    }
    /// Exit status of `pkcheck` as a presence answer: 0 authorized, 1 not authorized / dismissed, 126+ cannot ask at all.
    pub fn from_exit(code: Option<i32>) -> Presence {
        match code {
            Some(0) => Presence::Confirmed,
            Some(1) | Some(2) | Some(3) => Presence::Cancelled,
            _ => Presence::Unavailable,
        }
    }
    pub fn confirm(_reason: &str) -> Presence {
        if !available() {
            return Presence::Unavailable;
        }
        // The exec action asks for the account's own password through whatever polkit agent the desktop runs.
        let st = Command::new("pkcheck")
            .args(["--action-id", "org.freedesktop.policykit.exec", "--process", &std::process::id().to_string(), "--allow-user-interaction"])
            .status();
        match st {
            Ok(s) => from_exit(s.code()),
            Err(_) => Presence::Unavailable,
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn pkcheck_exit_codes() {
            assert_eq!(from_exit(Some(0)), Presence::Confirmed);
            assert_eq!(from_exit(Some(1)), Presence::Cancelled);
            assert_eq!(from_exit(Some(127)), Presence::Unavailable);
            assert_eq!(from_exit(None), Presence::Unavailable);
        }
    }
}

pub fn available() -> bool {
    #[cfg(target_os = "macos")]
    return mac::available();
    #[cfg(target_os = "windows")]
    return win::available();
    #[cfg(target_os = "linux")]
    return linux::available();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    false
}

pub fn confirm(reason: &str) -> Presence {
    #[cfg(target_os = "macos")]
    return mac::confirm(reason);
    #[cfg(target_os = "windows")]
    return win::confirm(reason);
    #[cfg(target_os = "linux")]
    return linux::confirm(reason);
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = reason;
        Presence::Unavailable
    }
}

/// The approval key for this OS, if there is one (macOS with a Secure Enclave).
pub fn default_signer(_data_dir: &std::path::Path) -> Option<Box<dyn Signer>> {
    #[cfg(target_os = "macos")]
    if mac::EnclaveSigner::usable() {
        return Some(Box::new(mac::EnclaveSigner { blob: _data_dir.join("approver.key") }));
    }
    None
}
