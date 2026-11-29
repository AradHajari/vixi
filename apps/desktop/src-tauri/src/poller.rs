//! Watches the node: every 700 ms asks it for waiting approvals, every few seconds for its status (every ~14 s while the app
//! window is hidden). Keeps the tray, the snapshot and the approval window in step, and tells the UI when something changed.
//! Its status asks never want a fresh permission (TCC) probe (`fresh: false`, items 21/69): only the UI, while it shows the
//! permission prompt, asks for one (computer.rs `computer_state`).

use crate::nodeapi::ApiError;
use crate::state::{state, Snapshot};
use crate::supervisor::SupState;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("node-poller".into())
        .spawn(move || {
            let mut n = 0u32;
            loop {
                std::thread::sleep(Duration::from_millis(700));
                if state(&app).sup.state() == SupState::Stopped {
                    return;
                }
                tick(&app, n.is_multiple_of(status_every(main_visible(&app))));
                n = n.wrapping_add(1);
            }
        })
        .expect("spawn poller");
}

/// Every how many 700 ms ticks the node's status is asked: ~2.8 s while the app window shows, ~14 s while it is hidden (the tray
/// and the next `node-status` event can wait; approvals are still asked every tick).
pub fn status_every(main_visible: bool) -> u32 {
    if main_visible { 4 } else { 20 }
}

fn main_visible(app: &AppHandle) -> bool {
    app.get_webview_window(crate::windows::MAIN)
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

/// The background status ask: the node's cached permissions are enough here.
pub fn status_params() -> Value {
    json!({"fresh": false})
}

fn tick(app: &AppHandle, with_status: bool) {
    let st = state(app);
    let t = Duration::from_secs(3);
    let (reachable, list) = match st.api.request("approvals.list", json!({}), t) {
        Ok(Value::Array(a)) => (true, a),
        Ok(_) => (true, vec![]),
        Err(ApiError::NotRunning) => (false, vec![]),
        Err(_) => (true, vec![]),
    };
    let mut snap: Snapshot = st.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let link_state = |s: &Snapshot| s.link.as_ref().and_then(|l| l.get("state")).and_then(Value::as_str).map(str::to_owned);
    let before = (snap.helper, snap.paired, snap.reachable, snap.tray, snap.approvals, snap.revoked, link_state(&snap));
    snap.helper = st.sup.state();
    snap.paired = st.api.paired();
    snap.reachable = reachable;
    snap.approvals = list.len();
    if reachable && with_status {
        snap.status = st.api.request("status", status_params(), t).ok();
        snap.link = crate::computer::link_of(snap.status.as_ref(), &st.api);
    } else if !reachable {
        snap.status = None;
        snap.link = None; // link.json is only as fresh as the node that wrote it
    }
    if with_status {
        snap.revoked = st.api.revoked();
    }
    snap.tray = snap.compute_tray();
    let after = (snap.helper, snap.paired, snap.reachable, snap.tray, snap.approvals, snap.revoked, link_state(&snap));
    *st.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = snap.clone();
    if before != after {
        crate::tray::refresh(app, &snap);
        crate::windows::emit_chat_windows(app, "node-status", snap.clone());
    }
    crate::approvals::on_list(app, list);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_status_is_cached_and_slower_while_hidden() {
        assert_eq!(status_params(), json!({"fresh": false}));
        assert_eq!(status_every(true), 4);
        assert!(status_every(false) * 700 >= 10_000, "a hidden window asks at most every 10 s");
    }
}
