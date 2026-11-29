/**
 * The native approval sheet for actions the local node wants to take (every state-changing computer action). It is its own
 * small always-on-top window: the node's request is shown as the node reports it, never as the page or app described it.
 * Allow asks for Touch ID / Windows Hello / polkit in Rust before anything is sent back (approval_decide).
 */
import { useEffect, useState } from "react";
import { VixiMark } from "@vixi/ui/components/brand/logo";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import type { Ipc } from "./ipc";

export interface PendingApproval {
  id: number; summary: string; kind: string; ts: number; request_id?: string; timeout_s: number;
  app?: string; bundle_id?: string; role?: string; label?: string; text_length?: number; text_preview?: string; grant?: string;
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The structured fields must agree with the request text the node will really run; otherwise Allow is disabled (Deny still works). */
export function detailsConsistent(a: PendingApproval): boolean {
  if (a.text_preview) {
    if (!a.summary.includes(a.text_preview)) return false;
    if (typeof a.text_length === "number" && a.text_length < [...a.text_preview].length) return false;
  }
  return true;
}

/** Labelled lines for the sheet; `t` is bound to app.desktop.approval. */
export function detailLines(a: PendingApproval, t: Translator): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const app = a.app ?? a.bundle_id;
  if (app) out.push([t("app"), a.bundle_id && a.app && a.app !== a.bundle_id ? `${app} (${a.bundle_id})` : app]);
  if (a.role) out.push([t("element"), a.label ? `${a.role}: ${clip(a.label, 120)}` : a.role]);
  else if (a.label) out.push([t("element"), clip(a.label, 120)]);
  if (typeof a.text_length === "number") out.push([t("text"), `${t("chars", { count: a.text_length })}${a.text_preview ? `: “${clip(a.text_preview, 200)}”` : ""}`]);
  return out;
}

export function ApprovalSheet({ ipc }: { ipc: Ipc }) {
  const [cur, setCur] = useState<PendingApproval | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = useT("app.desktop.approval");
  useEffect(() => {
    void ipc.invoke<PendingApproval | null>("approval_current").then(setCur);
    const off = ipc.listen<PendingApproval | null>("approval-current", (a) => { setCur(a); setErr(null); setBusy(false); });
    return () => { void off.then((u) => u()); };
  }, [ipc]);
  if (!cur) return <div className="gate"><p className="text-[length:var(--fs-14)] text-muted">{t("idle")}</p></div>;
  const ok = detailsConsistent(cur);
  const lines = detailLines(cur, t);
  const decide = async (allow: boolean, always = false) => {
    setBusy(true); setErr(null);
    try { await ipc.invoke("approval_decide", { id: cur.id, allow, always }); }
    catch (e) { setErr(typeof e === "string" ? e : e instanceof Error ? e.message : t("sendFailed")); setBusy(false); }
  };
  const raw = <div dir="auto" className="ap-raw" data-testid="approval-raw">{clip(cur.summary, 400)}</div>;
  return (
    <div className="ap vx-fade" data-testid="approval-sheet">
      <div className="ap-body">
        <h1 className="ap-head"><VixiMark size={20} />{t("title")}</h1>
        <div className="group" data-testid="approval-summary">
          {lines.map(([k, v]) => <div key={k} className="group-row"><span className="ap-key">{k}</span><bdi className="ap-val">{v}</bdi></div>)}
          {lines.length > 0 ? (
            <details className="ap-details" data-testid="approval-details">
              <summary>{t("details")}<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg></summary>
              {raw}
            </details>
          ) : <div className="group-row">{raw}</div>}
        </div>
        {!ok && <p className="ap-alert" role="alert" data-testid="approval-mismatch">{t("mismatch")}</p>}
        {err && <p className="ap-alert" role="alert">{err}</p>}
      </div>
      <div className="ap-foot">
        <p className="ap-note">{t("verify")}</p>
        <div className="ap-answer">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void decide(false)} data-testid="approval-deny">{t("deny")}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !ok} onClick={() => void decide(true)} data-testid="approval-allow">{t("allow")}</button>
        </div>
        {cur.grant === "session" && <button type="button" className="btn btn-ghost btn-block" disabled={busy || !ok} onClick={() => void decide(true, true)} data-testid="approval-always">{cur.app ? t("always", { app: cur.app }) : t("alwaysThis")}</button>}
      </div>
    </div>
  );
}
