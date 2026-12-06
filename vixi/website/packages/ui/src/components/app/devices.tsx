"use client";
import { useRouter } from "../../platform/router";
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { HermesApiError, invalidFields, isPairedComputer, isUpgradeRequired, pairCodeFrom, presenceOf, type Device } from "@hermes/client";
import { presenceText } from "../../lib/presence";
import { hasFeature, replacedBy as computeReplacedBy } from "@hermes/protocol";
import { tf } from "../../lib/i18n/fallback";
import { localNodeReader } from "../../lib/origin";
import { useDevices } from "./use-devices";
import { browserDeviceLabel, relativeTime } from "../../lib/format";
import { hasHiddenChars } from "../../lib/activity-log";
import { errorMessage } from "../../lib/hermes";
import { askConfirm } from "../../lib/confirm";
import { approveWithConfirm, pairErrorMessage, takePairCode } from "../../lib/pair-confirm";
import { PairLimitPrompt } from "./pair-limit";
import { getHost } from "../../platform/host";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";
import { EmptyCard, PageFrame, PageHead, RowsSkeleton, Section, Status } from "./pages-ui";
import { Computers } from "./computers";
import { ConnectThisComputer, detectOs } from "./connect-computer";
import { connectCheck, maybeAlreadyConnected, newlyOnline, onlineIds, pairCardView, showPhoneQr } from "./connect-computer-logic";
import { InlineName } from "./inline-name";
// The QR encoder loads only where the phone QR shows (QA #99).
const PhoneQr = lazy(async () => ({ default: (await import("./phone-qr")).PhoneQr }));

const PLATFORM: Record<string, { icon: string }> = {
  web: { icon: "globe" }, ios: { icon: "phone" }, android: { icon: "android" }, desktop: { icon: "desktop" }, node: { icon: "terminal" },
};
/** Browsers paired through Vixi AI for Chrome (or Safari): icon + "Chrome extension" from the pairing os. */
const platformOf = (d: Device, t: (key: string) => string) => d.platform === "browser"
  ? { icon: d.os === "safari" ? "safari" : "chrome", label: browserDeviceLabel(d.os) }
  : PLATFORM[d.platform] ? { icon: PLATFORM[d.platform]!.icon, label: t(`platform.${d.platform}`) } : { icon: "devices", label: d.platform };

/** A paired computer or browser extension (not a sign-in): removing it is "Remove", and it must be paired again. */
const paired = (d: Pick<Device, "platform">) => d.platform === "node" || d.platform === "browser";

/** A sign-in unused this long folds under "older sign-ins"; fewer than OLDER_MIN of them stay in the list. */
const OLDER_AFTER_MS = 30 * 24 * 3600 * 1000;
const OLDER_MIN = 3;

export function Devices() {
  const t = useT("app.devices");
  const common = useT("app.common");
  const ui = useT("app.ui");
  const { client, toast, bumpConnections, devices: store, billing } = useApp();
  const router = useRouter();
  // The list, who is online and when each was last seen all come from the one device store: a device.presence event, a
  // revoke or a rename shows here and in the Computers card, the chat's device menu and the sidebar at the same moment.
  const dev = useDevices();
  const list = dev.devices;
  const presence = useT("app.presence");
  // The list could not be read: a sentence and Try again (as in the chat's device menu), never the error code.
  const error = dev.devices === null && dev.devicesError ? tf(t, "more.loadFailed", "Can't load your devices right now.") : null;
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [pairUpgrade, setPairUpgrade] = useState<string | null>(null);
  /** The code the plan limit stopped: Replace approves it right after removing the chosen old computer. */
  const [limitCode, setLimitCode] = useState<string | undefined>(undefined);
  /** The computer asking to connect when the plan is full (named in the prompt). */
  const [limitName, setLimitName] = useState<string | undefined>(undefined);
  const [codeOpenByUser, setCodeOpen] = useState<boolean | null>(null);

  const load = useCallback(() => store.refresh().catch(() => undefined), [store]);
  useEffect(() => { void load(); }, [load]);

  // "Connect this computer" is done when a computer that was not online at the click comes online (one may already be:
  // adding a second computer from its own browser still gets the one-click button).
  const before = useRef<ReadonlySet<string>>(new Set());
  const added = useRef("");
  const snapshot = useCallback(async () => { before.current = onlineIds(await client.computers().catch(() => [])); }, [client]);
  const checkComputers = useCallback(async () => {
    const n = newlyOnline(before.current, await client.computers());
    if (n) added.current = n.name;
    return !!n;
  }, [client]);
  const view = pairCardView(getHost());
  // Why a click on "Connect this computer" cannot (or need not) add one, from what is already known: this computer is
  // connected already, or the plan has room for one computer and one is paired (the server would answer 403
  // upgrade_required to the Vixi app, and this page would never hear of it).
  const localReader = useMemo(() => localNodeReader(getHost()), []);
  useEffect(() => { void localReader.get(); }, [localReader]);
  const connectHints = useMemo(() => ({
    check: () => {
      const st = store.getState();
      const paired = (st.devices ?? []).filter((d) => d.platform === "node" && !d.platformHeld && !d.revokedAt).length;
      return connectCheck({ computers: st.computers, paired, canAddAnother: billing ? hasFeature(billing.plan, "multipleComputers") : true, localNodeId: localReader.known()?.nodeId ?? null, os: detectOs() });
    },
    maybeThis: () => maybeAlreadyConnected(before.current, store.getState().computers ?? [], detectOs()),
    renderUpgrade: (message: string, retry?: () => void) => <PairLimitPrompt message={message} onDone={() => retry?.()} />,
  }), [store, billing, localReader]);

  async function revoke(d: Device) {
    setBusy(true);
    try {
      await client.revokeDevice(d.id);
      setRevoking(null);
      if (d.current) { await client.clear(); router.replace("/signin"); return; }
      toast(paired(d) ? tf(t, "pairing.removed", "{name} removed", { name: d.name }) : t("signedOut", { name: d.name }), "success");
      // Gone everywhere at once (the Computers card, the chat's device menu), then confirmed by a fresh read.
      store.remove(d.id);
      void store.refresh().catch(() => undefined);
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }

  /** Devices > Rename: control is the source of truth; the instance picks the name up for the Computers card and Vixi. */
  async function rename(d: { id: string; platform: string }, name: string) {
    // QA-088: a hidden control or text-direction character (often pasted) is refused by the server; say what is wrong.
    if (hasHiddenChars(name)) { toast(t("renameHidden"), "error"); throw new Error(t("renameHidden")); }
    try {
      const u = await client.renameDevice(d.id, name);
      store.rename(d.id, u.name);
      toast(t("renamed", { name: u.name }), "success");
      if (d.platform === "node" || d.platform === "browser") bumpConnections();
    } catch (e) {
      // 409 name_taken: two devices with one name cannot be told apart when Vixi is asked to use "my MacBook".
      const taken = e instanceof HermesApiError && e.status === 409 && e.code === "name_taken";
      toast(taken ? tf(t, "more.renameTaken", "Another of your devices is already called {name}. Pick a different name.", { name }) : invalidFields(e).includes("name") ? t("renameHidden") : errorMessage(e), "error");
      void load(); // e.g. signed out elsewhere (404): show the list as it is now
      throw e;
    }
  }

  async function signOutEverywhere() {
    setBusy(true);
    try { await client.logoutAll(); router.replace("/signin"); }
    catch (e) { toast(errorMessage(e), "error"); setBusy(false); }
  }

  /** Name the device, ask, approve (typed code, pasted link or a scanned desktop QR's ?pair=). The plan limit shows
   *  Upgrade and Replace; "Not now" tells the requesting device at once. */
  async function approveCode(raw: string) {
    const c = pairCodeFrom(raw) ?? raw.trim();
    setPairBusy(true); setPairErr(null); setPairUpgrade(null); setLimitCode(undefined); setLimitName(undefined);
    try {
      const r = await approveWithConfirm(client, c);
      if (r.status === "declined") return;
      if (r.status === "limit") { setCodeOpen(true); setPairUpgrade(r.message); setLimitCode(c); setLimitName(r.info.name); return; }
      setCode(""); toast(t("added", { name: r.name }), "success"); bumpConnections(); void load();
    }
    catch (e2) { if (isUpgradeRequired(e2)) { setPairUpgrade(e2 instanceof Error ? e2.message : ""); setLimitCode(c); } else { setCodeOpen(true); setPairErr(pairErrorMessage(e2)); } } finally { setPairBusy(false); }
  }
  function pair(e: FormEvent) { e.preventDefault(); void approveCode(code); }

  // A desktop QR or pairing link opens /app/devices?pair=<code> (Devices never sits behind the wake gate): ask once, then approve.
  useEffect(() => {
    const c = takePairCode(window.location.pathname, window.location.search);
    if (!c) return;
    window.history.replaceState(null, "", window.location.pathname);
    setCode(c);
    void approveCode(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const names = useMemo(() => (list ? new Map(list.map((d) => [d.id, d.name])) : undefined), [list]);
  const sorted = list ? [...list].sort((a, b) => Number(!!b.current) - Number(!!a.current)) : null;
  // "Signed in" lists browsers, phones and apps; computers are listed once, under Computers (Rename and Remove are there).
  const signedIn = sorted ? sorted.filter((d) => !isPairedComputer(d)) : null;
  // Re-installing the extension pairs a new browser device each time; the older, offline ones are "Replaced": folded under
  // the one that took over (control's `replacedBy`, else computed here from live presence). Nothing is removed or hidden for good.
  const { top, folded } = useMemo(() => {
    const none = { top: signedIn ?? [], folded: new Map<string, Device[]>() };
    if (!signedIn) return none;
    const mine = computeReplacedBy(signedIn, (id) => (signedIn.find((d) => d.id === id)?.current ? true : store.online(id)));
    const parentOf = (d: Device) => d.replacedBy ?? mine.get(d.id) ?? null;
    const byId = new Map(signedIn.map((d) => [d.id, d]));
    const folded = new Map<string, Device[]>();
    const top = signedIn.filter((d) => {
      const pid = parentOf(d);
      const parent = pid ? byId.get(pid) : undefined;
      if (!parent || d.current || parentOf(parent)) return true; // parent gone, or itself replaced: keep this one in the list
      folded.set(parent.id, [...(folded.get(parent.id) ?? []), d]);
      return false;
    });
    return { top, folded };
  }, [signedIn, store, dev]);
  // Sign-ins not used for 30 days go into one fold at the end, so a long history does not bury the devices in use. Nothing
  // is signed out: each one opens there with its own Sign out. This device and anything online always stay in the list.
  const { recent, older } = useMemo(() => {
    const cut = Date.now() - OLDER_AFTER_MS;
    const recent: Device[] = [], older: Device[] = [];
    for (const d of top) {
      const seen = store.lastSeen(d.id) ?? Date.parse(d.lastSeenAt ?? d.createdAt);
      (!d.current && !store.online(d.id) && Number.isFinite(seen) && seen < cut ? older : recent).push(d);
    }
    // A short tail is cheaper to read than a fold: only fold when it saves real space.
    return older.length >= OLDER_MIN ? { recent, older } : { recent: top, older: [] };
  }, [top, store, dev]);
  const [olderOpen, setOlderOpen] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneSeen, setPhoneSeen] = useState(false);
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // A device is one card: tile, name, one short status. The full line (type, added, last active) takes the status's place
  // under the pointer or keyboard focus, and is always there on touch. An older connection inside a fold is one row.
  const renderDevice = (d: Device, replacedBy?: string, row = !!replacedBy) => {
    const p = platformOf(d, t);
    // This device is the one in use; the others: the store's word (live), unknown = no dot rather than a guess.
    const online = d.current ? true : store.online(d.id);
    const seen = store.lastSeen(d.id) ?? d.lastSeenAt ?? null;
    // No "active never": a device never seen since it was added says only when it was added.
    const metaMain = online || seen
      ? t("rowMeta", { platform: p.label, added: relativeTime(d.createdAt), active: online ? tf(t, "more.activeNow", "now") : relativeTime(seen) })
      : tf(t, "more.rowMetaNew", "{platform} · added {added}", { platform: p.label, added: relativeTime(d.createdAt) });
    const meta = `${replacedBy ? `${t("replaced.by", { name: replacedBy })} · ` : ""}${metaMain}${d.location ? ` · ${d.location}` : ""}`;
    const name = (
      <p className="group-title dev-name">
        <InlineName name={d.name} label={t("renameLabel", { name: d.name })} onSave={(n) => rename(d, n)} />
        {online !== undefined && <span className="sr-only" data-testid="device-online" data-online={online}>{presenceText(presence, presenceOf({ online, lastSeen: null }))}</span>}
        {d.current && <span className="badge badge-accent">{t("thisDevice")}</span>}
      </p>
    );
    const action = <button type="button" className="btn btn-secondary btn-sm" data-testid="device-remove" onClick={() => setRevoking(d)}>{d.current ? t("signOut") : paired(d) ? tf(t, "pairing.remove", "Remove") : t("revoke")}</button>;
    const hooks = { role: "listitem", "data-testid": "device-row", "data-device-id": d.id, "data-platform": d.platform, "data-replaced": replacedBy ? "true" : undefined } as const;
    if (row) {
      return (
        <div {...hooks} className="group-row dev-old">
          <span aria-hidden className="tile"><Icon name={p.icon} /></span>
          <div className="pg-row-text">{name}<p className="group-detail">{meta}</p></div>
          <span className="pg-row-end">{action}</span>
        </div>
      );
    }
    return (
      <div {...hooks} className="card dev-card">
        <div className="dev-card-top">
          <span aria-hidden className="tile tile-lg"><Icon name={p.icon} /></span>
          <div className="pg-row-text">
            {name}
            <p className="group-detail dev-status">
              <span aria-hidden className="dev-status-short">{online ? <Status tone="on">{presenceText(presence, presenceOf({ online }))}</Status> : presenceText(presence, presenceOf({ online: false, lastSeen: seen }))}</span>
              <span className="dev-status-full">{meta}</span>
            </p>
          </div>
        </div>
        <div className="dev-card-foot">{action}</div>
      </div>
    );
  };

  const codeOpen = pairUpgrade !== null || (codeOpenByUser ?? view.codeOpen);

  return (
    <PageFrame>
      <PageHead title={t("title")} info={t("description")} />
      {error && <div className="mt-6" data-testid="devices-failed"><ErrorBox onRetry={load} retryLabel={tf(t, "more.tryAgain", "Try again")}>{error}</ErrorBox></div>}

      <Computers names={names} onRename={rename} />

      <Section id="pair" title={t("pair.title")} info={<>{t("pair.description")}<span className="note mt-1"><Icon name="shield" />{t("pair.note")}</span></>}>
        <div className="group">
          {/* The desktop shell already offers "Connect this computer" in Computers above: only the code fallback here. */}
          {view.connect && (
            <ConnectThisComputer row onStart={snapshot} isConnected={checkComputers} hints={connectHints} onConnected={() => { toast(t("added", { name: added.current }), "success"); bumpConnections(); void load(); }} />
          )}
          <div className="dev-code" data-testid="pair-code-fallback" data-open={codeOpen}>
            <button type="button" className="group-row dev-code-toggle" aria-expanded={codeOpen} aria-controls="pair-code-panel" onClick={() => setCodeOpen(!codeOpen)}>
              <span className="pg-row-text">{t("pair.haveCode")}</span><Icon name="chevron-down" className="st-caret" />
            </button>
            <div id="pair-code-panel" className="vx-collapse" data-open={codeOpen} inert={!codeOpen}>
              <div>
                <div className="dev-code-panel">
                  <form onSubmit={pair} className="dev-code-form">
                    <label htmlFor="node-code" className="sr-only">{t("pair.codeLabel")}</label>
                    <input id="node-code" className="input" placeholder={t("pair.placeholder")} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
                    <button type="submit" className={cx("btn", view.connect || getHost().connectThisComputer ? "btn-secondary" : "btn-primary")} disabled={!code.trim() || pairBusy}>{pairBusy && <Spinner />}{t("pair.approve")}</button>
                  </form>
                  {pairErr && <div className="mt-3"><ErrorBox>{pairErr}</ErrorBox></div>}
                  {pairUpgrade !== null && <PairLimitPrompt message={pairUpgrade} code={limitCode} name={limitName} className="mt-3" onDone={() => { setPairUpgrade(null); setLimitCode(undefined); setLimitName(undefined); setCode(""); void load(); }} />}
                </div>
              </div>
            </div>
          </div>
        </div>
      </Section>

      {/* Hidden while the list cannot be read (the error above says so): never an empty heading. */}
      {!(error && signedIn === null) && <Section id="signed-in" title={t("signedIn.title")} action={signedIn ? <span className="pg-section-count">{t("signedIn.count", { count: signedIn.length })}</span> : undefined}>
        {signedIn === null && !error && <RowsSkeleton rows={2} label={common("loading")} />}
        {signedIn?.length === 0 && <EmptyCard icon="devices" title={t("empty.title")}>{t("empty.body")}</EmptyCard>}
        {signedIn && signedIn.length > 0 && (
          <div className="dev-grid vx-fade" data-testid="devices" role="list" aria-label={t("signedIn.label")}>
            {recent.map((d) => {
              const kids = folded.get(d.id) ?? [];
              const isOpen = open.has(d.id);
              return (
                <Fragment key={d.id}>
                  {renderDevice(d)}
                  {kids.length > 0 && (
                    <div className="group dev-fold">
                      <button type="button" className="group-row" aria-expanded={isOpen} aria-controls={`dv-fold-${d.id}`} data-testid="replaced-toggle" onClick={() => toggle(d.id)}>
                        <span aria-hidden className="tile"><Icon name="clock" /></span>
                        <span className="pg-row-text">
                          <span className="group-title">{t("replaced.toggle", { count: kids.length })}</span>
                          <span className="group-detail">{t("replaced.by", { name: d.name })}</span>
                        </span>
                        <Icon name="chevron-down" className="st-caret" />
                      </button>
                      <div id={`dv-fold-${d.id}`} className="vx-collapse" data-open={isOpen} inert={!isOpen}>
                        <div>{kids.map((k) => <Fragment key={k.id}>{renderDevice(k, d.name)}</Fragment>)}</div>
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
            {older.length > 0 && (
              <div className="group dev-fold" data-testid="devices-older">
                <button type="button" className="group-row" aria-expanded={olderOpen} aria-controls="dv-fold-older" data-testid="older-toggle" onClick={() => setOlderOpen((v) => !v)}>
                  <span aria-hidden className="tile"><Icon name="clock" /></span>
                  <span className="pg-row-text">
                    <span className="group-title">{t("older.toggle", { count: older.length })}</span>
                    <span className="group-detail">{t("older.detail")}</span>
                  </span>
                  <Icon name="chevron-down" className="st-caret" />
                </button>
                <div id="dv-fold-older" className="vx-collapse" data-open={olderOpen} inert={!olderOpen}>
                  <div>{older.map((d) => <Fragment key={d.id}>{renderDevice(d, undefined, true)}{(folded.get(d.id) ?? []).map((k) => <Fragment key={k.id}>{renderDevice(k, d.name)}</Fragment>)}</Fragment>)}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </Section>}

      {/* "Open Vixi on your phone": pointless inside the phone app itself. One row; the code opens in place. */}
      {showPhoneQr(getHost()) && (
        <section id="phone" aria-labelledby="phone-h" className="pg-section dev-phone">
          <div className="group">
            <div className="group-row">
              <span aria-hidden className="tile dev-tile-ink"><Icon name="phone" /></span>
              <span className="pg-row-text"><h2 id="phone-h" className="group-title">{t("phone.title")}</h2></span>
              <span className="pg-row-end"><button type="button" className="btn btn-secondary btn-sm" aria-expanded={phoneOpen} aria-controls="phone-panel" data-testid="phone-toggle" onClick={() => { setPhoneOpen(!phoneOpen); setPhoneSeen(true); }}>{phoneOpen ? ui("hide") : ui("show")}</button></span>
            </div>
            <div id="phone-panel" className="vx-collapse" data-open={phoneOpen} inert={!phoneOpen}>
              <div>
                <div className="dev-phone-panel">
                  {/* The QR encoder loads the first time the row is opened (QA #99). */}
                  {phoneSeen && <Suspense fallback={<div style={{ width: 148, height: 148 }} aria-hidden />}><PhoneQr size={148} /></Suspense>}
                  <div className="dev-phone-text">
                    <p className="group-detail">{t("phone.description")}</p>
                    <p className="note"><Icon name="shield" />{t("phone.note")}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {sorted && sorted.length > 1 && (
        <div className="dev-everywhere"><button type="button" className="btn btn-danger-outline" disabled={busy} data-testid="sign-out-everywhere" onClick={async () => { if (await askConfirm({ title: tf(t, "more.everywhereConfirm", "Sign out of Vixi AI on every device, including this one? Your computers and browser extensions stop too and must be paired again."), confirmLabel: t("everywhere"), danger: true })) void signOutEverywhere(); }}>{t("everywhere")}</button></div>
      )}

      <Modal
        open={!!revoking} size="sm" onClose={() => setRevoking(null)}
        title={revoking?.current ? t("revokeModal.titleCurrent") : revoking && paired(revoking) ? tf(t, "pairing.removeTitle", "Remove {name}?", { name: revoking.name }) : t("revokeModal.title", { name: revoking?.name ?? "" })}
        description={revoking?.current ? t("revokeModal.descriptionCurrent") : revoking && paired(revoking) ? tf(t, "pairing.removeBody", "It stops at once. Pair it again to use it.") : t("revokeModal.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setRevoking(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => revoking && revoke(revoking)}>{busy && <Spinner />}{revoking?.current ? t("signOut") : revoking && paired(revoking) ? tf(t, "pairing.remove", "Remove") : t("revoke")}</button>
        </>}
      />
    </PageFrame>
  );
}
