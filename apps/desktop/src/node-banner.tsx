/**
 * The one-line prompts the shell adds above the app about this computer: connect it, turn on Touch ID, grant macOS access.
 * Rendered through VixiShell's `overlay`, so the copy (app.desktop.*) follows the app's language.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { isUpgradeRequired, type HermesClient } from "@hermes/client";
import type { Device } from "@hermes/protocol";
import { qrMatrix } from "@hermes/client/qr";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import type { ComputerState, NodeLink, PairStatus } from "./computer-state";
import type { AppInfo, Ipc } from "./ipc";
import { DismissButton, Notice } from "./notice-region";

export type NodeNeed =
  | { kind: "connect" }
  /** The account removed this computer: say so and offer Connect (never reconnect by itself). */
  | { kind: "revoked" }
  /** Paired, but not working: the helper is down ("helper"), or it runs and cannot reach Vixi. */
  | { kind: "offline"; why: "helper" | "retrying" | "unreachable" | "stopped"; retryS?: number }
  | { kind: "enroll" }
  | { kind: "mismatch" }
  | { kind: "access"; pane: "accessibility" | "screen" }
  | null;

/** Supervisor states in which nothing is bringing the helper up right now (or it keeps failing). */
const HELPER_DOWN = new Set(["backoff", "missing", "paused", "stopped"]);
/** How long the node may say "connecting" before the pill mentions it. */
const CONNECTING_GRACE_S = 20;

/** The node's own connection report, as a need: nothing while connected or just starting to connect. */
export function linkNeed(link: NodeLink | null | undefined, nowS: number): NodeNeed {
  if (!link) return null;
  if (link.state === "revoked") return { kind: "revoked" };
  if (link.state === "stopped") return { kind: "offline", why: "stopped" };
  if (link.state === "backoff") {
    const n = typeof link.next_retry_s === "number" && link.next_retry_s > 0 ? Math.ceil(link.next_retry_s) : null;
    return n ? { kind: "offline", why: "retrying", retryS: n } : { kind: "offline", why: "unreachable" };
  }
  if (link.state === "connecting" && typeof link.since === "number" && nowS - link.since > CONNECTING_GRACE_S) return { kind: "offline", why: "unreachable" };
  return null;
}

/** What to ask the person next, in order. Nothing when everything is set up (or this build has no node). */
export function nextNodeNeed(info: Pick<AppInfo, "nodeBundled" | "os">, s: ComputerState | null, serverLinked?: boolean | null, nowS: number = Date.now() / 1000): NodeNeed {
  if (!info.nodeBundled || !s) return null;
  if (s.revoked) return { kind: "revoked" };
  if (!s.paired) return { kind: "connect" };
  // Paired but the helper is not answering: offer to restart it once the shell says it is down (not while it is starting).
  if (!s.reachable) return s.helper && HELPER_DOWN.has(s.helper) ? { kind: "offline", why: "helper" } : serverLinked === false ? { kind: "connect" } : null;
  const link = linkNeed(s.link, nowS);
  if (link) return link;
  // Paired on this Mac but the account says Computers is not connected (revoked, other account): offer to link it again.
  if (serverLinked === false) return { kind: "connect" };
  if (s.approver === "needs_enrolment") return { kind: "enroll" };
  if (s.approver === "mismatch") return { kind: "mismatch" };
  if (info.os === "macos" && !s.accessibility) return { kind: "access", pane: "accessibility" };
  if (info.os === "macos" && !s.screenRecording) return { kind: "access", pane: "screen" };
  return null;
}

/**
 * Whether THIS computer is linked to the account (items 29/77): its device id is among the account's devices and not revoked.
 * The account-wide `computers` connection says "connected" whenever any computer is paired, so it cannot answer this.
 */
export function thisComputerLinked(devices: Pick<Device, "id" | "revokedAt">[], deviceId: string): boolean {
  return devices.some((d) => d.id === deviceId && !d.revokedAt);
}

/** Ask the node for a fresh macOS permission probe only while the pill asks the person to grant one (items 21/69). */
export const wantsFreshPermissions = (info: Pick<AppInfo, "nodeBundled" | "os">, s: ComputerState | null, linked: boolean | null): boolean =>
  nextNodeNeed(info, s, linked)?.kind === "access";

/** Which needs have a button (the line is app.desktop.node.<kind>, the button <kind>Action; mismatch re-runs the enrolment). */
export const NODE_NEED_ACTION: Record<NonNullable<NodeNeed>["kind"], boolean> = { connect: true, revoked: true, offline: true, enroll: true, mismatch: true, access: true };

/**
 * English for the lines this file added (app.desktop.node.*), used until the message files carry them: the dictionary wins
 * whenever it has the key, so translations take over without a change here.
 */
export const NODE_COPY: Record<string, string> = {
  revoked: "This computer was signed out of Vixi.",
  revokedAction: "Connect",
  offline: "The Vixi helper on this computer is not running.",
  offlineAction: "Restart helper",
  offlineRetrying: "Cannot reach Vixi. Trying again in {seconds} s.",
  offlineUnreachable: "Cannot reach Vixi. Still trying.",
  offlineStopped: "This computer is not connected to Vixi.",
  reconnect: "Reconnect",
  errTimeout: "The connection timed out.",
  errNetwork: "Check your internet connection.",
  pairStarting: "Getting a code\u2026",
  pairWaiting: "Waiting for approval\u2026",
  pairApproved: "Approved. Finishing up\u2026",
  pairExpired: "The code expired before it was approved. Try again.",
};

/** The node's last connection error in plain words (a NODE_COPY key), or nothing when it would not help the person. */
export function linkErrorKey(link: NodeLink | null | undefined): "errTimeout" | "errNetwork" | null {
  const e = (link?.last_error ?? "").toLowerCase();
  if (!e) return null;
  if (/timed? ?out|timeout/.test(e)) return "errTimeout";
  if (/dns|resolve|getaddrinfo|nodename|refused|unreachable|network|offline|no route/.test(e)) return "errNetwork";
  return null;
}

/** The message key of a need's line and of its button. */
export function needKeys(need: NonNullable<NodeNeed>): { line: string; action: string } {
  if (need.kind !== "offline") return { line: need.kind, action: `${need.kind}Action` };
  if (need.why === "helper") return { line: "offline", action: "offlineAction" };
  return { line: need.why === "retrying" ? "offlineRetrying" : need.why === "stopped" ? "offlineStopped" : "offlineUnreachable", action: "reconnect" };
}

/** Which pairing steps have a line under the pill. */
const PAIR_STEP: Record<string, string> = { starting: "pairStarting", code: "pairWaiting", approved: "pairApproved" };

type Tr = Translator;


/** The website's Pro checkout, opened in the default browser (never navigate the bundled app window). */
export function proCheckoutUrl(webUrl: string): string {
  return `${webUrl.replace(/\/$/, "")}/app/billing?start=pro&interval=month`;
}

/** Whether a pairing failure should offer the Upgrade button: only the plan limit, never other errors. */
export function showUpgradeButton(upgradeRequired: boolean, err: string | null): boolean {
  return upgradeRequired && !!err;
}

/** The pairing code to copy, and the same as a QR a phone camera opens on the website (which asks before approving). */
function PairCodeCard({ code, webUrl, onCancel }: { code: string; webUrl: string; onCancel: () => void }) {
  const t = useT("app.desktop.pair");
  const common = useT("app.common");
  const [copied, setCopied] = useState(false);
  const url = `${webUrl.replace(/\/$/, "")}/app/connections?pair=${encodeURIComponent(code)}`;
  const q = qrMatrix(url);
  return (
    <div className="pair-card" role="dialog" aria-label={t("label")} data-testid="pair-code-card">
      <p className="pair-title">{t("title")}</p>
      <p className="pair-code" data-testid="pair-code">{code}</p>
      <svg viewBox={`0 0 ${q.viewBox} ${q.viewBox}`} width={156} height={156} role="img" aria-label={t("qr")} className="pair-qr" shapeRendering="crispEdges" data-testid="pair-qr" data-qr={url}>
        <rect width={q.viewBox} height={q.viewBox} fill="#fff" /><path d={q.path} fill="#000" />
      </svg>
      <p className="pair-hint">{t("hint")}</p>
      <div className="pair-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{common("cancel")}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? common("copied") : t("copy")}</button>
      </div>
    </div>
  );
}

const ROW = "notice-row";

const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "");

/** The dictionary's line when it has one, else this file's English. */
const say = (t: Tr, key: string, vars?: Record<string, string | number>): string => (t.has(key) || !NODE_COPY[key] ? t(key, vars) : t.format(NODE_COPY[key], vars));

/** The pill itself: no hooks, so whether it shows never changes how many hooks NodeBanner calls. */
function NodePill({ t, need, busy, err, note, upgradeBtn, onAct, onShowCode, onHide }: { t: Tr; need: NonNullable<NodeNeed>; busy: boolean; err: string | null; note: string | null; upgradeBtn?: ReactNode; onAct: () => void; onShowCode: () => void; onHide: () => void }) {
  const keys = needKeys(need);
  const pairs = need.kind === "connect" || need.kind === "revoked";
  return (
    <div className={ROW} role="status" data-testid="node-banner" data-need={need.kind}>
      <p className="notice-text">
        {say(t, keys.line, need.kind === "offline" && need.retryS ? { seconds: need.retryS } : undefined)}
        {note && !err && <span className="notice-note" data-testid="node-note">{note}</span>}
        {err && <span role="alert" className="notice-err">{err}</span>}
      </p>
      <div className="notice-actions">
        {pairs && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onShowCode} data-testid="show-pair-code">{t("showCode")}</button>}
        {upgradeBtn ?? (NODE_NEED_ACTION[need.kind] && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onAct} data-testid="node-action">{say(t, keys.action)}</button>)}
        <DismissButton label={t("notNow")} onClick={onHide} />
      </div>
    </div>
  );
}

/** How often the account's link state (GET /v1/devices) is asked; computer_state (local) is still every 5 s. */
export const LINKED_EVERY_MS = 60_000;

/**
 * Owns this computer's setup state and renders the pill while signed in and something is needed. Every hook runs on
 * every render (no return before the last hook): the need appears only after the first signed-in tick, so a hook below
 * an early return here is React #310 on every fresh install.
 */
export function NodeBanner({ ipc, info, getClient, quiet = false }: { ipc: Ipc; info: AppInfo; getClient: () => Promise<HermesClient>; quiet?: boolean }) {
  const t = useT("app.desktop.node");
  const common = useT("app.common");
  const tRef = useRef(t); // the pairing listener outlives a language switch
  tRef.current = t;
  const [state, setState] = useState<ComputerState | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [linked, setLinked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState(false); // the plan allows one computer: stop retrying and offer the upgrade
  const [hidden, setHidden] = useState(false);
  const [code, setCode] = useState<string | null>(null); // "use a code instead": shown to copy / scan, approved from the website or a phone
  const [step, setStep] = useState<string | null>(null); // where the pairing is ("starting" | "code" | "approved"), shown under the pill
  const manual = useRef(false);
  const alive = useRef(true);
  // First-ever setup only (state.autoConnect): signed in here means this computer is yours to work on, so connect it without asking
  // (apps and approvals are still gated per app / Touch ID). Tried once per launch. After a removal or a revoke the shell never
  // says autoConnect again, so connecting is always the person's click.
  const autoTried = useRef(false);
  const clientRef = useRef<HermesClient | null>(null);
  const pairing = useRef(false); // a pairing this window follows: `pair_status` is asked on every tick until it ends
  // GET /v1/connections is heavy server-side: asked every LINKED_EVERY_MS, or sooner when something changed (window shown,
  // node-status, a pairing that ended).
  const linkedAt = useRef(0);
  const approved = useRef<string | null>(null); // the code already handed to approveNode / shown (the event and the query both report it)

  const stateRef = useRef<ComputerState | null>(null);
  const linkedRef = useRef<boolean | null>(null);
  linkedRef.current = linked;
  const refresh = useCallback(() => {
    const fresh = wantsFreshPermissions(info, stateRef.current, linkedRef.current);
    return ipc.invoke<ComputerState>("computer_state", fresh ? { fresh: true } : undefined)
      .then((s) => { if (alive.current) { stateRef.current = s; setState(s); } }).catch(() => undefined);
  }, [ipc, info]);

  const endPairing = useCallback(() => { pairing.current = false; approved.current = null; manual.current = false; setBusy(false); setCode(null); setStep(null); }, []);

  /** One pairing report, from the `pairing` event or from `pair_status`: both carry the whole status, so either is enough. */
  const onPair = useCallback((p: PairStatus) => {
    if (!alive.current) return;
    // A live step (pair_status is only asked while a pairing is followed, so this is never an old one): follow it to its end,
    // also when something else started it (a vixi://pair link).
    if (p.state === "starting" || p.state === "code" || p.state === "approved") { pairing.current = true; setStep(p.state); }
    if (p.state === "code" && p.code && approved.current !== p.code) {
      if (manual.current) { approved.current = p.code; setCode(p.code); return; }
      const client = clientRef.current;
      if (!client) return; // not signed in yet: the next tick's pair_status reports the code again
      approved.current = p.code;
      client.approveNode(p.code).catch((e) => {
        if (!alive.current) return;
        setUpgrade(isUpgradeRequired(e)); setErr(e instanceof Error ? e.message : tRef.current("approveFailed"));
        endPairing(); void ipc.invoke("pair_cancel").catch(() => undefined);
      });
    }
    if (p.state === "failed") {
      if (!pairing.current) return; // an old failure read back by pair_status
      setUpgrade(p.reason === "upgrade_required");
      setErr(p.reason === "expired" ? say(tRef.current, "pairExpired") : p.message ?? tRef.current("pairFailed"));
      endPairing();
    }
    if (p.state === "done" || p.state === "cancelled") {
      if (!pairing.current) return;
      linkedAt.current = 0; endPairing(); void refresh();
    }
  }, [ipc, refresh, endPairing]);

  useEffect(() => {
    alive.current = true;
    let ticks = 0;
    const tick = (fresh = false) => {
      const client = clientRef.current;
      setSignedIn(!!client?.signedIn);
      if (!client?.signedIn) return;
      // A hidden window polls nothing (the shell's `node-status` event still reports changes); it catches up when shown again.
      if (typeof document !== "undefined" && document.hidden) return;
      const local = refresh();
      if (pairing.current) void ipc.invoke<PairStatus>("pair_status").then(onPair).catch(() => undefined);
      if (fresh || Date.now() - linkedAt.current >= LINKED_EVERY_MS) {
        linkedAt.current = Date.now();
        // This computer's own device row (after the local state names it), not the account-wide `computers` connection: any
        // paired computer makes that one "connected" (items 29/77).
        void local.then(() => {
          const deviceId = stateRef.current?.deviceId;
          const ask = deviceId ? client.devices().then((d) => thisComputerLinked(d, deviceId))
            : client.connections().then((l) => l.find((c) => c.id === "computers")?.state === "connected");
          return ask.then((v) => { if (alive.current) setLinked(v); });
        }).catch(() => undefined);
      }
      ticks += 1;
    };
    void getClient().then((c) => { clientRef.current = c; tick(); }).catch(() => undefined);
    // A pairing that was already running when this window loaded (a reload): follow it, with the code on screen.
    void ipc.invoke<PairStatus>("pair_status").then((p) => {
      if (!alive.current || pairing.current || !(p.state === "starting" || p.state === "code" || p.state === "approved")) return;
      pairing.current = true; manual.current = true; setBusy(true); onPair(p);
    }).catch(() => undefined);
    const t = setInterval(tick, 5000);
    const onVisible = () => { if (!document.hidden && ticks > 0) tick(true); };
    document.addEventListener("visibilitychange", onVisible);
    const offs = [
      ipc.listen<PairStatus>("pairing", onPair),
      // The shell watches the helper and tells us when something changed (up, down, paired, revoked, link state).
      ipc.listen("node-status", () => { if (clientRef.current?.signedIn) { void refresh(); linkedAt.current = 0; } }),
    ];
    return () => { alive.current = false; clearInterval(t); document.removeEventListener("visibilitychange", onVisible); offs.forEach((o) => void o.then((u) => u())); };
  }, [ipc, getClient, refresh, onPair]);

  // `quiet` = a secondary chat window: setting this computer up is the first window's prompt (this window would re-derive it from
  // scratch, and show it again after "Not now" there, or twice for one pairing). It still follows a pairing the person starts here
  // (Settings > Devices > Show a code) and says so.
  const showing = !quiet || busy || !!code;
  const need = signedIn && !hidden && showing ? nextNodeNeed(info, state, linked) : null;

  const startPairing = useCallback(async (byCode: boolean) => {
    manual.current = byCode; approved.current = null; setBusy(true); setErr(null); setUpgrade(false); setStep("starting");
    try { await ipc.invoke("pair_start"); pairing.current = true; }
    catch (e) {
      // "Already in progress": follow the one that is running instead of leaving the pill stuck.
      const p = await ipc.invoke<PairStatus>("pair_status").catch(() => null);
      if (p && (p.state === "starting" || p.state === "code" || p.state === "approved")) { pairing.current = true; onPair(p); return; }
      endPairing(); const m = errText(e); setErr(m && m !== "cancelled" ? m : null);
    }
  }, [ipc, onPair, endPairing]);

  /** Acts on the need it is given (never a stale render's). */
  const act = useCallback(async (n: NonNullable<NodeNeed>) => {
    if (n.kind === "connect" || n.kind === "revoked") { await startPairing(false); return; }
    setBusy(true); setErr(null); setUpgrade(false);
    try {
      if (n.kind === "enroll" || n.kind === "mismatch") { await ipc.invoke("approver_enroll"); void refresh(); }
      else if (n.kind === "access") await ipc.invoke("computer_request_access", { pane: n.pane });
      else if (n.kind === "offline") { await ipc.invoke("node_control", { action: "restart" }); setTimeout(() => { if (alive.current) void refresh(); }, 2500); }
    } catch (e) { const m = errText(e); setErr(m && m !== "cancelled" ? m : null); }
    setBusy(false);
  }, [ipc, refresh, startPairing]);

  const showCode = useCallback(() => startPairing(true), [startPairing]);

  const autoConnect = state?.autoConnect === true;
  useEffect(() => {
    if (quiet || need?.kind !== "connect" || !autoConnect || autoTried.current || busy || manual.current || linked === null) return;
    autoTried.current = true;
    void act({ kind: "connect" });
  }, [quiet, need?.kind, autoConnect, linked, busy, act]);

  // A tavix://connect-computer link (host-tauri.ts): bring the pill back so the person can click Connect. Never pairs by itself.
  useEffect(() => {
    const on = () => { setHidden(false); setErr(null); };
    window.addEventListener("vixi:connect-computer", on);
    return () => window.removeEventListener("vixi:connect-computer", on);
  }, []);

  // Settings > Devices > "Show a code": always listening, whether or not the pill is showing.
  useEffect(() => {
    const on = () => void showCode();
    window.addEventListener("vixi:show-pair-code", on);
    return () => window.removeEventListener("vixi:show-pair-code", on);
  }, [showCode]);

  const goPro = () => { void ipc.invoke("open_external", { url: proCheckoutUrl(info.webUrl) }).catch(() => undefined); };
  const upgradeBtn = showUpgradeButton(upgrade, err) ? <button type="button" className="btn btn-primary btn-sm" onClick={goPro} data-testid="node-upgrade">{t("upgrade")}</button> : null;
  const codeCard = code ? <PairCodeCard code={code} webUrl={info.webUrl} onCancel={() => { endPairing(); void ipc.invoke("pair_cancel").catch(() => undefined); }} /> : null;
  const errKey = need?.kind === "offline" && need.why !== "helper" ? linkErrorKey(state?.link) : null;
  const note = busy && step && PAIR_STEP[step] ? say(t, PAIR_STEP[step]) : errKey ? say(t, errKey) : null;
  // The pill stays while the code card is up: its note says where the pairing is ("Waiting for approval…").
  const pill = need
    ? <NodePill t={t} need={need} busy={busy} err={err} note={note} upgradeBtn={upgradeBtn} onAct={() => void act(need)} onShowCode={() => void showCode()} onHide={() => setHidden(true)} />
    : err && signedIn ? <div className={ROW} role="alert"><p className="notice-text">{err}</p><div className="notice-actions">{upgradeBtn}<DismissButton label={common("close")} onClick={() => setErr(null)} /></div></div> : null;
  return (<>
    <Notice open={!!codeCard} shape="card">{codeCard}</Notice>
    <Notice open={!!pill}>{pill}</Notice>
  </>);
}
