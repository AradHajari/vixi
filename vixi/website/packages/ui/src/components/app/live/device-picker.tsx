"use client";
// Composer device pill + menu (devices-live contract §E1), Codex environment-pill style: which of your computers Vixi can
// use in this chat (none = Vixi cloud), which is the default, and a way to watch one live.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { presenceOf, type ComputerNode } from "@hermes/client";
import { presenceText } from "../../../lib/presence";
import { useRouter } from "../../../platform/router";
import { askConfirm } from "../../../lib/confirm";
import { tf } from "../../../lib/i18n/fallback";
import { useT } from "../../i18n/provider";
import { Spinner, cx } from "../../ui";
import { Caret, MenuPopover } from "../chat/permission-menu";
import { OnlineDot, OsGlyph } from "./os-glyph";
import { OPEN_DEVICE_PICKER } from "./events";
import type { SessionDevicesApi } from "./use-session-devices";
import "./live.css";

export function DevicePicker({ api, newChat, canWatch, onWatch, isWorking }: {
  api: SessionDevicesApi;
  /** The chat does not exist yet: picks are kept and applied with the first message. */
  newChat: boolean;
  /** Devices that can show their screen (ScreensView canView && online). */
  canWatch: (id: string) => boolean;
  onWatch: (id: string) => void;
  /** Vixi is in the middle of a step on this device for this chat: disconnecting asks first. */
  isWorking?: (id: string) => boolean;
}) {
  const t = useT("app.chat.devices");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback((o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) trigger.current?.focus(); }, []);
  useEffect(() => {
    const on = () => { setOpen(true); trigger.current?.scrollIntoView({ block: "nearest" }); };
    window.addEventListener(OPEN_DEVICE_PICKER, on);
    return () => window.removeEventListener(OPEN_DEVICE_PICKER, on);
  }, []);

  const conn = api.connected;
  const first = conn[0];
  const label = first ? first.name : t("cloud");
  const names = conn.length ? conn.map((d) => d.name).join(", ") : t("cloud");
  const computers = api.computers;
  const toggle = async (c: ComputerNode, on: boolean) => {
    if (!on && isWorking?.(c.id)) {
      const ok = await askConfirm({
        title: tf(t, "disconnectBusy.title", "Disconnect {name}?", { name: c.name }),
        body: tf(t, "disconnectBusy.body", "Vixi is working on {name} right now. Disconnecting stops what it is doing there.", { name: c.name }),
        confirmLabel: tf(t, "disconnectBusy.confirm", "Disconnect"), danger: true,
      });
      if (!ok) return;
    }
    if (on) api.connect(c.id); else api.disconnect(c.id);
  };

  return (
    // S5: the pill is the one composer chip that gives way: it shrinks and its name truncates ("Arad's MacBo…") instead of
    // running under the mic and send buttons. Its menu sits above the whole composer card (the card is the positioned
    // box), never over the text you are typing.
    <div ref={wrap} className="flex min-w-[4.25rem] shrink">
      <button
        ref={trigger} type="button" data-testid="device-pill" data-count={conn.length}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={t("pillLabel", { names })} title={t("pillTitle")}
        onClick={() => { setOpen((v) => !v); if (!open) api.reload(); }}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}
        className="chip min-w-0 shrink max-w-[13rem] max-sm:max-w-[9.5rem]"
      >
        <span className="lv-pill-stack" aria-hidden>
          {conn.length === 0 && <span className="lv-pill-os"><OsGlyph os="cloud" className="size-3" /></span>}
          {conn.slice(0, 2).map((d) => (
            <span key={d.id} className="lv-pill-os"><OsGlyph os={d.os} className="size-[11px]" /><OnlineDot online={d.online} /></span>
          ))}
        </span>
        <span className="min-w-0 truncate max-sm:hidden" dir="auto">{label}</span>
        {conn.length > 1 && <span className="shrink-0 text-fs-12 text-muted max-sm:hidden">{t("more", { count: conn.length - 1 })}</span>}
        <Caret />
      </button>
      <MenuPopover fit open={open} onClose={close} anchor={wrap} label={t("menuTitle")} id={menuId}
        className="w-[22rem] max-w-full max-sm:inset-x-0 max-sm:w-auto max-sm:max-w-none">
        <div className="px-2.5 pb-1.5 pt-1.5">
          <p className="text-fs-13 font-semibold text-text">{t("menuTitle")}</p>
          <p className="mt-0.5 text-fs-12 leading-snug text-muted">{newChat ? t("newChatHint") : t("defaultHint")}</p>
        </div>
        <div className="lv-dev-row" data-testid="device-cloud">
          <span className="lv-dev-tile"><OsGlyph os="cloud" className="size-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-fs-14 font-medium leading-5">{t("cloud")}</span>
            <span className="block text-fs-12 leading-4 text-muted" data-testid="device-cloud-hint">{t("cloudHint")}</span>
          </span>
          <svg viewBox="0 0 24 24" className="me-1.5 size-4 text-accent" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </div>
        <div className="menu-sep" />
        <p className="menu-label">{t("computers")}</p>
        {computers === null && !api.failed && <div className="flex justify-center py-4"><Spinner className="size-4" /></div>}
        {/* The list could not be read at all: say so and offer another try. Never the "no computers yet" empty state. */}
        {computers === null && api.failed && (
          <div className="px-2.5 pb-2 pt-1" data-testid="devices-failed">
            <p className="text-fs-13 leading-snug text-muted">{tf(t, "loadFailed", "Can't load your computers right now.")}</p>
            <button type="button" role="menuitem" tabIndex={-1} className="btn btn-secondary btn-sm mt-2.5" onClick={() => api.reload()}>{tf(t, "tryAgain", "Try again")}</button>
          </div>
        )}
        {computers?.length === 0 && (
          <div className="px-2.5 pb-2 pt-1">
            <p className="text-fs-13 leading-snug text-muted">{t("none")}</p>
            <button type="button" role="menuitem" tabIndex={-1} className="btn btn-secondary btn-sm mt-2.5" onClick={() => { setOpen(false); router.push("/app/devices"); }}>{t("add")}</button>
          </div>
        )}
        {computers?.map((c) => (
          <DeviceRow key={c.id} c={c} on={api.selection.connected.includes(c.id)} isDefault={api.selection.defaultId === c.id} busy={api.busy === c.id} locked={api.busy !== null}
            lastSeen={api.lastSeen(c.id)} watch={canWatch(c.id)} working={!!isWorking?.(c.id)} onToggle={(v) => void toggle(c, v)} onDefault={() => api.setDefault(c.id)}
            onWatch={() => { setOpen(false); onWatch(c.id); }} />
        ))}
        {!!computers?.length && (
          <>
            <div className="menu-sep" />
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(false); router.push("/app/devices"); }}
              className="menu-item">
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><circle cx="8" cy="8" r="2.2" /><path d="M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6" /></svg>
              {t("manage")}
            </button>
          </>
        )}
      </MenuPopover>
    </div>
  );
}

function DeviceRow({ c, on, isDefault, busy, locked, lastSeen, watch, working, onToggle, onDefault, onWatch }: {
  c: ComputerNode; on: boolean; isDefault: boolean; busy: boolean; watch: boolean;
  /** Vixi is in the middle of a step on it for this chat. */
  working?: boolean;
  /** A change for this chat is being sent: every switch waits for it. */
  locked: boolean;
  /** When the computer was last online (epoch ms), shown on an offline row; null = unknown. */
  lastSeen: number | null;
  onToggle: (v: boolean) => void; onDefault: () => void; onWatch: () => void;
}) {
  const t = useT("app.chat.devices");
  const presence = useT("app.presence");
  return (
    <div className="lv-dev-row" style={{ alignItems: "flex-start" }} data-testid="device-row" data-device={c.id} data-on={on || undefined}>
      <span className="lv-dev-tile mt-0.5"><OsGlyph os={c.os} className="size-4" /><OnlineDot online={c.online} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-fs-14 font-medium leading-5">{c.name}</span>
          {on && isDefault && <span className="lv-default">{t("default")}</span>}
        </span>
        {/* An offline row says since when, so "why can't I use it" has an answer. */}
        <span className="block text-fs-12 leading-4 text-muted" data-testid="device-status">{presenceText(presence, presenceOf({ online: c.online, working, lastSeen }))}</span>
        {on && (!isDefault || watch) && (
          <span className="lv-dev-acts -ms-2 mt-1">
            {!isDefault && <button type="button" role="menuitem" tabIndex={-1} className="lv-mini-btn" aria-disabled={locked || undefined} onClick={() => { if (!locked) onDefault(); }} data-testid="device-default">{t("makeDefault")}</button>}
            {watch && (
              <button type="button" role="menuitem" tabIndex={-1} className="lv-mini-btn" onClick={onWatch} data-testid="device-watch">
                <span className="lv-dot is-live !size-1.5" aria-hidden />{t("watch")}
              </button>
            )}
          </span>
        )}
      </span>
      <button type="button" role="menuitemcheckbox" tabIndex={-1} aria-checked={on} aria-busy={busy || undefined} aria-label={on ? t("disconnect", { name: c.name }) : t("connect", { name: c.name })}
        className="lv-switch mt-1.5" data-testid="device-toggle" aria-disabled={locked || undefined} onClick={() => { if (!locked) onToggle(!on); }}>
        <span />
      </button>
    </div>
  );
}
