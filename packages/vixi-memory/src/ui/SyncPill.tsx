import { msg, part, plural } from "gt-i18n";
import { useCallback, useId, useRef, useState } from "react";

import type { MemorySyncStatus } from "../sync/types.ts";
import { relativeTime, shortDeviceId } from "./format.ts";
import { Tile } from "./icons.tsx";
import { useApp, useDismiss, useLoader, useNow, type AppContextValue } from "./hooks.ts";

const pillText = (status: MemorySyncStatus | null, now: number, t: AppContextValue["t"]) => {
  if (status === null || !status.enabled) return { tone: "off", text: t(msg("Sync off")) };
  if (status.lastError !== null) return { tone: "error", text: t(msg("Sync error")) };
  if (status.syncing) return { tone: "busy", text: t(msg("Syncing…")) };
  const count = status.devices.length;
  const devices = t(
    msg`${plural({ count }, { one: part`${{ count }} device`, other: part`${{ count }} devices` })}`,
  );
  if (status.lastSyncedAt === null)
    return { tone: "idle", text: `${t(msg("Not synced yet"))} · ${devices}` };
  const time = relativeTime(status.lastSyncedAt, now);
  return { tone: "ok", text: `${t(msg`Synced ${{ time }}`)} · ${devices}` };
};

export function SyncPill() {
  const { client, t, revision, refresh, report } = useApp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useNow(30_000);
  const loaded = useLoader(() => client.syncStatus(), [client, revision, open]);
  const status = loaded.data ?? null;
  const ref = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const pill = pillText(status, now, t);
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const syncNow = async () => {
    setBusy(true);
    try {
      await client.syncNow();
      refresh();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vm-popover-anchor" ref={ref}>
      <button
        type="button"
        className="vm-sync-pill"
        data-tone={pill.tone}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="vm-dot" aria-hidden />
        {pill.text}
      </button>
      {open ? (
        <div id={panelId} className="vm-popover vm-pop" role="dialog" aria-label={t(msg("Sync"))}>
          {status === null || !status.enabled ? (
            <div className="vm-stack-sm">
              <div className="vm-row">
                <Tile icon="sync" tone="neutral" />
                <p className="vm-heading">
                  {t(msg("Sync is off. Memory stays on this computer."))}
                </p>
              </div>
              <p className="vm-hint">
                {t(
                  msg(
                    "To sync between your computers, run this in a terminal and follow the steps:",
                  ),
                )}
              </p>
              <code className="vm-code vm-code-block">memory sync</code>
            </div>
          ) : (
            <div className="vm-stack-sm">
              <dl className="vm-facts">
                <div className="vm-fact">
                  <dt>{t(msg("Target"))}</dt>
                  <dd>
                    {status.transport}
                    {status.target ? ` · ${status.target}` : ""}
                  </dd>
                </div>
                <div className="vm-fact">
                  <dt>{t(msg("Last synced"))}</dt>
                  <dd>
                    {status.lastSyncedAt === null
                      ? t(msg("Never"))
                      : dateFormat.format(status.lastSyncedAt)}
                  </dd>
                </div>
                <div className="vm-fact">
                  <dt>{t(msg("Waiting to upload"))}</dt>
                  <dd className="vm-tabular">{status.pendingOps}</dd>
                </div>
              </dl>
              {status.lastError !== null ? (
                <p className="vm-notice" data-tone="danger">
                  {status.lastError}
                </p>
              ) : null}
              <h3 className="vm-subheading">{t(msg("Devices"))}</h3>
              <ul className="vm-plain-list">
                {status.devices.map((device) => (
                  <li key={device.deviceId} className="vm-device">
                    <span className="vm-truncate">
                      {device.name ?? shortDeviceId(device.deviceId)}
                      {device.deviceId === status.deviceId ? ` · ${t(msg("This device"))}` : ""}
                    </span>
                    <span className="vm-muted">
                      {device.lastSeenAt === null
                        ? t(msg("Never seen"))
                        : relativeTime(device.lastSeenAt, now)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <button
            type="button"
            className="vm-button vm-button-primary"
            disabled={busy || status === null || !status.enabled || status.syncing}
            onClick={() => void syncNow()}
          >
            {busy ? t(msg("Syncing…")) : t(msg("Sync now"))}
          </button>
        </div>
      ) : null}
    </div>
  );
}
