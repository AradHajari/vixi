// Browser harness for the desktop shell's own surfaces (no Tauri): rendered by native.mjs through the desktop Vite dev server.
// ?s=<scene>&theme=light|dark. Not shipped: nothing imports this file.
import "../../desktop/src/shell.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { HermesClient } from "@hermes/client";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import en from "../messages/app/en.json";
import { ApprovalSheet, type PendingApproval } from "../../desktop/src/approval";
import { fakeIpc } from "../../desktop/src/fake-ipc";
import type { AppInfo } from "../../desktop/src/ipc";
import { NodeBanner } from "../../desktop/src/node-banner";
import { DismissButton, Notice, NoticeRegion } from "../../desktop/src/notice-region";
import { OfflineGate } from "../../desktop/src/offline";
import { QuickAsk } from "../../desktop/src/quickask";

const q = new URLSearchParams(location.search);
const scene = q.get("s") ?? "offline";
document.documentElement.dataset.theme = q.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.view = scene.startsWith("quickask") ? "quickask" : scene.startsWith("approval") ? "approval" : "main";

const state = { reachable: true, paired: true, nodeId: "n", name: "Computer", accessibility: true, screenRecording: true, installed: true, approval: true, stopped: false, allowed: [], apps: [], folders: [], accessedToday: [], approver: "ready" };

function Backdrop() {
  return (<div style={{ minHeight: "100dvh", background: "var(--bg)" }}>
    <div style={{ height: 56, borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", padding: "0 20px", color: "var(--muted)", fontSize: 14 }}>Title bar (56 px)</div>
    <div style={{ padding: 40, color: "var(--faint-text)", fontSize: 15, lineHeight: "24px", maxWidth: 640, margin: "0 auto" }}>{"The app sits here. ".repeat(40)}</div>
  </div>);
}

function Banner({ kind }: { kind: string }) {
  const [f] = useState(() => fakeIpc({ computer_state: () => (kind === "access" ? { ...state, accessibility: false } : kind === "enroll" ? { ...state, approver: "mismatch" } : { ...state, paired: false }), pair_start: () => undefined, pair_cancel: () => undefined, computer_request_access: () => undefined, approver_enroll: () => undefined, open_external: () => undefined }));
  const [client] = useState(() => ({ signedIn: true, connections: async () => (kind === "access" || kind === "enroll" ? [{ id: "computers", state: "connected" }] : []), approveNode: async () => undefined }));
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const ids = [
      setTimeout(() => {
        if (kind === "connect") f.emit("pairing", { state: "cancelled" });
        if (kind === "connect-err") f.emit("pairing", { state: "failed", message: "Pairing did not finish." });
        if (kind === "code") { window.dispatchEvent(new CustomEvent("vixi:show-pair-code")); setTimeout(() => f.emit("pairing", { state: "code", code: "K7Q2MX" }), 100); }
      }, 400),
    ];
    return () => ids.forEach(clearTimeout);
  }, [f, kind]);
  const info = { nodeBundled: true, os: "macos", webUrl: "https://vixi.example" } as AppInfo;
  return (<>
    <Backdrop />
    <NoticeRegion>
      <Notice open={kind === "update" && !gone}>
        <div className="notice-row" role="status" data-testid="update-banner">
          <p className="notice-text">Vixi AI 0.9.0 is ready.</p>
          <div className="notice-actions">
            <button type="button" className="btn btn-primary btn-sm">Restart to update</button>
            <DismissButton label="Later" onClick={() => setGone(true)} />
          </div>
        </div>
      </Notice>
      {kind !== "update" && <NodeBanner ipc={f.ipc} info={info} getClient={async () => client as unknown as HermesClient} />}
    </NoticeRegion>
  </>);
}

const approvals: Record<string, PendingApproval | null> = {
  approval: { id: 1, summary: "type text=hello there pid=412 element=AXTextArea | app: Notes", kind: "type", ts: 1, timeout_s: 60, app: "Notes", bundle_id: "com.apple.Notes", role: "AXTextArea", label: "Note body", text_length: 11, text_preview: "hello there", grant: "session" },
  "approval-raw": { id: 2, summary: "open -a Safari https://example.com/a/long/path?with=query", kind: "x", ts: 1, timeout_s: 60 },
  "approval-mismatch": { id: 3, summary: "type text=other pid=1 | app: Notes", kind: "type", ts: 1, timeout_s: 60, app: "Notes", text_length: 5, text_preview: "hello" },
  "approval-idle": null,
};

function Scene() {
  if (scene.startsWith("offline")) {
    let n = 0;
    return <OfflineGate probe={async () => { await new Promise((r) => setTimeout(r, 150)); return scene === "offline-back" && n++ > 0; }}><Backdrop /></OfflineGate>;
  }
  if (scene.startsWith("quickask")) return <QuickAsk ipc={fakeIpc({ quickask_submit: () => undefined, quickask_hide: () => undefined }).ipc} />;
  if (scene.startsWith("approval")) return <ApprovalSheet ipc={fakeIpc({ approval_current: () => approvals[scene] ?? null, approval_decide: () => undefined }).ipc} />;
  return <Banner kind={scene.replace(/^banner-/, "")} />;
}

createRoot(document.getElementById("root")!).render(<I18nProvider locale="en" messages={en as unknown as Messages}><Scene /></I18nProvider>);
