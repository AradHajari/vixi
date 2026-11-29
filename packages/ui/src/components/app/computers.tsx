"use client";
// Devices → Computers: your paired computers with live state (Mac ready / needs permission / stopped), and a remote
// emergency stop. Server contract: docs/handoffs/control-room-server-todo.md (instance routes /u/hermes-cloud/nodes…).
// An older instance has no computer status; the card then says so instead of guessing.
import { getHost, type Host } from "../../platform/host";
import { useCallback, useEffect, useState } from "react";
import type { RunnerPlacement } from "@hermes/client";
import { canEmergencyStop, isInstanceUnavailable, controlState, desktopAppOutdated, hasControl, isMac, platformOf, type ComputerNode } from "@hermes/client";
import { tf } from "../../lib/i18n/fallback";
import { upgradeNeeded } from "./connect-computer-logic";
import { UpgradePrompt } from "./billing";
import { useDevices } from "./use-devices";
import { downloadUrl } from "../../lib/downloads";
import { relativeTime } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner } from "../ui";
import { useApp } from "./app-root";
import { InlineName } from "./inline-name";
import { EmptyCard, Rows, RowsSkeleton, Section, Status } from "./pages-ui";
import { OsGlyph } from "./live/os-glyph";
import "./live/live.css";

export function Computers({ names, onRename }: {
  /** Names from Devices (control), so a rename shows at once even before the instance has picked it up. */
  names?: Map<string, string>;
  onRename?: (d: { id: string; platform: string }, name: string) => Promise<void>;
} = {}) {
  const t = useT("app.computers");
  const common = useT("app.common");
  const devices = useT("app.devices");
  const gate = useT("app.nav.gate");
  const { client, toast, instance, devices: store } = useApp();
  const queued = !!instance?.queue;
  const position = instance?.queue?.position;
  const [stopping, setStopping] = useState<ComputerNode | null>(null);
  const [busy, setBusy] = useState(false);
  const [upgrade, setUpgrade] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // The computers come from the one device store (no poll of its own): it follows device.presence at once, reloads when
  // the socket reconnects or the page comes back, and while Vixi is not running (asleep, waking, in line) it lists the
  // paired computers control knows about instead of an error or an empty state (QA-085).
  const dev = useDevices();
  const nodes = dev.computers;
  // This computer's own node (desktop shells): once it is one of the listed computers, it is paired already (#43).
  const [localNodeId, setLocalNodeId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getHost().localNode?.().then((l) => { if (live) setLocalNodeId(l?.nodeId ?? null); }, () => undefined);
    return () => { live = false; };
  }, [nodes]);
  // Vixi not running is not an error: the same calm "isn't running yet" note as the chat, with the computers still listed.
  const calm = !!dev.error && (queued || instance.status !== "running" || isInstanceUnavailable(dev.error));
  const inLine = calm && nodes !== null;
  // A real failure while Vixi runs (not "it is still starting"): say so, with the paired list still shown when there is one.
  const failure = dev.error && !calm ? dev.error : nodes === null && dev.devicesError ? dev.devicesError : null;
  const error = failure ? errorMessage(failure) : null;
  const load = useCallback(() => store.refresh().catch(() => undefined), [store]);

  const nameOf = (n: ComputerNode) => names?.get(n.id) ?? n.name;

  // Which computer runs the agent and which ones help (multi-device placement); absent on older servers: no badge.
  const [placement, setPlacement] = useState<RunnerPlacement | null>(null);
  const online = (nodes ?? []).filter((n) => n.online).map((n) => n.id).join(",");
  useEffect(() => {
    let live = true;
    client.runnerPlacement().then((p) => { if (live) setPlacement(p); }, () => { if (live) setPlacement(null); });
    return () => { live = false; };
  }, [client, online]);
  const roleOf = (id: string) => placement?.devices.find((d) => d.id === id);

  async function stop(n: ComputerNode) {
    setBusy(true);
    try { await client.emergencyStopNode(n.id); setStopping(null); toast(t("stopped", { name: nameOf(n) }), "success"); void load(); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }

  async function signOutHere() {
    setSigningOut(false);
    try {
      const key = await getHost().removeThisComputer!();
      if (key === "devices.signOutPartial") toast(devices("signOutPartial"), "info");
      void load();
    } catch (e) { toast(errorMessage(e), "error"); }
  }

  const machines = nodes?.filter((n) => n.computer !== false || isMac(n)) ?? null;
  return (
    <Section id="computers" title={t("title")} description={t("description")}>
      {inLine && (
        <p role="status" aria-live="polite" data-testid="computers-in-line" className="dv-banner">
          {queued && <><span className="font-medium">{gate("queuedTitle")}{position != null ? ` · ${gate("position", { ahead: Math.max(0, position - 1) })}` : ""}</span>{" "}</>}
          <span className="text-muted">{t("inLine")}</span>
        </p>
      )}
      {error && <div className="mb-3"><ErrorBox onRetry={load}>{error}</ErrorBox></div>}
      {machines === null && !error && <RowsSkeleton rows={1} label={common("loading")} />}
      {machines?.length === 0 && <EmptyCard icon="laptop" title={t("empty")} />}
      {machines && machines.length > 0 && (
        <Rows className="vx-fade" data-testid="computers" role="list" aria-label={t("title")}>
          {machines.map((n) => {
            const s = controlState(n);
            const shown = nameOf(n);
            const platform = t(`platform.${platformOf(n)}`);
            // The client returns codes; the words are this app's (English from the client only where a key is missing).
            const label = s.code === "files_only" ? t("filesOnlyLabel") : tf(t, `state.${s.code}`, s.label);
            const detail = tf(t, `detail.${s.detailCode}`, s.detail, { ...s.vars, name: shown });
            return (
              <div key={n.id} role="listitem" className="group-row dv-row" data-testid="computer-row" data-online={n.online} data-state={s.label} data-code={s.code}>
                <span aria-hidden className="tile"><OsGlyph os={n.os} /></span>
                <div className="pg-row-text">
                  <p className="group-title dv-name">
                    {onRename
                      ? <InlineName name={shown} label={t("renameLabel", { name: shown })} onSave={(v) => onRename({ id: n.id, platform: "node" }, v).then(load)} />
                      : <span className="truncate">{shown}</span>}
                  </p>
                  <p className="group-detail dv-meta">
                    <Status tone={!n.online ? "off" : s.tone === "warn" || s.tone === "bad" ? "warn" : "on"} testid="computer-status">{label}</Status>
                    {(() => {
                      const r = roleOf(n.id);
                      if (!r || !n.online || (r.role !== "primary" && r.role !== "helper" && r.role !== "standby")) return null;
                      return <><span aria-hidden>·</span><span className="badge" data-testid="computer-role" data-role={r.role}>{tf(t, `role.${r.role}`, r.role === "primary" ? "Runs your agent" : "Helps with helpers")}</span></>;
                    })()}
                    <span aria-hidden>·</span>
                    <span>{platform}{n.last_seen && !n.online ? ` · ${t("lastSeen", { when: relativeTime(n.last_seen) })}` : ""}</span>
                  </p>
                  {s.code === "files_only" && <p className="dv-extra" data-testid="computer-files-only">{t("filesOnly", { platform, system: t(`system.${platformOf(n)}`) })}</p>}
                  {(hasControl(n) || (isMac(n) && !n.computer_status && n.online)) && s.code !== "files_only" && detail && <p className="dv-extra">{detail}</p>}
                  {/* Permission chips only where the app has set up screen control: a CLI node has none to grant (#19). */}
                  {hasControl(n) && n.computer_status?.installed && (
                    <ul className="dv-perms" aria-label={t("permissions")} data-testid="computer-permissions">
                      <Perm ok={n.computer_status.permissions.accessibility} name={t("accessibility")} />
                      <Perm ok={n.computer_status.permissions.screen_recording} name={t("screenRecording")} />
                      <li className="badge">{t("appsAllowed", { count: n.computer_status.apps })}</li>
                    </ul>
                  )}
                  {/* QA-006: apps from before in-app updates never update themselves; one reinstall moves them onto updates. */}
                  {desktopAppOutdated(n) && (
                    <p className="dv-extra" data-testid="computer-outdated">
                      <span className="badge badge-warn me-2">{t("outdated.pill")}</span>
                      {t("outdated.body")}{" "}
                      <a className="link" href={downloadUrl("/downloads", getHost().kind === "web" ? null : getHost().origin())} target="_blank" rel="noopener noreferrer" data-testid="computer-outdated-download">{t("outdated.action")}</a>
                    </p>
                  )}
                </div>
                {canEmergencyStop(n) && (
                  <span className="pg-row-end">
                    <button type="button" className="btn btn-danger-outline btn-sm" data-testid="computer-stop" onClick={() => setStopping(n)}>{t("emergencyStop")}</button>
                  </span>
                )}
              </div>
            );
          })}
        </Rows>
      )}
      {/* The desktop app: this computer connects itself with one press. */}
      <ThisComputerActions
        host={getHost()} paired={!!localNodeId && !!machines?.some((n) => n.node_id === localNodeId)} confirming={signingOut}
        onConnect={() => {
          setUpgrade(null);
          // The plan has no room for another computer: the upgrade prompt, not a raw error toast.
          void getHost().connectThisComputer!().then(() => load(), (e) => { const need = upgradeNeeded(e); if (need !== null) setUpgrade(need); else toast(errorMessage(e), "error"); });
        }}
        onSignOut={() => setSigningOut(true)} onCancel={() => setSigningOut(false)} onConfirm={() => void signOutHere()}
      />
      {upgrade !== null && <UpgradePrompt feature="multipleComputers" message={upgrade} className="mt-3" />}
      <Modal
        open={!!stopping} size="sm" onClose={() => setStopping(null)} title={stopping ? t("stopTitle", { name: nameOf(stopping) }) : t("stopTitleFallback")}
        description={t("stopDescription")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setStopping(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => stopping && void stop(stopping)}>{busy && <Spinner />}{t("stopNow")}</button>
        </>}
      />
    </Section>
  );
}

function Perm({ ok, name }: { ok: boolean; name: string }) {
  const t = useT("app.computers");
  return <li className={ok ? "badge badge-success" : "badge badge-warn"}>{t(ok ? "permAllowed" : "permNeeds", { name })}</li>;
}

/** This computer's own actions (desktop shells). Connect and the pairing code only while it is not paired yet; Sign out
 *  revokes it, so it asks first (#43). */
export function ThisComputerActions({ host, paired, confirming, onConnect, onSignOut, onCancel, onConfirm }: {
  host: Pick<Host, "connectThisComputer" | "showPairCode" | "removeThisComputer">; paired: boolean; confirming: boolean;
  onConnect: () => void; onSignOut: () => void; onCancel: () => void; onConfirm: () => void;
}) {
  const t = useT("app.computers");
  const common = useT("app.common");
  const devices = useT("app.devices");
  if (!host.connectThisComputer) return null;
  return (
    <>
      <div className="dv-actions" data-testid="this-computer-actions">
        {!paired && <button type="button" className="btn btn-primary" data-testid="connect-this-computer" onClick={onConnect}>{t("connectThis")}</button>}
        {!paired && <button type="button" className="btn btn-secondary" onClick={() => host.showPairCode?.()}>{t("showCode")}</button>}
        {host.removeThisComputer && <button type="button" className="btn btn-ghost" data-testid="sign-out-this-computer" onClick={onSignOut}>{devices("signOut")}</button>}
      </div>
      <Modal
        open={confirming} size="sm" onClose={onCancel} title={devices("revokeModal.titleCurrent")} description={devices("revokeModal.descriptionCurrent")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" data-testid="sign-out-this-computer-confirm" onClick={onConfirm}>{devices("signOut")}</button>
        </>}
      />
    </>
  );
}
