//! macOS: the node runs as "Vixi AI Computer Use", not as "Vixi AI". macOS attributes Accessibility and Screen Recording to
//! the app that is responsible for a process, so the node is started by a LaunchAgent whose first argument is the helper app's
//! launcher (`VixiHelper`, the one in ~/Applications/Vixi AI Computer Use.app); the launcher starts the real node as its
//! child. This is the same arrangement as the Swift Mac app (LaunchAgent.swift, HelperAppInstaller.swift), so a Mac that was
//! already set up keeps its permission grants. Without the packed helper (a dev build) the supervisor starts the node itself.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const LABEL: &str = "dev.tavix.node";
pub const HELPER_BUNDLE_ID: &str = "dev.tavix.mac.computeruse";
const HELPER_APP: &str = "Vixi AI Computer Use.app";

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

pub fn helper_app() -> PathBuf {
    home().join("Applications").join(HELPER_APP)
}
pub fn helper_launcher() -> PathBuf {
    helper_app().join("Contents/MacOS/VixiHelper")
}
pub const AUTOMATION_PANE: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";

/// Automation → Safari, asked as "Vixi AI Computer Use": starts the helper through LaunchServices (`open -a`; a child of
/// this app would be attributed to Vixi AI and refused without a prompt), which shows macOS's "wants access to control
/// Safari" prompt the first time and adds the Safari switch under Vixi AI Computer Use. Unless that ends in "granted",
/// System Settings opens on Privacy & Security → Automation so the user sees where the switch is. Runs on its own thread
/// (the prompt can wait for the user); a missing helper just opens the page.
pub fn request_safari_automation() {
    std::thread::spawn(|| {
        let app = helper_app();
        let mut answer = String::new();
        if app.is_dir() {
            let out = std::env::temp_dir().join(format!("vixi-safari-access-{}.txt", std::process::id()));
            let _ = std::fs::remove_file(&out);
            let ok = Command::new("/usr/bin/open")
                .args(["-n", "-W", "--stdout"]).arg(&out).arg("-a").arg(&app).args(["--args", "--request-access", "safari"])
                .status().map(|s| s.success()).unwrap_or(false);
            if ok { answer = std::fs::read_to_string(&out).unwrap_or_default(); }
            let _ = std::fs::remove_file(&out);
        }
        if !safari_answer_granted(&answer) {
            let _ = Command::new("/usr/bin/open").arg(AUTOMATION_PANE).status();
        }
    });
}

fn safari_answer_granted(answer: &str) -> bool {
    answer.lines().any(|l| l.trim() == "granted")
}

pub fn agent_plist_path() -> PathBuf {
    home().join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
}
fn stamp_path() -> PathBuf {
    home().join("Library/Application Support/Vixi AI/helper-app.sha256")
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// The LaunchAgent. `launcher` is None when the helper app is not installed (then the node runs unwrapped).
pub fn plist_xml(launcher: Option<&Path>, node_bin: &Path, node_home: &Path, log: &Path, driver: Option<&Path>) -> String {
    let l = launcher.map(|p| format!("<string>{}</string>", esc(&p.to_string_lossy()))).unwrap_or_default();
    let assoc = if launcher.is_some() { format!("<key>AssociatedBundleIdentifiers</key><array><string>{HELPER_BUNDLE_ID}</string></array>") } else { String::new() };
    let drv = driver.map(|d| format!("<key>HERMES_NODE_CUA_DRIVER</key><string>{}</string>", esc(&d.to_string_lossy()))).unwrap_or_default();
    // A new app version changes the agent file, so the node is reloaded from the updated bundle and reports the new version.
    let ver = crate::app_version().map(|v| format!("<key>VIXI_APP_VERSION</key><string>{}</string>", esc(v))).unwrap_or_default();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key><array>
    {l}<string>{bin}</string><string>--home</string><string>{home}</string><string>run</string>
  </array>
  {assoc}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>ExitTimeOut</key><integer>20</integer>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string>
    <key>VIXI_NODE_SUPERVISED</key><string>1</string>
    {drv}{ver}
  </dict>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#,
        bin = esc(&node_bin.to_string_lossy()),
        home = esc(&node_home.to_string_lossy()),
        log = esc(&log.to_string_lossy()),
    )
}

fn launchctl(args: &[&str]) -> (bool, String) {
    match Command::new("/bin/launchctl").args(args).output() {
        Ok(o) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
        Err(e) => (false, e.to_string()),
    }
}
fn domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

pub fn is_loaded() -> bool {
    launchctl(&["print", &format!("{}/{LABEL}", domain())]).0
}

/// `kickstart -k`: restart the node the agent runs (after the Safari switch changed: it advertises its browsers at connect).
pub fn restart() -> bool {
    launchctl(&["kickstart", "-k", &format!("{}/{LABEL}", domain())]).0
}

/// `bootout`: stop the node this app's agent runs (the app was signed out, item 75). Only an agent this app may manage (installed
/// app, agent running this app's node): the Swift Mac app's agent is never touched. `ensure_agent` loads it again at sign-in.
pub fn stop_agent(exe: &Path, node_bin: &Path) -> bool {
    let existing = std::fs::read_to_string(agent_plist_path()).ok();
    if existing.is_none() || !may_manage_agent(exe, node_bin, existing.as_deref()) || !is_loaded() {
        return false;
    }
    launchctl(&["bootout", &format!("{}/{LABEL}", domain())]).0
}

/// Unpack the packed helper app into ~/Applications when it is missing or differs from the one last installed.
pub fn sync_helper(zip: &Path) -> io::Result<bool> {
    unpack(zip, &home().join("Applications"), &helper_app(), &stamp_path())
}

/// Unpack the bundled cua-driver (Contents/Resources/CuaDriver.zip, the vendor-signed folder) into <node home>/computer/cua-driver,
/// where the node looks for it (`find_driver_binary`), when it is missing or differs from the one last installed.
pub fn sync_driver(zip: &Path, node_home: &Path) -> io::Result<bool> {
    let dir = node_home.join("computer");
    unpack(zip, &dir, &dir.join("cua-driver/cua-driver"), &home().join("Library/Application Support/Vixi AI/cua-driver.sha256"))
}

/// `ditto -x -k zip into` (ditto keeps the signatures intact) unless `stamp` already holds the zip's hash and `installed` exists.
/// The zip's top folder replaces the one there.
fn unpack(zip: &Path, into: &Path, installed: &Path, stamp: &Path) -> io::Result<bool> {
    use sha2::{Digest, Sha256};
    if !zip.is_file() {
        return Ok(false);
    }
    let sha = hex::encode(Sha256::digest(std::fs::read(zip)?));
    if std::fs::read_to_string(stamp).map(|s| s.trim() == sha).unwrap_or(false) && installed.exists() {
        return Ok(false);
    }
    std::fs::create_dir_all(into)?;
    if let Some(top) = installed.strip_prefix(into).ok().and_then(|r| r.components().next()) {
        let _ = std::fs::remove_dir_all(into.join(top));
    }
    let st = Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(zip).arg(into).status()?;
    if !st.success() || !installed.exists() {
        return Err(io::Error::other(format!("could not unpack {}", zip.display())));
    }
    if let Some(p) = stamp.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::write(stamp, sha)?;
    Ok(true)
}

/// Where the LaunchAgent may be touched: only an installed copy of the app (in /Applications or ~/Applications) may write or reload
/// it, and only when no agent exists yet or the existing one already runs this app's node. A dev build in a build folder, or a
/// Mac where the Swift Mac app owns the agent, is left alone (it then only watches the node it finds on node.sock).
pub fn may_manage_agent(exe: &Path, node_bin: &Path, existing_plist: Option<&str>) -> bool {
    let installed = exe.starts_with("/Applications") || exe.starts_with(home().join("Applications"));
    let ours = match existing_plist {
        None => true,
        Some(x) => x.contains(&*esc(&node_bin.to_string_lossy())),
    };
    installed && ours
}

/// A loaded agent that runs a node on this node home: then the app only watches it instead of starting a second node.
pub fn agent_runs_home(home_dir: &Path) -> bool {
    std::fs::read_to_string(agent_plist_path()).map(|x| x.contains(&*esc(&home_dir.to_string_lossy()))).unwrap_or(false) && is_loaded()
}

/// Decides, now, whether launchd runs the node for `node_home` (asked by the supervisor every time the node has to come up, so
/// a Mac paired after launch gets its agent then): installs/loads this app's agent when it may manage it and the Mac is paired,
/// otherwise reports whether somebody's loaded agent (the Swift Mac app's) already runs this home.
pub fn own_or_watch(exe: &Path, node_bin: &Path, node_home: &Path, log: &Path, paired: bool) -> bool {
    let existing = std::fs::read_to_string(agent_plist_path()).ok();
    if paired && may_manage_agent(exe, node_bin, existing.as_deref()) && helper_launcher().is_file() {
        match ensure_agent(node_bin, node_home, log) {
            Ok(_) => return true,
            Err(e) => log::warn!("LaunchAgent not installed: {e}"),
        }
    }
    agent_runs_home(node_home)
}

/// Writes the agent when its content changed (the app moved, a new node build) and (re)loads it. Returns whether it changed.
pub fn ensure_agent(node_bin: &Path, node_home: &Path, log: &Path) -> io::Result<bool> {
    let launcher = helper_launcher();
    let launcher = launcher.is_file().then_some(launcher.as_path());
    let driver = node_home.join("computer/cua-driver/cua-driver");
    let xml = plist_xml(launcher, node_bin, node_home, log, driver.is_file().then_some(driver.as_path()));
    let path = agent_plist_path();
    if std::fs::read_to_string(&path).ok().as_deref() == Some(xml.as_str()) && is_loaded() {
        return Ok(false);
    }
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::write(&path, &xml)?;
    launchctl(&["bootout", &format!("{}/{LABEL}", domain())]);
    let (ok, out) = launchctl(&["bootstrap", &domain(), &path.to_string_lossy()]);
    if !ok && !out.contains("already") {
        return Err(io::Error::other(format!("launchctl: {}", out.trim())));
    }
    Ok(true)
}

/// Who runs the LaunchAgent `dev.tavix.node`.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum AgentOwner {
    /// No agent file.
    Nobody,
    /// This app's node binary.
    Us,
    /// Anything else, normally the Swift Mac app (`hermes-node` in its venv).
    Other,
}

pub fn agent_owner(node_bin: &Path, existing_plist: Option<&str>) -> AgentOwner {
    match existing_plist {
        None => AgentOwner::Nobody,
        Some(x) if x.contains(&*esc(&node_bin.to_string_lossy())) => AgentOwner::Us,
        Some(_) => AgentOwner::Other,
    }
}

fn installed(exe: &Path) -> bool {
    exe.starts_with("/Applications") || exe.starts_with(home().join("Applications"))
}

/// Where the other app's agent file is kept while this app runs the node, so it can be put back untouched.
pub fn swift_backup_path() -> PathBuf {
    home().join("Library/Application Support/Vixi AI/swift-agent-backup.plist")
}

/// Migration from the Swift Mac app's agent. Never automatic: the tray item calls this only after the person confirmed.
/// The other app's agent file is copied aside first (never overwritten if a backup is already there), then this app's agent
/// replaces it (`ensure_agent` stops the running node and starts this app's). Refused for a dev build, when the helper app
/// is missing, or when the agent is not another app's.
pub fn take_over_agent(exe: &Path, node_bin: &Path, node_home: &Path, log: &Path) -> Result<(), String> {
    if !installed(exe) {
        return Err("Only an installed copy of Vixi AI (in Applications) can take over.".into());
    }
    if !helper_launcher().is_file() {
        return Err("The Computer Use helper app is not installed.".into());
    }
    let existing = std::fs::read_to_string(agent_plist_path()).ok();
    if agent_owner(node_bin, existing.as_deref()) != AgentOwner::Other {
        return Err("There is nothing to take over.".into());
    }
    let backup = swift_backup_path();
    if !backup.exists() {
        if let Some(d) = backup.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        std::fs::write(&backup, existing.unwrap_or_default()).map_err(|e| e.to_string())?;
    }
    match ensure_agent(node_bin, node_home, log) {
        Ok(_) => Ok(()),
        Err(e) => {
            let _ = restore_backup();
            Err(e.to_string())
        }
    }
}

fn restore_backup() -> Result<(), String> {
    let backup = swift_backup_path();
    let old = std::fs::read_to_string(&backup).map_err(|_| "No saved agent to put back.".to_string())?;
    let path = agent_plist_path();
    std::fs::write(&path, old).map_err(|e| e.to_string())?;
    launchctl(&["bootout", &format!("{}/{LABEL}", domain())]);
    let (ok, out) = launchctl(&["bootstrap", &domain(), &path.to_string_lossy()]);
    if !ok && !out.contains("already") {
        return Err(format!("launchctl: {}", out.trim()));
    }
    let _ = std::fs::remove_file(backup);
    Ok(())
}

/// Hands the agent back to the other app (its saved file is put back and loaded).
pub fn give_back_agent() -> Result<(), String> {
    restore_backup()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_installed_app_may_touch_an_agent_that_is_not_its_own() {
        let bin = Path::new("/Applications/Vixi AI.app/Contents/MacOS/vixi-node");
        let exe = Path::new("/Applications/Vixi AI.app/Contents/MacOS/vixi-ai");
        assert!(may_manage_agent(exe, bin, None), "installed, no agent yet");
        assert!(may_manage_agent(exe, bin, Some("<string>/Applications/Vixi AI.app/Contents/MacOS/vixi-node</string>")), "its own agent");
        assert!(!may_manage_agent(exe, bin, Some("<string>/Users/a/Library/Application Support/Tavix/venv/bin/hermes-node</string>")), "the Swift app's agent");
        assert!(!may_manage_agent(Path::new("/Users/a/dev/x/target/debug/bundle/macos/Vixi AI.app/Contents/MacOS/vixi-ai"), bin, None), "a dev build");
    }

    #[test]
    fn agent_owner_is_told_from_the_node_path() {
        let bin = Path::new("/Applications/Vixi AI.app/Contents/MacOS/vixi-node");
        assert_eq!(agent_owner(bin, None), AgentOwner::Nobody);
        assert_eq!(agent_owner(bin, Some("<string>/Applications/Vixi AI.app/Contents/MacOS/vixi-node</string>")), AgentOwner::Us);
        assert_eq!(agent_owner(bin, Some("<string>/Users/a/Library/Application Support/Tavix/venv/bin/hermes-node</string>")), AgentOwner::Other);
    }

    #[test]
    fn a_dev_build_cannot_take_over() {
        let r = take_over_agent(Path::new("/Users/a/dev/x/target/debug/vixi-ai"), Path::new("/x/vixi-node"), Path::new("/h"), Path::new("/l"));
        assert!(r.is_err());
    }

    #[test]
    fn agent_runs_the_node_under_the_helper_identity() {
        let x = plist_xml(Some(Path::new("/Users/a/Applications/Vixi AI Computer Use.app/Contents/MacOS/VixiHelper")), Path::new("/Applications/Vixi AI.app/Contents/MacOS/vixi-node"), Path::new("/Users/a/Library/Application Support/Tavix/node"), Path::new("/tmp/n&n.log"), None);
        let launcher = x.find("VixiHelper").unwrap();
        let node = x.find("vixi-node").unwrap();
        assert!(launcher < node, "the launcher is the first program argument");
        assert!(x.contains("<string>--home</string>") && x.contains("<string>run</string>"));
        assert!(x.contains(HELPER_BUNDLE_ID) && x.contains("dev.tavix.node"));
        assert!(x.contains("n&amp;n.log"), "paths are XML-escaped");
        assert!(!x.contains("HERMES_NODE_CUA_DRIVER"));
        // above the node's 14 s stop budget: without it `launchctl bootout` SIGKILLs the node after ~5 s (S13-B1)
        assert!(x.contains("<key>ExitTimeOut</key><integer>20</integer>"));
        plist::Value::from_reader_xml(x.as_bytes()).expect("valid plist");
    }

    #[test]
    fn without_the_helper_app_the_node_runs_unwrapped() {
        let x = plist_xml(None, Path::new("/x/vixi-node"), Path::new("/h"), Path::new("/l"), Some(Path::new("/d/cua-driver")));
        assert!(!x.contains("VixiHelper") && !x.contains("AssociatedBundleIdentifiers"));
        assert!(x.contains("HERMES_NODE_CUA_DRIVER"));
        plist::Value::from_reader_xml(x.as_bytes()).expect("valid plist");
    }

    #[test]
    fn safari_automation_answer() {
        assert!(safari_answer_granted("granted\n"));
        assert!(!safari_answer_granted("denied\n"));
        assert!(!safari_answer_granted("unknown -600\n"));
        assert!(!safari_answer_granted(""));
    }

    #[test]
    fn missing_zip_is_not_an_error() {
        assert!(!sync_helper(Path::new("/nonexistent/VixiAIComputerUse.zip")).unwrap());
    }

    #[test]
    fn unpack_installs_once_then_only_on_change() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("src/cua-driver");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("cua-driver"), "v1").unwrap();
        let zip = d.path().join("CuaDriver.zip");
        let pack = |z: &Path| assert!(Command::new("/usr/bin/ditto").args(["-c", "-k", "--keepParent"]).arg(&src).arg(z).status().unwrap().success());
        pack(&zip);
        let (into, stamp) = (d.path().join("home/computer"), d.path().join("stamp"));
        let bin = into.join("cua-driver/cua-driver");
        std::fs::create_dir_all(into.join("cua-driver")).unwrap();
        std::fs::write(into.join("cua-driver/stale"), "old").unwrap();
        assert!(unpack(&zip, &into, &bin, &stamp).unwrap(), "first install");
        assert_eq!(std::fs::read_to_string(&bin).unwrap(), "v1");
        assert!(!into.join("cua-driver/stale").exists(), "the old folder is replaced, not merged");
        assert!(!unpack(&zip, &into, &bin, &stamp).unwrap(), "same zip: nothing to do");
        std::fs::write(src.join("cua-driver"), "v2").unwrap();
        pack(&zip);
        assert!(unpack(&zip, &into, &bin, &stamp).unwrap(), "new build");
        assert_eq!(std::fs::read_to_string(&bin).unwrap(), "v2");
    }
}
