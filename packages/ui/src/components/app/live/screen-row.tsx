"use client";
// A collapsed screen in the Live list: thumbnail, title, kind, state and the same actions as the open tile. It never asks for
// live frames and never subscribes to the frame store: the thumbnail is the last picture the store already holds, read once per render
// (use-live-pane.ts only watches the one open tile). Tapping the row opens it in place.
import { memo, useContext } from "react";
import type { ScreenDevice } from "@hermes/protocol";
import { isBrowserScreen, tileState, type TileState } from "../../../lib/devices-ui";
import { useT } from "../../i18n/provider";
import { Glyph } from "../workspace/glyphs";
import { LiveSteerCtx, TileActions } from "./browser-steer";
import { OsGlyph } from "./os-glyph";
import { KindChip, StateBadge } from "./screen-tile";
import type { FrameStore } from "./use-screens";

export const ScreenRow = memo(function ScreenRow({ device, store, placeholder, onOpen }: {
  device: ScreenDevice; store: FrameStore; placeholder?: boolean; onOpen: () => void;
}) {
  const t = useT("app.live");
  const steer = useContext(LiveSteerCtx);
  const isBrowser = isBrowserScreen(device);
  const frame = store.get(device.deviceId);   // read, not subscribed: a collapsed row never re-renders per frame
  const error = device.error ?? null;
  const state: TileState = error === "device_offline" ? "offline" : error === "unsupported" ? "unsupported" : tileState(device, { placeholder });
  const takenOver = isBrowser ? device.browser?.takenOver === true : device.computer?.takenOver === true;
  const running = device.activity?.state === "running";
  const shown: TileState = state === "live" && !running ? "idle" : state;
  const what = running ? device.activity?.title : null;
  const canAct = !!steer && device.online && !placeholder;
  return (
    <section className="lv-row" data-testid="screen-row" data-device={device.deviceId} data-state={shown} data-kind={isBrowser ? "browser" : "computer"} aria-label={device.name}>
      <div className="lv-row-in">
        <button type="button" className="lv-row-main" onClick={onOpen} aria-expanded="false" aria-label={t("focus", { name: device.name })}>
          <span className="lv-thumb" data-plain={frame ? undefined : ""} aria-hidden>
            {frame
              // eslint-disable-next-line @next/next/no-img-element -- the last live picture
              ? <img src={`data:image/jpeg;base64,${frame.data}`} alt="" draggable={false} />
              : isBrowser ? <Glyph name="globe" size={18} className="text-muted" /> : <OsGlyph os={device.os} className="size-[18px] text-muted" />}
          </span>
          <span className="lv-row-text">
            <span className="lv-row-title" title={device.name}>{device.name}</span>
            <span className="lv-row-meta">
              <KindChip kind={isBrowser ? "browser" : "computer"} />
              {takenOver ? <span className="lv-badge is-you">{t("steer.you")}</span> : <StateBadge state={shown} />}
              {what && <span className="lv-row-what">{what}</span>}
            </span>
          </span>
          <svg className="lv-row-chev" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
        </button>
        {canAct && steer && <div className="lv-row-acts"><TileActions deviceId={device.deviceId} kind={isBrowser ? "browser" : "computer"} takenOver={takenOver} app={device.computer?.app} steer={steer} /></div>}
      </div>
    </section>
  );
});
