//! Actions the local node wants to take wait for the person (`approvals.list`). The poller notices a new one, raises the
//! approval window (always on top) and a notification; Allow asks for Touch ID / Hello / polkit (or, with an enrolled
//! approval key, is itself a Secure-Enclave signature that the node verifies) before `approvals.resolve` goes out.
//! The node's per-request nonce never reaches the web view: the window only sees what it must show.

use crate::approver::{approval_message, b64u, SignError};
use crate::presence::{self, Presence};
use crate::state::state;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct Current {
    /// The raw row from the node, including `nonce`.
    pub entry: Option<Value>,
    /// id + timestamp: the node's ids restart at 1 when it restarts.
    pub seen: HashSet<String>,
}

pub fn key_of(row: &Value) -> String {
    format!("{}-{}", row.get("id").and_then(Value::as_i64).unwrap_or(-1), row.get("ts").map(|t| t.to_string()).unwrap_or_default())
}

/// What the window may see: everything except the nonce.
pub fn public_view(row: &Value) -> Value {
    let mut v = row.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("nonce");
    }
    v
}

/// The current row after a new `approvals.list`: keep it while it is still listed, else the first one not yet answered.
pub fn next_current(cur: &Current, list: &[Value]) -> Option<Value> {
    if let Some(c) = cur.entry.as_ref() {
        let k = key_of(c);
        if let Some(same) = list.iter().find(|r| key_of(r) == k) {
            return Some(same.clone());
        }
    }
    list.iter().find(|r| !cur.seen.contains(&key_of(r))).cloned()
}

fn sync(app: &AppHandle, list: &[Value]) {
    let st = state(app);
    let (before, after) = {
        let mut g = st.approval.lock().unwrap_or_else(|e| e.into_inner());
        let before = g.entry.as_ref().map(key_of);
        let next = next_current(&g, list);
        let after = next.as_ref().map(key_of);
        g.entry = next;
        (before, after)
    };
    if before != after {
        let view = st.approval.lock().unwrap_or_else(|e| e.into_inner()).entry.as_ref().map(public_view);
        match view {
            Some(v) => {
                crate::windows::show_approval(app);
                use tauri_plugin_notification::NotificationExt;
                let body = v.get("summary").and_then(Value::as_str).unwrap_or("").chars().take(140).collect::<String>();
                let _ = app.notification().builder().title("Vixi wants to use this computer").body(body).show();
                let _ = app.emit_to(crate::windows::APPROVAL, "approval-current", v);
            }
            None => {
                crate::windows::hide_approval(app);
                let _ = app.emit_to(crate::windows::APPROVAL, "approval-current", Value::Null);
            }
        }
    }
}

/// Called by the poller with the node's list (or an empty one when the node is gone).
pub fn on_list(app: &AppHandle, list: Vec<Value>) {
    sync(app, &list);
}

#[tauri::command]
pub fn approval_current(state: State<'_, crate::state::AppState>) -> Option<Value> {
    state.approval.lock().unwrap_or_else(|e| e.into_inner()).entry.as_ref().map(public_view)
}

fn reason_for(summary: &str) -> String {
    format!("Allow Vixi AI to: {}", summary.chars().take(200).collect::<String>())
}

#[tauri::command]
pub async fn approval_decide(app: AppHandle, id: i64, allow: bool, always: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || decide(&app, id, allow, always)).await.map_err(|e| e.to_string())?
}

pub fn decide(app: &AppHandle, id: i64, allow: bool, always: bool) -> Result<(), String> {
    let st = state(app);
    let row = st.approval.lock().unwrap_or_else(|e| e.into_inner()).entry.clone().ok_or("That request is gone.")?;
    if row.get("id").and_then(Value::as_i64) != Some(id) {
        return Err("That request is gone.".into());
    }
    let summary = row.get("summary").and_then(Value::as_str).unwrap_or("").to_owned();
    let nonce = row.get("nonce").and_then(Value::as_str).map(str::to_owned);
    let mut f = json!({"approval_id": id, "allow": allow});
    if let Some(n) = &nonce {
        f["nonce"] = json!(n);
    }
    let mut allow_ok = allow;
    if allow {
        if always {
            f["always"] = json!(true); // honoured by the node only where the sheet offered it, and only with a signed Allow
        }
        let enrolled = node_approver_enrolled(app);
        match (&st.signer, enrolled, nonce.as_deref(), row.get("request_id").and_then(Value::as_str)) {
            (Some(signer), true, Some(n), Some(rid)) => {
                let ts = now_s();
                let msg = approval_message(id, rid, n, true, &summary, ts);
                match signer.sign(&msg, &reason_for(&summary)) {
                    Ok(sig) => {
                        f["sig"] = json!(b64u(&sig));
                        f["ts"] = json!(ts);
                    }
                    Err(SignError::Cancelled) => return Err("cancelled".into()), // the request stays open: retry or Deny
                    Err(e) => allow_ok = false_after(app, id, &nonce, e)?,
                }
            }
            _ => match presence::confirm(&reason_for(&summary)) {
                Presence::Confirmed | Presence::Unavailable => {}
                Presence::Cancelled => return Err("cancelled".into()),
            },
        }
    }
    f["allow"] = json!(allow_ok);
    let r = st.api.request("approvals.resolve", f, Duration::from_secs(10));
    if let Err(e) = r {
        if allow_ok {
            // never leave it hanging as an implicit yes
            let mut d = json!({"approval_id": id, "allow": false});
            if let Some(n) = &nonce {
                d["nonce"] = json!(n);
            }
            let _ = st.api.request("approvals.resolve", d, Duration::from_secs(10));
        }
        mark_answered(app, &row);
        return Err(e.to_string());
    }
    mark_answered(app, &row);
    Ok(())
}

/// The key could not sign: deny so the request does not hang, and tell the person why.
fn false_after(app: &AppHandle, id: i64, nonce: &Option<String>, e: SignError) -> Result<bool, String> {
    let mut d = json!({"approval_id": id, "allow": false});
    if let Some(n) = nonce {
        d["nonce"] = json!(n);
    }
    let _ = state(app).api.request("approvals.resolve", d, Duration::from_secs(10));
    Err(e.to_string())
}

fn mark_answered(app: &AppHandle, row: &Value) {
    let st = state(app);
    {
        let mut g = st.approval.lock().unwrap_or_else(|e| e.into_inner());
        g.seen.insert(key_of(row));
        g.entry = None;
    }
    crate::windows::hide_approval(app);
    let _ = app.emit_to(crate::windows::APPROVAL, "approval-current", Value::Null);
}

fn node_approver_enrolled(app: &AppHandle) -> bool {
    state(app)
        .snapshot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .status
        .as_ref()
        .and_then(|s| s.pointer("/approver/enrolled"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The Host's native approval for an in-chat card: presence only, nothing is signed (the cloud checks the signed-in session).
/// `Some("once")` = the person confirmed, `None` = they cancelled, `Some("unavailable")` = this computer cannot check presence.
#[tauri::command]
pub async fn native_approve(title: String, body: Option<String>, rows: Vec<Value>) -> Result<Option<&'static str>, String> {
    let reason = format!("Allow Vixi AI: {}", body.filter(|b| !b.is_empty()).unwrap_or(title).chars().take(160).collect::<String>());
    let _ = rows;
    let r = tauri::async_runtime::spawn_blocking(move || presence::confirm(&reason)).await.map_err(|e| e.to_string())?;
    Ok(match r {
        Presence::Confirmed => Some("once"),
        Presence::Cancelled => None,
        // No Touch ID / Hello / polkit here: say so. This is NOT a confirmation; the caller decides (host-tauri.ts keeps the
        // in-app approval card as the only approval and never reports a device check that did not happen).
        Presence::Unavailable => Some("unavailable"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: i64, ts: f64) -> Value {
        json!({"id": id, "ts": ts, "summary": "type hi", "nonce": "secret-nonce", "request_id": "r"})
    }

    #[test]
    fn the_nonce_never_leaves_rust() {
        let v = public_view(&row(1, 1.0));
        assert!(v.get("nonce").is_none());
        assert_eq!(v["summary"], "type hi");
    }

    #[test]
    fn next_current_keeps_the_open_one_then_takes_the_first_unanswered() {
        let mut cur = Current::default();
        let list = vec![row(1, 1.0), row(2, 2.0)];
        assert_eq!(key_of(&next_current(&cur, &list).unwrap()), "1-1.0");
        cur.entry = Some(list[0].clone());
        assert_eq!(key_of(&next_current(&cur, &[row(2, 2.0), row(1, 1.0)]).unwrap()), "1-1.0", "stays on the one being shown");
        cur.seen.insert("1-1.0".into());
        cur.entry = None;
        assert_eq!(key_of(&next_current(&cur, &list).unwrap()), "2-2.0", "answered ones are skipped");
        cur.seen.insert("2-2.0".into());
        assert!(next_current(&cur, &list).is_none());
    }

    #[test]
    fn ids_that_restart_after_a_node_restart_are_new_requests() {
        let mut cur = Current::default();
        cur.seen.insert("1-1.0".into());
        assert!(next_current(&cur, &[row(1, 99.0)]).is_some());
    }

    #[test]
    fn the_shown_one_disappearing_clears_it() {
        let cur = Current { entry: Some(row(1, 1.0)), ..Default::default() };
        assert!(next_current(&cur, &[]).is_none());
    }
}
