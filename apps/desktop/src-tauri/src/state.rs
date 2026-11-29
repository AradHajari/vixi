//! Shared application state and the snapshot the tray and the UI read.

use crate::env::Env;
use crate::nodeapi::NodeApi;
use crate::supervisor::{SupState, Supervisor};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use tauri::AppHandle;

pub struct AppState {
    pub env: Env,
    /// The self-hosted server the person chose; none on Vixi Cloud.
    pub server: Option<crate::server::ServerChoice>,
    pub api: NodeApi,
    pub sup: Supervisor,
    pub log_dir: PathBuf,
    /// False when the desktop has no usable tray (then closing the window minimizes instead of hiding).
    pub tray_ok: AtomicBool,
    /// The running `vixi-node login` and its process group (Job Object on Windows), so cancelling ends its whole tree.
    pub pairing: Mutex<Option<(std::process::Child, crate::supervisor::group::Group)>>,
    pub pairing_cancelled: AtomicBool,
    /// Where the pairing is right now: the UI asks for it (`pair_status`), so a missed `pairing` event cannot leave it stuck.
    pub pairing_status: Mutex<crate::pairing::Status>,
    pub snapshot: Mutex<Snapshot>,
    /// Files the user picked in this run: the only paths `read_picked` will read.
    pub picked: Mutex<HashSet<PathBuf>>,
    pub approval: Mutex<crate::approvals::Current>,
    /// The approval key (Secure Enclave on macOS); None where the OS has none.
    pub signer: Option<Box<dyn crate::approver::Signer>>,
    /// The main window's UI is listening (`window_ready`); until then events for it are queued here.
    pub main_ready: AtomicBool,
    pub pending: Mutex<Vec<(String, Value)>>,
    /// A newer version, already downloaded and verified (cmds::prepare_update): "Restart to update" installs these bytes.
    pub update: Mutex<Option<crate::cmds::PendingUpdate>>,
    /// One check/download at a time (the launch and periodic check, the tray item, Settings).
    pub update_lock: tauri::async_runtime::Mutex<()>,
}

/// What the tray and the Computer page show. `status` is the node's own JSON, passed through.
#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    pub helper: SupState,
    pub paired: bool,
    /// The local API answered on the last poll.
    pub reachable: bool,
    pub status: Option<Value>,
    pub approvals: usize,
    pub tray: Tray,
    /// `revoked.json` is in the node home: the account removed this computer.
    pub revoked: bool,
    /// The node's own connection report (`link` in its status, else `link.json`) while its local API answers.
    pub link: Option<Value>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self { helper: SupState::Unpaired, paired: false, reachable: false, status: None, approvals: 0, tray: Tray::NotConnected, revoked: false, link: None }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tray {
    NotConnected,
    Connected,
    Paused,
    NeedsApproval,
}

impl Snapshot {
    pub fn compute_tray(&self) -> Tray {
        let stopped = self.status.as_ref().and_then(|s| s.get("computer")).and_then(|c| c.get("stopped")).and_then(Value::as_bool).unwrap_or(false);
        if self.approvals > 0 {
            Tray::NeedsApproval
        } else if stopped {
            Tray::Paused
        } else if self.reachable && self.paired {
            Tray::Connected
        } else {
            Tray::NotConnected
        }
    }
}

pub fn state(app: &AppHandle) -> tauri::State<'_, AppState> {
    use tauri::Manager;
    app.state::<AppState>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snap(reachable: bool, stopped: bool, approvals: usize) -> Snapshot {
        Snapshot { reachable, paired: true, status: Some(json!({"computer": {"stopped": stopped}})), approvals, ..Default::default() }
    }

    #[test]
    fn tray_state_priority() {
        assert_eq!(snap(true, false, 0).compute_tray(), Tray::Connected);
        assert_eq!(snap(false, false, 0).compute_tray(), Tray::NotConnected);
        assert_eq!(snap(true, true, 0).compute_tray(), Tray::Paused);
        assert_eq!(snap(true, true, 2).compute_tray(), Tray::NeedsApproval);
    }
}
