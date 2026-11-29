"use client";
// Chat header chips for the chat's connected devices (devices-live contract §E2): name, online dot, a pulsing live dot
// while Vixi works on it. Click → the Live pane, focused on that device.
import type { ScreensView } from "@hermes/protocol";
import type { DeviceRef } from "../../../lib/devices-ui";
import { tf } from "../../../lib/i18n/fallback";
import { useT } from "../../i18n/provider";
import { useDevices, useDeviceStore } from "../use-devices";
import { cx } from "../../ui";
import { OnlineDot, OsGlyph } from "./os-glyph";
import "./live.css";

const MAX = 3;

export function DeviceChips({ devices, view, sessionId, onOpen, className }: {
  devices: DeviceRef[]; view: ScreensView; sessionId: string | null; onOpen: (id: string) => void; className?: string;
}) {
  const t = useT("app.chat.devices");
  const store = useDeviceStore();
  useDevices(); // re-render on a presence event: the dots and the announced status follow at once
  if (!devices.length) return null;
  const byId = new Map(view.devices.map((d) => [d.deviceId, d]));
  // One answer per device everywhere: the device store's word, else what the screens view or the chat's row said.
  const onlineOf = (d: DeviceRef) => store.online(d.id) ?? byId.get(d.id)?.online ?? d.online;
  const shown = devices.slice(0, MAX);
  const anyLive = devices.some((d) => { const s = byId.get(d.id); return !!s?.activity && s.activity.state === "running" && (!sessionId || s.activity.sessionId === sessionId); });
  const names = devices.map((d) => d.name).join(", ");
  const off = devices.filter((d) => onlineOf(d) === false);
  const allOff = off.length === devices.length;
  // The compact chip stands for every device: its words say when some or all of them are offline (the dot alone cannot).
  const compactStatus = anyLive ? t("working") : allOff ? t("offline") : off.length ? tf(t, "someOffline", "{names} offline", { names: off.map((d) => d.name).join(", ") }) : t("online");
  return (
    <>
    {/* A device going offline (or coming back) is said once, politely; sighted users see the dot change. */}
    <span className="sr-only" role="status" aria-live="polite" data-testid="device-chips-status">
      {off.length ? tf(t, "offlineNow", "{names} offline", { names: off.map((d) => d.name).join(", ") }) : ""}
    </span>
    {/* Phones: one compact chip (stacked OS marks + one dot) so the title keeps its room. */}
    <button type="button" className={cx("chip lv-chip lv-chip-compact", className)} data-live={anyLive || undefined} data-testid="device-chips-compact"
      aria-label={t("chipLabel", { name: names, status: compactStatus })} onClick={() => onOpen(devices[0]!.id)}>
      <span className="lv-pill-stack">{shown.map((d) => <span key={d.id} className="lv-pill-os !bg-transparent !shadow-none"><OsGlyph os={d.os} className="size-3.5 text-muted" /></span>)}</span>
      <OnlineDot online={!allOff} live={anyLive} />
    </button>
    <div className={cx("flex min-w-0 items-center gap-1 max-[520px]:hidden", className)} data-testid="device-chips">
      {shown.map((d) => {
        const s = byId.get(d.id);
        const online = onlineOf(d);
        const live = !!s?.activity && s.activity.state === "running" && (!sessionId || s.activity.sessionId === sessionId);
        const status = live ? t("working") : online === false ? t("offline") : t("online");
        return (
          <button key={d.id} type="button" className="chip lv-chip vx-fade" data-live={live || undefined} data-testid="device-chip" data-device={d.id}
            aria-label={t("chipLabel", { name: d.name, status })} title={live && s?.activity ? s.activity.title : status} onClick={() => onOpen(d.id)}>
            <OsGlyph os={d.os} className="size-3.5 text-muted" />
            <span className="min-w-0 truncate">{d.name}</span>
            <OnlineDot online={online} live={live} />
          </button>
        );
      })}
      {devices.length > MAX && <span className="px-1 text-fs-12 text-faint-text">{t("more", { count: devices.length - MAX })}</span>}
    </div>
    </>
  );
}
