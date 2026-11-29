"use client";
import { useRouter } from "../../platform/router";
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { HermesApiError, invalidFields, isUpgradeRequired, pairCodeFrom, type Device } from "@hermes/client";
import { hasFeature, replacedBy as computeReplacedBy } from "@hermes/protocol";
import { tf } from "../../lib/i18n/fallback";
import { localNodeReader } from "../../lib/origin";
import { useDevices } from "./use-devices";
import { OnlineDot } from "./live/os-glyph";
import { browserDeviceLabel, relativeTime } from "../../lib/format";
import { hasHiddenChars } from "../../lib/activity-log";
import { errorMessage } from "../../lib/hermes";
import { askConfirm } from "../../lib/confirm";
import { confirmPairing } from "../../lib/pair-confirm";
import { getHost } from "../../platform/host";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { UpgradePrompt } from "./billing";
import { Icon } from "./icons";
import { EmptyCard, PageFrame, PageHead, Rows, RowsSkeleton, Section } from "./pages-ui";
import { Computers } from "./computers";
import { ConnectThisComputer, detectOs } from "./connect-computer";
import { connectCheck, maybeAlreadyConnected, newlyOnline, onlineIds, pairCardView, showPhoneQr } from "./connect-computer-logic";
import { InlineName } from "./inline-name";
// The QR encoder loads only where the phone QR shows (QA #99).
const PhoneQr = lazy(async () => ({ default: (await import("./phone-qr")).PhoneQr }));
import "./live/live.css";

const PLATFORM: Record<string, { icon: string }> = {
  web: { icon: "globe" }, ios: { icon: "phone" }, android: { icon: "android" }, desktop: { icon: "desktop" }, node: { icon: "terminal" },
};
/** Browsers paired through Vixi AI for Chrome (or Safari): icon + "Chrome extension" from the pairing os. */
const platformOf = (d: Device, t: (key: string) => string) => d.platform === "browser"
  ? { icon: d.os === "safari" ? "safari" : "chrome", label: browserDeviceLabel(d.os) }
  : PLATFORM[d.platform] ? { icon: PLATFORM[d.platform]!.icon, label: t(`platform.${d.platform}`) } : { icon: "devices", label: d.platform };

export function Devices() {
  const t = useT("app.devices");
  const common = useT("app.common");
  const { client, toast, bumpConnections, devices: store, billing } = useApp();
  const router = useRouter();
  // The list, who is online and when each was last seen all come from the one device store: a device.presence event, a
  // revoke or a rename shows here and in the Computers card, the chat's device menu and the sidebar at the same moment.
  const dev = useDevices();
  const list = dev.devices;
  const error = dev.devices === null && dev.devicesError ? errorMessage(dev.devicesError) : null;
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [pairUpgrade, setPairUpgrade] = useState<string | null>(null);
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
    renderUpgrade: (message: string) => <UpgradePrompt feature="multipleComputers" message={message} />,
  }), [store, billing, localReader]);

  async function revoke(d: Device) {
    setBusy(true);
    try {
      await client.revokeDevice(d.id);
      setRevoking(null);
      if (d.current) { await client.clear(); router.replace("/signin"); return; }
      toast(t("signedOut", { name: d.name }), "success");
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
      toast(taken ? tf(t, "renameTaken", "Another of your devices is already called {name}. Pick a different name.", { name }) : invalidFields(e).includes("name") ? t("renameHidden") : errorMessage(e), "error");
      void load(); // e.g. signed out elsewhere (404): show the list as it is now
      throw e;
    }
  }

  async function signOutEverywhere() {
    setBusy(true);
    try { await client.logoutAll(); router.replace("/signin"); }
    catch (e) { toast(errorMessage(e), "error"); setBusy(false); }
  }

  async function pair(e: FormEvent) {
    e.preventDefault();
    setPairBusy(true); setPairErr(null); setPairUpgrade(null);
    try { const c = pairCodeFrom(code) ?? code.trim(); if (!(await confirmPairing(client, c))) return; const r = await client.approveNode(c); setCode(""); toast(t("added", { name: r.name }), "success"); bumpConnections(); void load(); }
    catch (e2) { if (isUpgradeRequired(e2)) setPairUpgrade(e2 instanceof Error ? e2.message : ""); else setPairErr(errorMessage(e2)); } finally { setPairBusy(false); }
  }

  const names = useMemo(() => (list ? new Map(list.map((d) => [d.id, d.name])) : undefined), [list]);
  const sorted = list ? [...list].sort((a, b) => Number(!!b.current) - Number(!!a.current)) : null;
  // Re-installing the extension pairs a new browser device each time; the older, offline ones are "Replaced": folded under
  // the one that took over (control's `replacedBy`, else computed here from live presence). Nothing is removed or hidden for good.
  const { top, folded } = useMemo(() => {
    const none = { top: sorted ?? [], folded: new Map<string, Device[]>() };
    if (!sorted) return none;
    const mine = computeReplacedBy(sorted, (id) => (sorted.find((d) => d.id === id)?.current ? true : store.online(id)));
    const parentOf = (d: Device) => d.replacedBy ?? mine.get(d.id) ?? null;
    const byId = new Map(sorted.map((d) => [d.id, d]));
    const folded = new Map<string, Device[]>();
    const top = sorted.filter((d) => {
      const pid = parentOf(d);
      const parent = pid ? byId.get(pid) : undefined;
      if (!parent || d.current || parentOf(parent)) return true; // parent gone, or itself replaced: keep this one in the list
      folded.set(parent.id, [...(folded.get(parent.id) ?? []), d]);
      return false;
    });
    return { top, folded };
  }, [sorted, store, dev]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const renderRow = (d: Device, replacedBy?: string) => {
    const p = platformOf(d, t);
    // This device is the one in use; the others: the store's word (live), unknown = no dot rather than a guess.
    const online = d.current ? true : store.online(d.id);
    const seen = store.lastSeen(d.id);
    return (
      <div role="listitem" className={cx("group-row", replacedBy && "dv-replaced")} data-testid="device-row" data-device-id={d.id} data-platform={d.platform} data-replaced={replacedBy ? "true" : undefined}>
        <span aria-hidden className="tile"><Icon name={p.icon} /></span>
        <div className="pg-row-text">
          <p className="group-title dv-name">
            {online !== undefined && <OnlineDot online={online} className="!static" />}
            <InlineName name={d.name} label={t("renameLabel", { name: d.name })} onSave={(n) => rename(d, n)} />
            {online !== undefined && <span className="sr-only" data-testid="device-online" data-online={online}>{online ? tf(t, "online", "Online") : tf(t, "offline", "Offline")}</span>}
            {d.current && <span className="badge badge-accent">{t("thisDevice")}</span>}
          </p>
          <p className="group-detail">{replacedBy ? `${t("replaced.by", { name: replacedBy })} · ` : ""}{t("rowMeta", { platform: p.label, added: relativeTime(d.createdAt), active: online ? tf(t, "activeNow", "now") : relativeTime(seen ?? d.lastSeenAt) })}{d.location ? ` · ${d.location}` : ""}</p>
        </div>
        <span className="pg-row-end"><button type="button" className="btn btn-ghost btn-sm" onClick={() => setRevoking(d)}>{d.current ? t("signOut") : t("revoke")}</button></span>
      </div>
    );
  };

  const codeOpen = pairUpgrade !== null || (codeOpenByUser ?? view.codeOpen);

  return (
    <PageFrame>
      <PageHead title={t("title")} lead={t("description")} />
      {error && <div className="mt-6"><ErrorBox onRetry={load}>{error}</ErrorBox></div>}

      <Computers names={names} onRename={rename} />

      <Section id="pair" title={t("pair.title")} description={t("pair.description")}>
        <div className="card dv-add">
          {/* The desktop shell already offers "Connect this computer" in Computers above: only the code fallback here. */}
          {view.connect && (
            <ConnectThisComputer onStart={snapshot} isConnected={checkComputers} hints={connectHints} onConnected={() => { toast(t("added", { name: added.current }), "success"); bumpConnections(); void load(); }} />
          )}
          <div data-testid="pair-code-fallback" data-open={codeOpen}>
            <button type="button" className="dv-code-toggle" aria-expanded={codeOpen} aria-controls="pair-code-panel" onClick={() => setCodeOpen(!codeOpen)}>
              <Icon name="chevron-right" />{t("pair.haveCode")}
            </button>
            <div id="pair-code-panel" className="vx-collapse" data-open={codeOpen} inert={!codeOpen}>
              <div>
                <form onSubmit={pair} className="dv-code-form">
                  <label htmlFor="node-code" className="sr-only">{t("pair.codeLabel")}</label>
                  <input id="node-code" className="input" placeholder={t("pair.placeholder")} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
                  <button type="submit" className={cx("btn", view.connect || getHost().connectThisComputer ? "btn-secondary" : "btn-primary")} disabled={!code.trim() || pairBusy}>{pairBusy && <Spinner />}{t("pair.approve")}</button>
                </form>
                {pairErr && <div className="mt-3"><ErrorBox>{pairErr}</ErrorBox></div>}
                {pairUpgrade !== null && <UpgradePrompt feature="multipleComputers" message={pairUpgrade} className="mt-3" />}
              </div>
            </div>
          </div>
          <p className="note"><Icon name="shield" />{t("pair.note")}</p>
        </div>
      </Section>

      <Section id="signed-in" title={t("signedIn.title")} description={sorted ? t("signedIn.count", { count: sorted.length }) : undefined}>
        {sorted === null && !error && <RowsSkeleton rows={2} label={common("loading")} />}
        {sorted?.length === 0 && <EmptyCard icon="devices" title={t("empty.title")}>{t("empty.body")}</EmptyCard>}
        {sorted && sorted.length > 0 && (
          <Rows className="vx-fade" data-testid="devices" role="list" aria-label={t("signedIn.label")}>
            {top.map((d) => {
              const kids = folded.get(d.id) ?? [];
              const isOpen = open.has(d.id);
              return (
                <Fragment key={d.id}>
                  {renderRow(d)}
                  {kids.length > 0 && (
                    <>
                      <button type="button" className="group-row dv-fold-toggle" aria-expanded={isOpen} aria-controls={`dv-fold-${d.id}`} data-testid="replaced-toggle" onClick={() => toggle(d.id)}>
                        <Icon name="chevron-right" />{t("replaced.toggle", { count: kids.length })}
                      </button>
                      <div id={`dv-fold-${d.id}`} className="vx-collapse dv-fold" data-open={isOpen} inert={!isOpen}>
                        <div>{kids.map((k) => <Fragment key={k.id}>{renderRow(k, d.name)}</Fragment>)}</div>
                      </div>
                    </>
                  )}
                </Fragment>
              );
            })}
          </Rows>
        )}
      </Section>

      {/* "Open Vixi on your phone": pointless inside the phone app itself. */}
      {showPhoneQr(getHost()) && (
        <Section id="phone" title={t("phone.title")} description={t("phone.description")}>
          <div className="card dv-phone">
            <Suspense fallback={<div style={{ width: 148, height: 148 }} aria-hidden />}><PhoneQr size={148} /></Suspense>
            <p className="note"><Icon name="shield" />{t("phone.note")}</p>
          </div>
        </Section>
      )}

      {sorted && sorted.length > 1 && (
        <div className="mt-8"><button type="button" className="btn btn-danger-outline" disabled={busy} data-testid="sign-out-everywhere" onClick={async () => { if (await askConfirm({ title: t("everywhereConfirm"), confirmLabel: t("everywhere"), danger: true })) void signOutEverywhere(); }}>{t("everywhere")}</button></div>
      )}

      <Modal
        open={!!revoking} size="sm" onClose={() => setRevoking(null)}
        title={revoking?.current ? t("revokeModal.titleCurrent") : t("revokeModal.title", { name: revoking?.name ?? "" })}
        description={revoking?.current ? t("revokeModal.descriptionCurrent") : t("revokeModal.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setRevoking(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => revoking && revoke(revoking)}>{busy && <Spinner />}{revoking?.current ? t("signOut") : t("revoke")}</button>
        </>}
      />
    </PageFrame>
  );
}
