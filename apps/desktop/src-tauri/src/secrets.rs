//! Tokens and the device key live in the OS keychain (macOS Keychain, Windows Credential Manager, Secret Service on
//! Linux), never in the web view's storage. One entry per key under the service "dev.tavix.desktop" (never the Swift Mac app's "Vixi AI" entries: those belong to another signature and would prompt for the login password).

use keyring::Entry;

const SERVICE: &str = "dev.tavix.desktop";

fn entry(key: &str) -> Result<Entry, String> {
    if key.is_empty() || key.len() > 200 {
        return Err("bad key".into());
    }
    Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

/// Debug builds only: secrets live in a plain 0600 file (`VIXI_DEV_SECRETS_FILE`, default
/// `~/Library/Application Support/Vixi AI Dev/dev-secrets.json`) instead of the login keychain. Ad-hoc re-signed debug rebuilds
/// have a new code identity each time, so every keychain access would re-prompt for the login password. Set
/// `VIXI_USE_KEYCHAIN=1` to opt back in. Compiled out of release builds, which always use the OS keychain.
#[cfg(debug_assertions)]
fn dev_file() -> Option<std::path::PathBuf> {
    if let Some(p) = std::env::var_os("VIXI_DEV_SECRETS_FILE").filter(|p| !p.is_empty()) {
        return Some(p.into());
    }
    if std::env::var_os("VIXI_USE_KEYCHAIN").is_some() {
        return None;
    }
    let base = std::env::var_os("HOME").map(std::path::PathBuf::from)?;
    let dir = if cfg!(target_os = "macos") { base.join("Library/Application Support/Vixi AI Dev") } else { base.join(".vixi-ai-dev") };
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("dev-secrets.json"))
}
/// Release builds on macOS: the keychain item is pinned to the exact build that created it (these builds are self-signed, no Team
/// ID), so EVERY new build asked for the login password again. Secrets therefore live in a 0600 file in the app's own data folder
/// (same protection as the node's tokens next to it); the old keychain vault is read once, to move its contents over, and never
/// written again. A Developer-ID-signed build can go back to the keychain by removing this (docs/runbooks/mac-release.md).
#[cfg(not(debug_assertions))]
fn dev_file() -> Option<std::path::PathBuf> {
    if !cfg!(target_os = "macos") || std::env::var_os("VIXI_USE_KEYCHAIN").is_some() {
        return None;
    }
    let dir = std::env::var_os("HOME").map(std::path::PathBuf::from)?.join("Library/Application Support/dev.tavix.desktop");
    std::fs::create_dir_all(&dir).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    Some(dir.join("secrets.json"))
}

fn file_load(p: &std::path::Path) -> std::collections::BTreeMap<String, String> {
    std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
/// Every window's commands run in this one process: a read-modify-write of the secrets file (set/delete) is one critical
/// section, so two windows storing different keys at once cannot lose each other's change.
static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn file_lock() -> std::sync::MutexGuard<'static, ()> {
    FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Temp file + rename (0600 from the start), never a half-written file a second window could read.
fn file_save(p: &std::path::Path, m: &std::collections::BTreeMap<String, String>) -> Result<(), String> {
    crate::chatwin::write_atomic(p, serde_json::to_string(m).map_err(|e| e.to_string())?.as_bytes()).map_err(|e| e.to_string())
}

/// The keychain can stop to ask the person for a password: never on the thread that paints the window, and never forever. A new build's
/// first read waits for a HUMAN (type the login password, Always Allow), so the limit is minutes, not seconds (a 5 s cap aborted the
/// prompt and sign-in failed with "Can't open Vixi", seen 2026-11-23). The call runs on its own thread and the command gives up after
/// `KEYCHAIN_TIMEOUT` with a clear error (the page shows the notice while it waits and
/// hides it when this returns; a stuck call is abandoned, a retry starts a new one).
const KEYCHAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);
const KEYCHAIN_TIMED_OUT: &str = "macOS did not answer the keychain request in time. Try again, and choose Always Allow if it asks.";

fn run_bounded<T: Send + 'static>(limit: std::time::Duration, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let _ = tx.send(f()); });
    rx.recv_timeout(limit).unwrap_or_else(|_| Err(KEYCHAIN_TIMED_OUT.into()))
}

#[tauri::command]
pub async fn secret_get(key: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || run_bounded(KEYCHAIN_TIMEOUT, move || get(&key))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn secret_set(key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_bounded(KEYCHAIN_TIMEOUT, move || set(&key, &value))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn secret_delete(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_bounded(KEYCHAIN_TIMEOUT, move || delete(&key))).await.map_err(|e| e.to_string())?
}

/// Linux without a Secret Service (no gnome-keyring/KWallet running: a minimal desktop, a container, a headless session):
/// the keychain calls fail with PlatformFailure/NoStorageAccess and the app would be unusable. Then, and only then, secrets
/// go to a 0600 file in the user's config dir. A working keychain is always preferred.
fn linux_unavailable(e: &keyring::Error) -> bool {
    cfg!(target_os = "linux") && matches!(e, keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_))
}
fn linux_fallback_file() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config")))?;
    let dir = base.join("vixi-ai");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("secrets.json"))
}

/// All secrets live in ONE keychain item (a JSON map) that is read once per launch and kept in memory. One item means at most one
/// macOS password prompt (the item the app created itself is then readable without one while its signature is stable), instead of one
/// prompt per key. Items from the old one-entry-per-key layout are not read (they were made by differently signed builds and would
/// prompt each time): the person signs in once again.
const VAULT_KEY: &str = "vault-v2";
static VAULT: std::sync::Mutex<Option<std::collections::BTreeMap<String, String>>> = std::sync::Mutex::new(None);

fn vault_entry() -> Result<Entry, keyring::Error> {
    Entry::new(SERVICE, VAULT_KEY)
}

fn with_vault<R>(f: impl FnOnce(&mut std::collections::BTreeMap<String, String>) -> R, save: bool) -> Result<R, keyring::Error> {
    let mut g = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        let loaded = match vault_entry()?.get_password() {
            Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
            Err(keyring::Error::NoEntry) => Default::default(),
            Err(e) => return Err(e),
        };
        *g = Some(loaded);
    }
    let map = g.as_mut().expect("loaded above");
    let out = f(map);
    if save {
        vault_entry()?.set_password(&serde_json::to_string(&*map).unwrap_or_else(|_| "{}".into()))?;
    }
    Ok(out)
}

fn get(key: &str) -> Result<Option<String>, String> {
    entry(key)?; // validates the key
    if let Some(p) = dev_file() {
        let m = file_load(&p);
        if let Some(v) = m.get(key) {
            return Ok(Some(v.clone()));
        }
        #[cfg(not(debug_assertions))]
        if !p.exists() {
            // First start on the file store: move the keychain vault over once (this is the last keychain prompt), then never read it again.
            match with_vault(|v| v.clone(), false) {
                Ok(v) if !v.is_empty() => { file_save(&p, &v)?; return Ok(v.get(key).cloned()); }
                Ok(_) => { file_save(&p, &m)?; }
                Err(e) => return Err(e.to_string()),
            }
        }
        return Ok(None);
    }
    match with_vault(|m| m.get(key).cloned(), false) {
        Ok(v) => Ok(v),
        Err(e) if linux_unavailable(&e) => Ok(linux_fallback_file().and_then(|p| file_load(&p).get(key).cloned())),
        Err(e) => Err(e.to_string()),
    }
}

fn set(key: &str, value: &str) -> Result<(), String> {
    entry(key)?;
    if let Some(p) = dev_file() {
        let _g = file_lock();
        let mut m = file_load(&p);
        m.insert(key.to_owned(), value.to_owned());
        return file_save(&p, &m);
    }
    match with_vault(|m| { m.insert(key.to_owned(), value.to_owned()); }, true) {
        Ok(()) => Ok(()),
        Err(e) if linux_unavailable(&e) => {
            log::warn!("no Secret Service: keeping secrets in a 0600 file");
            let p = linux_fallback_file().ok_or("no place to keep secrets")?;
            let mut m = file_load(&p);
            m.insert(key.to_owned(), value.to_owned());
            file_save(&p, &m)
        }
        Err(e) => Err(e.to_string()),
    }
}

fn delete(key: &str) -> Result<(), String> {
    entry(key)?;
    if let Some(p) = dev_file() {
        let _g = file_lock();
        let mut m = file_load(&p);
        m.remove(key);
        return file_save(&p, &m);
    }
    match with_vault(|m| { m.remove(key); }, true) {
        Ok(()) => Ok(()),
        Err(e) if linux_unavailable(&e) => {
            if let Some(p) = linux_fallback_file() {
                let mut m = file_load(&p);
                m.remove(key);
                file_save(&p, &m)?;
            }
            Ok(())
        }
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stuck_keychain_call_times_out_instead_of_hanging() {
        let t = std::time::Instant::now();
        let r: Result<(), String> = run_bounded(std::time::Duration::from_millis(100), || { std::thread::sleep(std::time::Duration::from_secs(3)); Ok(()) });
        assert_eq!(r.unwrap_err(), KEYCHAIN_TIMED_OUT);
        assert!(t.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(run_bounded(std::time::Duration::from_secs(1), || Ok(7)).unwrap(), 7);
    }

    #[test]
    fn file_backend_round_trips() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("s.json");
        let mut m = file_load(&p);
        assert!(m.is_empty());
        m.insert("a".into(), "b".into());
        file_save(&p, &m).unwrap();
        assert_eq!(file_load(&p).get("a").map(String::as_str), Some("b"));
    }

    #[test]
    fn concurrent_sets_from_two_windows_do_not_lose_keys() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("s.json");
        let hs: Vec<_> = (0..8).map(|t| { let p = p.clone(); std::thread::spawn(move || { for i in 0..25 {
            let _g = file_lock();
            let mut m = file_load(&p);
            m.insert(format!("k{t}-{i}"), "v".into());
            file_save(&p, &m).unwrap();
        } }) }).collect();
        for h in hs { h.join().unwrap(); }
        assert_eq!(file_load(&p).len(), 200);
    }

    #[test]
    fn keys_are_validated_before_the_keychain_is_touched() {
        assert!(entry("").is_err());
        assert!(entry(&"k".repeat(201)).is_err());
    }
}
