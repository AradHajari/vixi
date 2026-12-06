"use client";
// Report a problem (web, desktop, Mac, Capacitor): a note and an optional screenshot, sent to POST /v1/feedback.
// One instance lives in AppRoot (Settings and the Capacitor shake open it). The report id stays the same for the whole
// draft, so Send twice or Try again after a dropped connection stores it once (the server answers 200 for a repeat).
// Email / Copy details only show after a failed send: the normal path never needs a mail client.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { errorMessage } from "../../lib/hermes";
import {
  NOTE_MAX, buildWebReport, newReportId, toFeedbackPayload, webEnv, webReportMailto, webReportText, type ReportScreenshot,
} from "../../lib/report-problem";
import { toReportImage } from "../../lib/report-screenshot";
import { getHost } from "../../platform/host";
import { usePathname } from "../../platform/router";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner, copyText } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";
import { DrawnCheck } from "./pages-ui";

type Phase = { k: "write" } | { k: "sending" } | { k: "sent" } | { k: "failed"; message: string };
const COUNT_FROM = 1800;
const isOffline = (e: unknown) => (typeof navigator !== "undefined" && navigator.onLine === false) || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message));

export function ReportProblemDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT("app.settings.report");
  const tc = useT("app.common");
  const { client, instance } = useApp();
  const pathname = usePathname();
  const [note, setNote] = useState("");
  const [shot, setShot] = useState<ReportScreenshot | null>(null);
  const [shotError, setShotError] = useState(false);
  const [shotBusy, setShotBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>({ k: "write" });
  const [copied, setCopied] = useState(false);
  const id = useRef(newReportId());
  const fileInput = useRef<HTMLInputElement>(null);
  const host = getHost();

  // A sent report starts a fresh draft next time; a failed or unsent one is kept as it was.
  useEffect(() => {
    if (!open && phase.k === "sent") {
      const r = setTimeout(() => { setNote(""); setShot(null); setShotError(false); setPhase({ k: "write" }); id.current = newReportId(); }, 240);
      return () => clearTimeout(r);
    }
  }, [open, phase.k]);

  const env = () => webEnv(host, {
    version: host.version || process.env.NEXT_PUBLIC_APP_VERSION || "dev",
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    locale: typeof navigator === "undefined" ? null : navigator.language,
    path: pathname || "/",
    instanceStatus: instance.status,
  });
  const report = () => buildWebReport({ id: id.current, note, env: env(), screenshot: shot });

  async function attach(file: Blob | null | undefined) {
    if (!file) return;
    setShotBusy(true); setShotError(false);
    const img = await toReportImage(file).catch(() => null);
    setShotBusy(false);
    if (img) setShot(img); else setShotError(true);
  }
  async function pick() {
    if (host.pickFiles) {
      const files = await host.pickFiles({ accept: ["image/png", "image/jpeg"] }).catch(() => []);
      await attach(files[0]?.blob);
    } else fileInput.current?.click();
  }
  const onPaste = (e: ClipboardEvent) => {
    const item = [...e.clipboardData.items].find((i) => i.kind === "file" && i.type.startsWith("image/"));
    if (item) { e.preventDefault(); void attach(item.getAsFile()); }
  };
  const onDrop = (e: DragEvent) => {
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("image/"));
    if (f) { e.preventDefault(); void attach(f); }
  };

  async function send() {
    if (!note.trim() || phase.k === "sending") return;
    setPhase({ k: "sending" });
    const r = report();
    try {
      await client.sendFeedback(r.id, toFeedbackPayload(r));
      setPhase({ k: "sent" });
    } catch (e) {
      setPhase({ k: "failed", message: isOffline(e) ? t("offline") : errorMessage(e) });
    }
  }
  async function copy() {
    if (await copyText(webReportText(report()))) { setCopied(true); setTimeout(() => setCopied(false), 1800); }
  }
  const email = () => {
    const url = webReportMailto(report());
    if (host.kind === "web") window.location.href = url;
    else void host.openExternal(url).catch(() => { window.location.href = url; });
  };

  const e = env();
  const sending = phase.k === "sending";

  if (phase.k === "sent") {
    return (
      <Modal open={open} onClose={onClose} size="sm" title={t("title")} footer={<button type="button" className="btn btn-primary" onClick={onClose} autoFocus data-autofocus>{t("done")}</button>}>
        <div className="flex flex-col items-center gap-3 py-4 text-center" role="status" data-testid="report-sent">
          <DrawnCheck />
          <p className="text-fs-15 font-medium">{t("sent")}</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open={open} onClose={onClose} title={t("title")} description={t("lead")}
      footer={phase.k === "failed" ? <>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy()}>{copied ? t("copied") : t("copy")}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={email}>{t("emailInstead")}</button>
        <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={!note.trim()}>{t("retry")}</button>
      </> : <>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={sending}>{tc("cancel")}</button>
        <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={!note.trim() || sending} data-testid="report-send">
          {sending && <Spinner />}{sending ? t("sending") : t("send")}
        </button>
      </>}
    >
      <div className="space-y-4" onPaste={onPaste} onDrop={onDrop} onDragOver={(ev) => ev.preventDefault()} data-testid="report-dialog">
        <div>
          <label htmlFor="report-note" className="sr-only">{t("placeholder")}</label>
          <textarea
            id="report-note" className="textarea st-note" autoFocus data-autofocus maxLength={NOTE_MAX}
            placeholder={t("placeholder")} value={note} onChange={(ev) => setNote(ev.target.value)} disabled={sending}
            onKeyDown={(ev) => { if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); void send(); } }}
          />
          {note.length > COUNT_FROM && <p className="field-help text-end text-fs-12 tabular-nums">{t("count", { n: note.length, max: NOTE_MAX })}</p>}
        </div>

        {shot ? (
          <div className="card flex items-start gap-3 p-3 vx-pop">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`data:${shot.mime};base64,${shot.base64}`} alt="" className="st-shot" />
            <div className="min-w-0 flex-1">
              <p className="group-detail">{t("screenshotHint")}</p>
              <button type="button" className="btn btn-ghost btn-sm -ms-2.5 mt-1" onClick={() => setShot(null)} disabled={sending}>{t("removeScreenshot")}</button>
            </div>
          </div>
        ) : (
          <div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void pick()} disabled={shotBusy || sending}>
              {shotBusy ? <Spinner /> : <Icon name="image" className="size-4" />}{t("addScreenshot")}
            </button>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg" className="hidden" tabIndex={-1}
              onChange={(ev) => { void attach(ev.target.files?.[0]); ev.target.value = ""; }} />
            {shotError && <p className="field-error" role="alert">{t("screenshotTooBig")}</p>}
          </div>
        )}

        <details className="st-details">
          <summary>{t("whatsSent")}<Icon name="chevron-down" className="st-caret" /></summary>
          <p className="group-detail">{t("sentWith", { version: e.appVersion, browser: e.device, os: e.osVersion, page: e.screen })}</p>
        </details>

        {phase.k === "failed" && <div data-testid="report-error"><ErrorBox>{phase.message}</ErrorBox></div>}
      </div>
    </Modal>
  );
}
