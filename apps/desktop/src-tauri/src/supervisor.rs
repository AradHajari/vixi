//! Keeps the bundled `vixi-node` sidecar running: starts it once this computer is paired, restarts it with
//! exponential backoff when it dies, never starts a second node when one already answers on the local API, and
//! stops the whole process tree when the app quits (or crashes: see `group`).

use crate::nodeapi::NodeApi;
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SupState {
    /// This computer is not paired with an account yet.
    Unpaired,
    /// The device was removed from the account: `revoked.json` is in the node home (or the node exited with status 3).
    /// Nothing is started again until a new pairing deletes the file.
    Revoked,
    Starting,
    Running,
    /// Waiting before the next restart.
    Backoff,
    /// The user stopped it from the UI.
    Paused,
    /// A node we did not start (for example the Linux systemd service) is already answering.
    External,
    /// The sidecar binary is not where it should be.
    Missing,
    /// The app is quitting.
    Stopped,
    /// Nobody is signed in to this app (item 75): the node is held (or was stopped at sign-out) until someone signs in.
    SignedOut,
}

/// Why the node is about to stop, for the agent it runs: a turn that this cuts off then says "you signed out" or "Vixi AI was
/// updated" instead of "Vixi restarted while working" (python hermes_node/runner.py `_note_stop_reason` reads the file, and
/// hermes_cloud/stop_reason.py says the words). Written BEFORE the stop is asked for; a read older than two minutes is ignored.
pub const STOP_REASON_FILE: &str = "stop-reason.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopReason {
    SignedOut,
    AppQuit,
    AppRestarted,
}

impl StopReason {
    pub fn code(self) -> &'static str {
        match self {
            StopReason::SignedOut => "signed_out",
            StopReason::AppQuit => "app_quit",
            StopReason::AppRestarted => "app_restarted",
        }
    }
}

/// Best effort: a failed write only means the turn reads "restarted" instead of the exact cause.
pub fn note_stop_reason(home: &std::path::Path, reason: StopReason) {
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
    let body = json!({ "reason": reason.code(), "at": at }).to_string();
    let tmp = home.join(format!("{STOP_REASON_FILE}.tmp"));
    if std::fs::write(&tmp, body).is_ok() {
        let _ = std::fs::rename(&tmp, home.join(STOP_REASON_FILE));
    }
}

pub fn backoff(failures: u32) -> Duration {
    Duration::from_secs((1u64 << failures.min(6)).min(60))
}

enum Cmd {
    Start,
    Stop,
    Restart,
    Quit,
    /// The app's sign-in state (`session_state` from the UI): false stops the node and holds it, true lets it come up.
    Session(bool),
}

type OnChange = Arc<dyn Fn(SupState) + Send + Sync>;

/// What the supervisor may ask of an outside service manager (launchd on macOS) each time the node has to come up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExternalOp {
    /// Decide who runs the node now, installing/loading the service when this app owns it. True: the service runs the
    /// node for this home, so no child is started.
    Ensure,
    /// Restart the service's node (after a new pairing or a settings change).
    Restart,
    /// Stop the service's node for now (the app was signed out); a later `Ensure` brings it back.
    Stop,
}

pub type External = Arc<dyn Fn(ExternalOp) -> bool + Send + Sync>;

/// How long a service-run node may stay silent before the state says so (Backoff) instead of Starting.
const EXTERNAL_START_GRACE: Duration = Duration::from_secs(15);

#[derive(Clone)]
pub struct Supervisor {
    tx: Sender<Cmd>,
    state: Arc<Mutex<SupState>>,
}

pub struct Config {
    pub api: NodeApi,
    pub bin: Option<PathBuf>,
    pub log_file: PathBuf,
    /// The service manager that may run the node instead of this app. Asked every time, never decided once: a computer
    /// paired after launch gets its LaunchAgent then.
    pub external: Option<External>,
    /// The app on this machine is not known to be signed out (lib.rs: no `signed-out` marker, which `session_state` keeps). The
    /// node is not started after a sign-out until the next sign-in (item 75).
    pub signed_in: bool,
}

impl Supervisor {
    pub fn spawn(cfg: Config, on_change: OnChange) -> (Self, std::thread::JoinHandle<()>) {
        let (tx, rx) = channel();
        let state = Arc::new(Mutex::new(SupState::Unpaired));
        let st = state.clone();
        let handle = std::thread::Builder::new()
            .name("node-supervisor".into())
            .spawn(move || {
                let set = |s: SupState| {
                    let mut g = st.lock().unwrap_or_else(|e| e.into_inner());
                    if *g != s {
                        *g = s;
                        drop(g);
                        on_change(s);
                    }
                };
                let mut child: Option<(Child, group::Group)> = None;
                let mut want = true;
                let mut failures = 0u32;
                let mut started = Instant::now();
                let mut next_try = Instant::now();
                let mut last_ping = Instant::now() - Duration::from_secs(10);
                // A restart was asked for and has not reached a service-run node yet.
                let mut kick = false;
                // Since when a service-run node has not answered.
                let mut ext_down: Option<Instant> = None;
                let mut signed_in = cfg.signed_in;
                loop {
                    match rx.recv_timeout(Duration::from_millis(500)) {
                        Ok(Cmd::Quit) | Err(RecvTimeoutError::Disconnected) => {
                            stop_child(&mut child);
                            set(SupState::Stopped);
                            return;
                        }
                        Ok(Cmd::Stop) => {
                            want = false;
                            stop_child(&mut child);
                            set(SupState::Paused);
                        }
                        Ok(Cmd::Start) => {
                            want = true;
                            failures = 0;
                            next_try = Instant::now();
                        }
                        Ok(Cmd::Restart) => {
                            stop_child(&mut child);
                            want = true;
                            failures = 0;
                            next_try = Instant::now();
                            kick = true;
                            ext_down = None;
                        }
                        Ok(Cmd::Session(on)) => {
                            if signed_in != on {
                                log::info!("app session: {}", if on { "signed in" } else { "signed out" });
                            }
                            let was = std::mem::replace(&mut signed_in, on);
                            if on {
                                if !was {
                                    failures = 0;
                                    next_try = Instant::now();
                                    if !want {
                                        set(SupState::Paused);
                                    }
                                }
                            } else {
                                // Also when already signed out (the UI confirms it at launch): a node a service still runs
                                // from before goes down too. Both stops are no-ops when nothing runs.
                                stop_child(&mut child);
                                if let Some(ext) = cfg.external.as_ref() {
                                    ext(ExternalOp::Stop);
                                }
                                kick = false;
                                ext_down = None;
                                set(SupState::SignedOut);
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    if let Some((c, _)) = child.as_mut() {
                        match c.try_wait() {
                            Ok(Some(status)) => {
                                log::warn!("node exited: {status}");
                                let code = status.code();
                                child = None;
                                if cfg.api.revoked() {
                                    // The CLI exits 0 when the account removed this computer; the file is the signal.
                                    // `want` stays: the launch gate below holds until a new pairing deletes the file.
                                    set(SupState::Revoked);
                                } else if code == Some(3) {
                                    want = false;
                                    set(SupState::Revoked);
                                } else if code == Some(2) {
                                    want = false;
                                    set(SupState::Unpaired);
                                } else {
                                    if started.elapsed() > Duration::from_secs(60) {
                                        failures = 0;
                                    }
                                    failures += 1;
                                    next_try = Instant::now() + backoff(failures);
                                    set(SupState::Backoff);
                                }
                            }
                            Ok(None) => {
                                if last_ping.elapsed() >= Duration::from_secs(2) {
                                    last_ping = Instant::now();
                                    if cfg
                                        .api
                                        .request("ping", json!({}), Duration::from_secs(3))
                                        .is_ok()
                                    {
                                        set(SupState::Running);
                                    }
                                }
                            }
                            Err(e) => log::warn!("node wait failed: {e}"),
                        }
                        continue;
                    }
                    if !want || Instant::now() < next_try {
                        continue;
                    }
                    if !signed_in {
                        set(SupState::SignedOut);
                        // A node a service brought up anyway (launchd loads this app's agent again at the next login, before or
                        // without the app's window) goes down too. Only when one answers: nothing is asked of the service else.
                        if cfg.api.request("ping", json!({}), Duration::from_secs(2)).is_ok() {
                            if let Some(ext) = cfg.external.as_ref() {
                                ext(ExternalOp::Stop);
                            }
                        }
                        next_try = Instant::now() + Duration::from_secs(5);
                        continue;
                    }
                    if cfg.api.revoked() {
                        set(SupState::Revoked);
                        kick = false;
                        ext_down = None;
                        next_try = Instant::now() + Duration::from_secs(1);
                        continue;
                    }
                    if !cfg.api.paired() {
                        set(SupState::Unpaired);
                        kick = false;
                        ext_down = None;
                        next_try = Instant::now() + Duration::from_secs(1);
                        continue;
                    }
                    if kick {
                        // A restart with no child of ours: when the service runs the node, restart it there.
                        kick = false;
                        if let Some(ext) = cfg.external.as_ref() {
                            if ext(ExternalOp::Ensure) {
                                ext(ExternalOp::Restart);
                                ext_down = Some(Instant::now());
                                set(SupState::Starting);
                                next_try = Instant::now() + Duration::from_secs(3);
                                continue;
                            }
                        }
                    }
                    if cfg
                        .api
                        .request("ping", json!({}), Duration::from_secs(2))
                        .is_ok()
                    {
                        ext_down = None;
                        set(SupState::External);
                        next_try = Instant::now() + Duration::from_secs(5);
                        continue;
                    }
                    if cfg.external.as_ref().is_some_and(|ext| ext(ExternalOp::Ensure)) {
                        let since = *ext_down.get_or_insert_with(Instant::now);
                        set(if since.elapsed() > EXTERNAL_START_GRACE { SupState::Backoff } else { SupState::Starting });
                        next_try = Instant::now() + Duration::from_secs(5);
                        continue;
                    }
                    ext_down = None;
                    let Some(bin) = cfg.bin.as_ref().filter(|b| b.is_file()) else {
                        log::error!("node sidecar not found");
                        set(SupState::Missing);
                        next_try = Instant::now() + Duration::from_secs(10);
                        continue;
                    };
                    match launch(bin, &cfg) {
                        Ok(c) => {
                            log::info!("node started (pid {})", c.0.id());
                            child = Some(c);
                            started = Instant::now();
                            set(SupState::Starting);
                        }
                        Err(e) => {
                            log::error!("could not start the node: {e}");
                            failures += 1;
                            next_try = Instant::now() + backoff(failures);
                            set(SupState::Backoff);
                        }
                    }
                }
            })
            .expect("spawn supervisor thread");
        (Self { tx, state }, handle)
    }

    pub fn state(&self) -> SupState {
        *self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn start(&self) {
        let _ = self.tx.send(Cmd::Start);
    }
    pub fn stop(&self) {
        let _ = self.tx.send(Cmd::Stop);
    }
    pub fn restart(&self) {
        let _ = self.tx.send(Cmd::Restart);
    }
    pub fn quit(&self) {
        let _ = self.tx.send(Cmd::Quit);
    }
    /// The UI's sign-in state changed (or was confirmed at launch).
    pub fn session(&self, signed_in: bool) {
        let _ = self.tx.send(Cmd::Session(signed_in));
    }
}

/// `$VIXI_NODE_BIN`, else on Windows the bundled embeddable Python (`node\\python.exe`, the resource folder that
/// tauri.windows.conf.json installs next to the app; built by scripts/linux/Dockerfile.windows), else `vixi-node` next to
/// the app's executable (Tauri's `externalBin` puts it there).
pub fn sidecar_path() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("VIXI_NODE_BIN").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(p));
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    Some(sidecar_in(&dir, cfg!(windows)))
}

pub fn sidecar_in(dir: &std::path::Path, windows: bool) -> PathBuf {
    if windows {
        let py = dir.join("node").join("python.exe");
        if py.is_file() {
            return py;
        }
        return dir.join("vixi-node.exe");
    }
    dir.join("vixi-node")
}

/// A Python interpreter (the Windows embeddable one) runs the node as `python -I -m hermes_node`; a frozen `vixi-node`
/// binary is run directly.
pub fn is_python(bin: &std::path::Path) -> bool {
    bin.file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("python") || s.eq_ignore_ascii_case("pythonw"))
}

pub fn node_command(bin: &PathBuf, home: &std::path::Path) -> Command {
    let mut cmd = Command::new(bin);
    if is_python(bin) {
        // -I: ignore PYTHON* variables and the user site, so nothing on this computer can change what the node imports.
        cmd.args(["-I", "-m", "hermes_node"]);
    }
    cmd.arg("--home").arg(home);
    // Child processes inherit nothing sensitive from us beyond the normal environment; these make Python flush its output line by line.
    cmd.env("PYTHONUNBUFFERED", "1")
        .env("PYTHONUTF8", "1");
    // The node reports the app's version, so Devices can tell an up-to-date install from one that must be reinstalled.
    if let Some(v) = crate::app_version() {
        cmd.env("VIXI_APP_VERSION", v);
    }
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn launch(bin: &PathBuf, cfg: &Config) -> std::io::Result<(Child, group::Group)> {
    rotate_log(&cfg.log_file);
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&cfg.log_file)?;
    let mut cmd = node_command(bin, &cfg.api.home);
    cmd.arg("run").stdout(log.try_clone()?).stderr(log);
    group::prepare(&mut cmd);
    let child = cmd.spawn()?;
    let g = group::Group::adopt(&child);
    Ok((child, g))
}

fn rotate_log(p: &PathBuf) {
    if std::fs::metadata(p)
        .map(|m| m.len() > 5_000_000)
        .unwrap_or(false)
    {
        let _ = std::fs::rename(p, p.with_extension("log.1"));
    }
}

fn stop_child(child: &mut Option<(Child, group::Group)>) {
    if let Some((mut c, g)) = child.take() {
        g.terminate(&mut c);
        let _ = c.wait();
    }
}

#[cfg(windows)]
pub(crate) mod group {
    //! One Job Object per node process: closing it (stop, quit or a crash of this app) kills the whole tree, including
    //! the Python child that PyInstaller's launcher starts.
    use std::os::windows::io::AsRawHandle;
    use std::process::{Child, Command};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Group(HANDLE);
    // The handle is only used from the supervisor thread.
    unsafe impl Send for Group {}

    pub fn prepare(_: &mut Command) {}

    /// The Job Object already holds the whole tree.
    pub fn own_process_group(_: &mut Command) {}

    impl Group {
        pub fn adopt(child: &Child) -> Self {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if !job.is_null() {
                    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                    SetInformationJobObject(
                        job,
                        JobObjectExtendedLimitInformation,
                        &info as *const _ as *const _,
                        std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                    );
                    AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE);
                }
                Group(job)
            }
        }
        pub fn terminate(&self, child: &mut Child) {
            unsafe {
                if !self.0.is_null() {
                    TerminateJobObject(self.0, 1);
                }
            }
            let _ = child.kill();
        }
    }
    impl Drop for Group {
        fn drop(&mut self) {
            unsafe {
                if !self.0.is_null() {
                    CloseHandle(self.0);
                }
            }
        }
    }
}

#[cfg(unix)]
pub(crate) mod group {
    #[cfg(target_os = "linux")]
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};
    use std::time::{Duration, Instant};

    pub struct Group;

    pub fn prepare(cmd: &mut Command) {
        #[cfg(target_os = "linux")]
        unsafe {
            // If this app dies without cleaning up, the kernel signals the node so it does not linger.
            cmd.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                Ok(())
            });
        }
        #[cfg(not(target_os = "linux"))]
        let _ = cmd;
    }

    impl Group {
        pub fn adopt(_: &Child) -> Self {
            Group
        }
        /// SIGTERM first (the PyInstaller launcher forwards it to Python), SIGKILL after three seconds. A child started in its
        /// own process group (`own_process_group`, the pairing login) is signalled as a group, so the onefile launcher's
        /// Python child goes too even when SIGKILL is needed; for any other child the group calls fail harmlessly (ESRCH).
        pub fn terminate(&self, child: &mut Child) {
            let pid = child.id() as libc::pid_t;
            unsafe {
                libc::kill(pid, libc::SIGTERM);
                libc::kill(-pid, libc::SIGTERM);
            }
            let t = Instant::now();
            while t.elapsed() < Duration::from_secs(3) {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
            let _ = child.kill();
        }
    }

    /// Start the child as the leader of a new process group, so `terminate` reaches its whole tree.
    pub fn own_process_group(cmd: &mut Command) {
        use std::os::unix::process::CommandExt as _;
        cmd.process_group(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cancelling a pairing must end the whole tree: a grandchild (the onefile launcher's Python) that keeps stdout open
    /// would otherwise leave the reader blocked forever (pairing stuck "in progress").
    #[cfg(unix)]
    #[test]
    fn terminate_ends_the_whole_process_group_and_closes_the_pipes() {
        use std::io::Read;
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 30; :"]).stdout(std::process::Stdio::piped());
        group::prepare(&mut cmd);
        group::own_process_group(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let g = group::Group::adopt(&child);
        let mut out = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.read_to_end(&mut buf);
            let _ = tx.send(());
        });
        std::thread::sleep(std::time::Duration::from_millis(200));
        g.terminate(&mut child);
        assert!(rx.recv_timeout(std::time::Duration::from_secs(5)).is_ok(), "stdout still open: an orphan outlived terminate");
    }

    #[test]
    fn windows_sidecar_is_the_bundled_python_with_module_args() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(sidecar_in(d.path(), true), d.path().join("vixi-node.exe"));
        std::fs::create_dir_all(d.path().join("node")).unwrap();
        std::fs::write(d.path().join("node").join("python.exe"), b"").unwrap();
        let py = sidecar_in(d.path(), true);
        assert_eq!(py, d.path().join("node").join("python.exe"));
        assert_eq!(sidecar_in(d.path(), false), d.path().join("vixi-node"));
        let args = |b: &PathBuf| -> Vec<String> {
            node_command(b, std::path::Path::new("/h")).get_args().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        assert_eq!(args(&py), vec!["-I", "-m", "hermes_node", "--home", "/h"]);
        assert_eq!(args(&d.path().join("vixi-node")), vec!["--home", "/h"]);
    }

    #[test]
    fn the_stop_reason_is_written_for_the_node_to_copy_to_the_agent() {
        let d = tempfile::tempdir().unwrap();
        super::note_stop_reason(d.path(), super::StopReason::SignedOut);
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(d.path().join(super::STOP_REASON_FILE)).unwrap()).unwrap();
        assert_eq!(v["reason"], "signed_out");
        assert!(v["at"].as_f64().unwrap() > 1.0e9);
        super::note_stop_reason(d.path(), super::StopReason::AppRestarted);
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(d.path().join(super::STOP_REASON_FILE)).unwrap()).unwrap();
        assert_eq!(v["reason"], "app_restarted");
        assert_eq!(super::StopReason::AppQuit.code(), "app_quit");
    }

    #[test]
    fn backoff_grows_and_is_capped() {
        let v: Vec<u64> = (0..9).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(v, vec![1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }

    #[test]
    fn unpaired_until_tokens_exist_and_missing_binary_is_reported() {
        let d = tempfile::tempdir().unwrap();
        let states: Arc<Mutex<Vec<SupState>>> = Arc::default();
        let s2 = states.clone();
        let cfg = Config {
            api: NodeApi::new(d.path().into()),
            bin: Some(d.path().join("nope")),
            log_file: d.path().join("node.log"),
            external: None,
            signed_in: true,
        };
        let (sup, h) = Supervisor::spawn(cfg, Arc::new(move |s| s2.lock().unwrap().push(s)));
        let wait = |want: SupState| {
            let t = Instant::now();
            while sup.state() != want && t.elapsed() < Duration::from_secs(10) {
                std::thread::sleep(Duration::from_millis(50));
            }
            assert_eq!(sup.state(), want);
        };
        // the initial state is Unpaired, so only the transition to Missing is observable
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        wait(SupState::Missing);
        sup.stop();
        wait(SupState::Paused);
        sup.quit();
        h.join().unwrap();
        assert_eq!(sup.state(), SupState::Stopped);
    }

    fn wait_for(sup: &Supervisor, want: SupState) {
        let t = Instant::now();
        while sup.state() != want && t.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(sup.state(), want);
    }

    #[test]
    fn revoked_json_holds_the_node_until_a_new_pairing_deletes_it() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        std::fs::write(d.path().join("revoked.json"), "{}").unwrap();
        let cfg = Config { api: NodeApi::new(d.path().into()), bin: Some(d.path().join("nope")), log_file: d.path().join("node.log"), external: None, signed_in: true };
        let (sup, h) = Supervisor::spawn(cfg, Arc::new(|_| {}));
        wait_for(&sup, SupState::Revoked);
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(sup.state(), SupState::Revoked, "never moves on to launching while the file exists");
        std::fs::remove_file(d.path().join("revoked.json")).unwrap();
        sup.restart();
        wait_for(&sup, SupState::Missing);
        sup.quit();
        h.join().unwrap();
    }

    #[test]
    fn the_node_waits_for_a_sign_in_and_stops_at_sign_out() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        let ops: Arc<Mutex<Vec<ExternalOp>>> = Arc::default();
        let o2 = ops.clone();
        let external: External = Arc::new(move |op| {
            o2.lock().unwrap().push(op);
            false // no service runs it here: the supervisor would launch the (missing) binary itself
        });
        let cfg = Config { api: NodeApi::new(d.path().into()), bin: Some(d.path().join("nope")), log_file: d.path().join("node.log"), external: Some(external), signed_in: false };
        let (sup, h) = Supervisor::spawn(cfg, Arc::new(|_| {}));
        wait_for(&sup, SupState::SignedOut);
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(sup.state(), SupState::SignedOut, "paired, but never signed in on this machine: held");
        assert!(ops.lock().unwrap().is_empty(), "nothing asked of the service while held");
        sup.session(true);
        wait_for(&sup, SupState::Missing); // it now tries to start the node
        sup.session(false);
        wait_for(&sup, SupState::SignedOut);
        assert!(ops.lock().unwrap().contains(&ExternalOp::Stop), "a service-run node is stopped at sign-out too");
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(sup.state(), SupState::SignedOut);
        sup.quit();
        h.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_service_run_node_that_comes_up_while_signed_out_is_stopped() {
        use std::io::{BufRead, BufReader, Write};
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        // launchd brought this app's agent up at login; the app launched signed out (the `signed-out` marker), with no window.
        let l = std::os::unix::net::UnixListener::bind(d.path().join("node.sock")).unwrap();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let Ok(mut s) = s else { return };
                let mut line = String::new();
                if BufReader::new(s.try_clone().unwrap()).read_line(&mut line).is_err() {
                    continue;
                }
                let req: serde_json::Value = serde_json::from_str(&line).unwrap_or_default();
                let _ = s.write_all(format!("{}\n", json!({"id": req["id"], "ok": true, "result": {"pong": true}})).as_bytes());
            }
        });
        let ops: Arc<Mutex<Vec<ExternalOp>>> = Arc::default();
        let o2 = ops.clone();
        let external: External = Arc::new(move |op| {
            o2.lock().unwrap().push(op);
            true
        });
        let cfg = Config { api: NodeApi::new(d.path().into()), bin: Some(d.path().join("nope")), log_file: d.path().join("node.log"), external: Some(external), signed_in: false };
        let (sup, h) = Supervisor::spawn(cfg, Arc::new(|_| {}));
        wait_for(&sup, SupState::SignedOut);
        let t = Instant::now();
        while !ops.lock().unwrap().contains(&ExternalOp::Stop) && t.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(*ops.lock().unwrap(), vec![ExternalOp::Stop], "stopped, never ensured or restarted while signed out");
        assert_eq!(sup.state(), SupState::SignedOut);
        sup.quit();
        h.join().unwrap();
    }

    #[test]
    fn a_service_run_node_is_ensured_and_restarted_instead_of_spawned() {
        let d = tempfile::tempdir().unwrap();
        let ops: Arc<Mutex<Vec<ExternalOp>>> = Arc::default();
        let o2 = ops.clone();
        let external: External = Arc::new(move |op| {
            o2.lock().unwrap().push(op);
            true
        });
        let cfg = Config { api: NodeApi::new(d.path().into()), bin: Some(d.path().join("nope")), log_file: d.path().join("node.log"), external: Some(external), signed_in: true };
        let (sup, h) = Supervisor::spawn(cfg, Arc::new(|_| {}));
        std::thread::sleep(Duration::from_millis(700));
        assert!(ops.lock().unwrap().is_empty(), "nothing is asked of the service before this computer is paired");
        std::fs::write(d.path().join("tokens.json"), "{}").unwrap();
        sup.restart(); // what a finished pairing sends
        wait_for(&sup, SupState::Starting);
        let t = Instant::now();
        while !ops.lock().unwrap().contains(&ExternalOp::Restart) && t.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(50));
        }
        let seen = ops.lock().unwrap().clone();
        assert_eq!(seen.first(), Some(&ExternalOp::Ensure), "ownership is decided before anything is restarted");
        assert!(seen.contains(&ExternalOp::Restart));
        sup.quit();
        h.join().unwrap();
    }
}
