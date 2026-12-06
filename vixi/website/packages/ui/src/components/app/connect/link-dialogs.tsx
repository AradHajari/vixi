"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isUpgradeRequired, type Connection, type TelegramLink, type WhatsAppLink } from "@hermes/client";
import { brandCopy, relativeTime } from "../../../lib/format";
import { errorMessage } from "../../../lib/hermes";
import { scrollBehavior } from "../../../lib/motion";
import { confirmPairing, pairErrorMessage } from "../../../lib/pair-confirm";
import { openSafe } from "../../../lib/safe-open";
import { getHost } from "../../../platform/host";
import { ChromeSetupSteps, SafariSetupSteps } from "../../browser-setup";
import { useT } from "../../i18n/provider";
import { lazyPart } from "../../lazy-part";
import { ErrorBox, Modal, SecretInput, Spinner, cx } from "../../ui";
import { useApp } from "../app-root";
import { useBrowserPresence } from "../browser-presence";
import { ConnectThisComputer } from "../connect-computer";
import { Icon } from "../icons";
import { DrawnCheck } from "../pages-ui";
import { Done, VaultNote, Waiting, type Flow } from "../connect-flow";

const UpgradePrompt = lazyPart(async () => (await import("../billing")).UpgradePrompt);
const QrSvg = lazyPart(async () => {
  const QR = (await import("qrcode")).default;
  function QrCodeInner({ value, label, testid }: { value: string; label: string; testid: string }) {
    const [svg, setSvg] = useState("");
    useEffect(() => {
      let live = true;
      void QR.toString(value, { type: "svg", margin: 2, color: { dark: "#0b0b0e", light: "#ffffff" } }).then((s) => { if (live) setSvg(s); });
      return () => { live = false; };
    }, [value]);
    return <div className="cn-qr-plate" role="img" aria-label={label} data-testid={testid} data-qr={value} dangerouslySetInnerHTML={{ __html: svg }} />;
  }
  return QrCodeInner;
});

const onPhoneNow = () => getHost().kind === "mobile" || (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);
const B = (c: ReactNode) => <b className="text-text">{c}</b>;

/** The QR string as an SVG on a white plate (always dark on white: phone cameras need the contrast, whatever the theme). */
export function QrCode({ value, label, testid = "whatsapp-qr" }: { value: string; label: string; testid?: string }) {
  return <QrSvg value={value} label={label} testid={testid} />;
}

type InstanceLink = WhatsAppLink | TelegramLink;
type LinkView = InstanceLink | { status: "waking" };

/** Per-provider wiring and copy for links that live on the user's own instance (QR through the edge). */
function linkProvider(client: ReturnType<typeof useApp>["client"], id: string, q: ReturnType<typeof useT>) {
  if (id === "telegram_account") {
    return {
      name: "Telegram", testid: "telegram",
      start: () => client.telegramLinkStart(), status: () => client.telegramLinkStatus(), cancel: () => client.telegramUnlink(),
      description: q("telegram.description"),
      steps: [q.rich("telegram.step1", { b: B }), q.rich("telegram.step2", { b: B }), q.rich("telegram.step3", { b: B })],
      refresh: q("telegram.refresh"),
      connected: <>
        <p>{q("telegram.connectedBody")}</p>
        <p className="field-help">{q("telegram.connectedNote")}</p>
      </>,
    };
  }
  return {
    name: "WhatsApp", testid: "whatsapp",
    start: () => client.whatsappLinkStart(), status: () => client.whatsappLinkStatus(), cancel: () => client.whatsappUnlink(),
    description: q("whatsapp.description"),
    steps: [q.rich("whatsapp.step1", { b: B }), q.rich("whatsapp.step2", { b: B }), q.rich("whatsapp.step3", { b: B })],
    refresh: q("whatsapp.refresh"),
    connected: <>
      <p>{q.rich("whatsapp.connectedBody", { b: B })}</p>
      <p className="field-help">{q("whatsapp.connectedNote")}</p>
    </>,
  };
}

/** QR link on the user's own Hermes (WhatsApp linked device, Telegram account): QR → scan → (Telegram 2FA password) → connected. */
export function QrLinkDialog({ flow, onClose, onConnected }: { flow: Extract<Flow, { k: "qr_link" }>; onClose: () => void; onConnected: (account?: string) => void }) {
  const { client } = useApp();
  const t = useT("app.connections.qr");
  const common = useT("app.common");
  const p = linkProvider(client, flow.c.id, t);
  const [view, setView] = useState<LinkView>({ status: "waking" });
  const [attempt, setAttempt] = useState(0);
  const [hiccup, setHiccup] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [sending, setSending] = useState(false);
  const cb = useRef({ onConnected, p });
  cb.current = { onConnected, p };
  const live = useRef<LinkView["status"]>("waking");
  live.current = view.status;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (v: InstanceLink) => {
      if (stopped) return;
      setView(v); setHiccup(null);
      if (v.status === "connected") { cb.current.onConnected(v.account); return; }
      if (v.status === "error") return;
      timer = setTimeout(tick, 2000);
    };
    const tick = async () => {
      try { apply(await cb.current.p.status()); }
      catch (e) { if (!stopped) { setHiccup(errorMessage(e)); timer = setTimeout(tick, 3000); } }
    };
    setView({ status: "waking" });
    // The first call wakes a sleeping instance (the edge holds it up to 45 s).
    cb.current.p.start().then(apply, (e) => { if (!stopped) setView({ status: "error", error: errorMessage(e) }); });
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [client, attempt]);

  async function sendPassword(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    setSending(true);
    // Straight to the user's own Hermes over the edge; used once for Telegram's check, never stored.
    try { setView(await client.telegramLinkPassword(password)); setPassword(""); }
    catch (e2) { setHiccup(errorMessage(e2)); } finally { setSending(false); }
  }

  const close = () => {
    // Closing before the phone scanned cancels the link on the instance.
    if (["waking", "starting", "qr", "password"].includes(live.current)) void p.cancel().catch(() => {});
    onClose();
  };

  const s = view.status;
  const v = view as InstanceLink & { hint?: string };
  return (
    <Modal open onClose={close} size="sm" title={s === "connected" ? t("connectedTitle", { name: p.name }) : t("linkTitle", { name: p.name })}
      description={s === "connected" ? undefined : p.description}
      footer={s === "connected" ? <button type="button" className="btn btn-primary" onClick={onClose}>{common("done")}</button>
        : s === "password" ? <>
          <button type="button" className="btn btn-ghost" onClick={close}>{common("cancel")}</button>
          <button type="submit" form="qr-password" className="btn btn-primary" disabled={!password || sending}>{sending && <Spinner />}{common("continue")}</button>
        </>
        : <button type="button" className="btn btn-ghost" onClick={close}>{common("cancel")}</button>}
    >
      <div className="cn-flow" data-testid={`${p.testid}-link`} data-status={s}>
        {s === "qr" && v.qr ? (
          <div className="cn-flow vx-fade">
            <QrCode value={v.qr} label={t("qrLabel", { name: p.name })} testid={`${p.testid}-qr`} />
            <ol className="cn-steps">{p.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
            <p className="field-help !mt-0">{p.refresh}</p>
          </div>
        ) : s === "password" ? (
          <form id="qr-password" onSubmit={sendPassword} className="cn-flow vx-fade" data-testid={`${p.testid}-password`}>
            <p className="text-fs-14 leading-5 text-muted">{t("passwordIntro")}</p>
            <div>
              <label htmlFor="tg-password" className="label">{v.hint ? t("passwordLabelHint", { hint: v.hint }) : t("passwordLabel")}</label>
              <SecretInput id="tg-password" value={password} onChange={setPassword} autoFocus autoComplete="current-password" />
              {v.error && <p className="field-error" role="alert">{v.error}</p>}
            </div>
          </form>
        ) : s === "connected" ? (
          <Done testid={`${p.testid}-connected`} title={v.account ? t("connectedAs", { account: v.account }) : t("connected")}>{p.connected}</Done>
        ) : s === "error" ? (
          <ErrorBox onRetry={() => setAttempt((n) => n + 1)}>{v.error ?? t("failed", { name: p.name })}</ErrorBox>
        ) : (
          <div className="grid min-h-[232px] place-items-center">
            <Waiting>{s === "waking" ? t("waking") : s === "linking" ? t("linking", { name: p.name }) : t("preparing")}</Waiting>
          </div>
        )}
        {hiccup && s !== "error" && <p className="field-help !mt-0 text-center">{t("hiccup", { detail: hiccup })}</p>}
      </div>
    </Modal>
  );
}

export function InfoDialog({ flow, onClose }: { flow: Extract<Flow, { k: "info" | "node_pair" }>; onClose: () => void }) {
  const { client, toast, bumpConnections } = useApp();
  const t = useT("app.connections.info");
  const tc = useT("app.connections.computer");
  const onPhone = getHost().kind === "mobile"; // a phone cannot pair a computer itself: it only approves a code the computer shows
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState<string | null>(null);
  async function approve(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null); setUpgrade(null);
    try { if (!(await confirmPairing(client, code.trim()))) return; const r = await client.approveNode(code.trim()); toast(t("added", { name: r.name }), "success"); bumpConnections(); onClose(); }
    catch (e2) { if (isUpgradeRequired(e2)) setUpgrade(e2 instanceof Error ? e2.message : ""); else setErr(pairErrorMessage(e2)); } finally { setBusy(false); }
  }
  if (flow.k !== "node_pair") {
    return (
      <Modal open onClose={onClose} size="sm" title={t("title", { name: flow.c.name })} description={brandCopy(flow.message)}
        footer={<button type="button" className="btn btn-primary" onClick={onClose}>{t("gotIt")}</button>} />
    );
  }
  return (
    <Modal open onClose={onClose} size="sm" title={t("title", { name: flow.c.name })} description={tc("description")}>
      <div className="cn-flow" data-testid="node-pair">
        {!onPhone && <ConnectThisComputer isConnected={async () => (await client.connections()).find((x) => x.id === flow.c.id)?.state === "connected"} onConnected={() => { toast(t("added", { name: flow.c.name }), "success"); bumpConnections(); onClose(); }} />}
        <details className="cn-more" open={onPhone}>
          <summary><Icon name="chevron-right" className="" />{tc("orCode")}</summary>
          <form onSubmit={approve} className="mt-2">
            <label htmlFor="pair-code" className="label">{t("codeLabel")}</label>
            <div className="cn-inline-form">
              <input id="pair-code" className="input cn-code-input" placeholder="ABCD-2345" value={code} onChange={(e) => { setCode(e.target.value); setErr(null); }} autoComplete="off" aria-invalid={!!err || undefined} />
              <button type="submit" className="btn btn-secondary btn-lg" disabled={!code.trim() || busy}>{busy && <Spinner />}{t("approve")}</button>
            </div>
            {err && <p className="field-error" role="alert">{err}</p>}
            {upgrade !== null && <div className="mt-3"><UpgradePrompt feature="multipleComputers" message={upgrade} /></div>}
          </form>
        </details>
      </div>
    </Modal>
  );
}

/**
 * Your own browser (docs/BROWSER.md). Chrome: install Vixi AI for Chrome, which pairs itself (Connect → Allow);
 * Safari: the Vixi AI app for Mac with Safari turned on. Either way a pairing code can also be approved here.
 * `live` is the card from the list, so the dialog turns "connected" as soon as the WS event lands.
 */
export function BrowserDialog({ flow, live, onClose, onDisconnect }: {
  flow: Extract<Flow, { k: "extension" }>; live: Connection; onClose: () => void; onDisconnect: (c: Connection) => void;
}) {
  const { client, toast, bumpConnections, devices } = useApp();
  const t = useT("app.connections.browser");
  const common = useT("app.common");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const chrome = flow.browser === "chrome";
  // S9: a pairing whose browser has not linked lately is not "connected ✓": say so, name when it was last seen, and offer
  // the way back (open the extension, or set it up again below). It flips to Connected live, from device presence.
  const presence = useBrowserPresence(live);
  const stale = presence.stale;
  const connected = live.state === "connected" && !stale;
  const codeRef = useRef<HTMLInputElement>(null);
  async function checkAgain() {
    setChecking(true);
    bumpConnections();
    await Promise.all([devices.refresh().catch(() => undefined), new Promise((r) => setTimeout(r, 600))]);
    setChecking(false);
  }
  async function approve(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { if (!(await confirmPairing(client, code.trim()))) return; const r = await client.approveNode(code.trim()); setCode(""); toast(t("connectedToast", { name: r.name }), "success"); bumpConnections(); }
    catch (e2) { setErr(pairErrorMessage(e2)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} size="lg" title={connected ? t("connectedTitle", { name: flow.c.name }) : stale ? t("reconnectTitle", { name: flow.c.name }) : t("title", { name: flow.c.name })}
      description={chrome
        ? t("descriptionChrome")
        : t("descriptionSafari")}
      footer={connected || stale
        ? <>
          {chrome && <button type="button" className="btn btn-danger-outline me-auto" onClick={() => onDisconnect(live)}>{t("disconnect")}</button>}
          <button type="button" className={stale ? "btn btn-ghost" : "btn btn-primary"} onClick={onClose}>{stale ? t("notNow") : common("done")}</button>
        </>
        : <button type="button" className="btn btn-ghost" onClick={onClose}>{t("notNow")}</button>}
    >
      <div className="cn-flow" data-testid={`browser-dialog-${flow.browser}`} data-state={stale ? "offline" : live.state}>
        {connected && (
          <div className="group vx-rise" data-testid="browser-connected" role="status">
            <div className="group-row"><DrawnCheck small /><span className="group-title">{presence.browsers.length
              ? t("connectedAccount", { account: presence.browsers.filter((b) => b.online).map((b) => b.name).join(", ") })
              : live.account ? t("connectedAccount", { account: live.account }) : t("connected")}</span></div>
          </div>
        )}
        {stale && (
          <div className="group vx-rise" data-testid="browser-offline" role="status">
            <div className="group-row cn-browser-offline">
              <span aria-hidden className="cn-offline-mark"><span className="dot" /></span>
              <div className="pg-row-text min-w-0">
                <span className="group-title">{t("offline")}</span>
                {presence.latest && (
                  <span className="group-detail truncate" data-testid="browser-last-seen">{presence.latest.lastSeenAt
                    ? t("lastSeen", { name: presence.latest.name, when: relativeTime(presence.latest.lastSeenAt) })
                    : t("neverSeen", { name: presence.latest.name })}</span>
                )}
              </div>
            </div>
            <p className="group-detail cn-browser-offline-help">{chrome ? t("offlineHelpChrome") : t("offlineHelpSafari")}</p>
            <div className="cn-browser-offline-actions">
              <button type="button" className="btn btn-primary btn-sm" data-testid="browser-check-again" disabled={checking} onClick={() => void checkAgain()}>
                {checking && <Spinner className="size-3" />}{t("checkAgain")}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" data-testid="browser-set-up-again"
                onClick={() => { codeRef.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() }); codeRef.current?.focus({ preventScroll: true }); }}>
                {t("setUpAgain")}
              </button>
            </div>
          </div>
        )}
        {chrome ? <ChromeSetupSteps /> : <SafariSetupSteps />}
        <hr className="divider" />
        <form onSubmit={approve}>
          <label htmlFor="browser-code" className="label">{t("haveCode")}</label>
          <div className="cn-inline-form">
            <input ref={codeRef} id="browser-code" className="input cn-code-input sm:max-w-[240px]" placeholder="ABCD-2345" value={code}
              onChange={(e) => { setCode(e.target.value); setErr(null); }} autoComplete="off" aria-invalid={!!err || undefined} />
            <button type="submit" className="btn btn-secondary btn-lg" disabled={!code.trim() || busy}>{busy && <Spinner />}{t("approve")}</button>
          </div>
          {err ? <p className="field-error" role="alert">{err}</p> : <p className="field-help">{chrome ? t("codeHintChrome") : t("codeHintSafari")}</p>}
        </form>
      </div>
    </Modal>
  );
}

/**
 * Telegram (UX-CONN-7): no token, no pairing code. managed: Telegram's own "Create bot" window opens with the name
 * filled in; one tap and the bot is Vixi's, already paired to the person who made it. own (no manager bot on this
 * server): a guided @BotFather path, then one Start tap pairs it.
 */
export function TelegramBotDialog({ flow, onClose, onCancel, onRetry, onConnected }: {
  flow: Extract<Flow, { k: "telegram_bot" }>; onClose: () => void; onCancel: () => void; onRetry: () => void; onConnected: (account?: string) => void;
}) {
  const { client } = useApp();
  const t = useT("app.connections.telegram");
  const common = useT("app.common");
  const s = flow.start;
  const phone = useMemo(onPhoneNow, []);
  const [phase, setPhase] = useState<"wait" | "done" | "expired">("wait");
  const [account, setAccount] = useState<string | undefined>();
  const [startLink, setStartLink] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cb = useRef(onConnected);
  cb.current = onConnected;
  const polling = s.mode === "managed" || !!startLink;

  useEffect(() => {
    if (!polling || phase !== "wait") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slowT = setTimeout(() => { if (!stop) setSlow(true); }, 20_000);
    const schedule = () => { if (!stop) timer = setTimeout(tick, 2000); };
    const tick = async () => {
      try {
        const r = await client.pollConnection(flow.c.id, s.flowId);
        if (stop) return;
        if (r.state === "connected") { stop = true; setAccount(r.account); setPhase("done"); cb.current(r.account); return; }
        if (r.state === "not_connected") { stop = true; setPhase("expired"); return; }
      } catch { /* transient: keep polling */ }
      finally { schedule(); }
    };
    schedule();
    return () => { stop = true; if (timer) clearTimeout(timer); clearTimeout(slowT); };
  }, [client, flow.c.id, s.flowId, polling, phase]);

  async function submitToken(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { const r = await client.telegramOwnToken(s.flowId, token.trim()); setToken(""); setStartLink(r.startLink); }
    catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  }

  const bot = account?.replace(/^@/, "");
  if (phase === "done") {
    return (
      <Modal open onClose={onClose} size="sm" title={t("connectedTitle")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={onClose}>{common("done")}</button>
          {bot && <button type="button" className="btn btn-primary" data-testid="telegram-open-chat" onClick={() => { openSafe(`https://t.me/${bot}`); onClose(); }}>{t("openChat")}</button>}
        </>}>
        <Done testid="telegram-connected" title={t("connectedBody", { bot: account ?? "" })}>{t("connectedNote")}</Done>
      </Modal>
    );
  }
  if (phase === "expired") {
    return (
      <Modal open onClose={onCancel} size="sm" title={t("expiredTitle")} description={t("expiredBody")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>{common("cancel")}</button>
          <button type="button" className="btn btn-primary" data-testid="telegram-retry" onClick={onRetry}>{t("retry")}</button>
        </>} />
    );
  }

  // One link to open in Telegram: on a phone a button, on a computer a QR for the phone (plus the button for Telegram Desktop).
  const openLink = (href: string, label: string) => (
    <>
      {!phone && <QrCode value={href} label={t("qrLabel")} testid="telegram-qr" />}
      <button type="button" className={cx("btn btn-block", phone ? "btn-primary btn-lg" : "btn-secondary")} data-testid="telegram-open" onClick={() => openSafe(href)}>
        <Icon name="external" className="size-4" />{label}
      </button>
    </>
  );
  const waiting = <Waiting>{t("waiting")}</Waiting>;

  if (s.mode === "managed") {
    return (
      <Modal open onClose={onCancel} size="sm" title={t("title")} description={phone ? t("managedPhone") : t("managedDesktop")}
        footer={<button type="button" className="btn btn-ghost" onClick={onCancel}>{common("cancel")}</button>}>
        <div className="cn-flow" data-testid="telegram-managed">
          {openLink(s.link, t("openTelegram"))}
          {waiting}
          {slow && (
            <p className="field-help !mt-0 text-center vx-fade" data-testid="telegram-renamed">
              {t("renamed")}{" "}<button type="button" className="link" onClick={() => openSafe(s.claimLink)}>{t("renamedAction")}</button>
            </p>
          )}
        </div>
      </Modal>
    );
  }
  return (
    <Modal open onClose={onCancel} size="sm" title={t("title")} description={startLink ? t("startBody") : t("ownBody")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>{common("cancel")}</button>
        {!startLink && <button type="submit" form="telegram-own" className="btn btn-primary" disabled={!token.trim() || busy}>{busy && <Spinner />}{t("continue")}</button>}
      </>}>
      {startLink ? (
        <div className="cn-flow vx-fade" data-testid="telegram-start">{openLink(startLink, t("pressStart"))}{waiting}</div>
      ) : (
        <form id="telegram-own" onSubmit={submitToken} className="cn-flow" data-testid="telegram-own">
          <ol className="cn-steps">
            <li>{t("ownStep1")}{" "}<button type="button" className="link" onClick={() => openSafe(s.botFatherUrl)}>{t("openBotFather")}</button></li>
            <li>{t("ownStep2")}</li>
            <li>{t("ownStep3")}</li>
          </ol>
          <div>
            <label htmlFor="telegram-token" className="label">{t("tokenLabel")}</label>
            <SecretInput id="telegram-token" value={token} onChange={(v) => { setToken(v); setErr(null); }} autoFocus placeholder="123456:ABC…" />
            {err && <p className="field-error" role="alert">{err}</p>}
          </div>
          <VaultNote>{t("vaultNote")}</VaultNote>
        </form>
      )}
    </Modal>
  );
}
