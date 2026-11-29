"use client";
// Device chip (icon by OS + name) and the swarm glyphs, shared by the Run card, question cards and helper approvals.
import type { ReactNode } from "react";
import { isModelTier } from "@hermes/protocol";
import { deviceName, deviceOs, type DeviceOs } from "../../../../lib/swarm-ui";
import { useT } from "../../../i18n/provider";
import { useSwarm } from "./context";

/* ---------------- glyphs ---------------- */

const OS_PATHS: Record<DeviceOs, ReactNode> = {
  macos: <path d="M15.6 12.6c0-2 1.6-2.9 1.7-3a3.7 3.7 0 0 0-2.9-1.6c-1.2-.1-2.4.7-3 .7s-1.6-.7-2.6-.7a3.9 3.9 0 0 0-3.3 2c-1.4 2.4-.4 6 1 8 .7 1 1.4 2 2.5 2s1.4-.7 2.6-.7 1.5.7 2.6.7 1.8-1 2.4-2a8.6 8.6 0 0 0 1.1-2.3 3.4 3.4 0 0 1-2.1-3.1zM13.6 6.6a3.4 3.4 0 0 0 .8-2.5 3.5 3.5 0 0 0-2.3 1.2 3.2 3.2 0 0 0-.8 2.4 2.9 2.9 0 0 0 2.3-1.1z" fill="currentColor" stroke="none" />,
  windows: <path d="M4 5.6l6.6-.9v6.4H4zM11.4 4.6L20 3.4v7.7h-8.6zM4 11.9h6.6v6.4L4 17.4zM11.4 11.9H20v7.7l-8.6-1.2z" fill="currentColor" stroke="none" />,
  linux: <><path d="M12 3.5c-2 0-3 1.7-3 3.8 0 1.4-.4 2.3-1.3 3.6C6.5 12.6 5.5 14.4 6 16.6" /><path d="M12 3.5c2 0 3 1.7 3 3.8 0 1.4.4 2.3 1.3 3.6 1.2 1.7 2.2 3.5 1.7 5.7" /><path d="M7 18.5c1.5 1.3 3 2 5 2s3.5-.7 5-2" /><circle cx="10.6" cy="8" r=".6" fill="currentColor" /><circle cx="13.4" cy="8" r=".6" fill="currentColor" /></>,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 17.5h2" /></>,
  cloud: <path d="M7.5 18.5a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17.6 9.6a4.5 4.5 0 0 1-.6 8.9z" />,
  other: <><rect x="4.5" y="5" width="15" height="10.5" rx="1.5" /><path d="M2.5 19h19" /></>,
};
export function OsGlyph({ os, className = "size-3.5" }: { os: DeviceOs; className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>{OS_PATHS[os]}</svg>;
}
/** Several helpers working together (the card's lead icon). */
export function HelpersGlyph({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <circle cx="12" cy="5.5" r="2.2" /><circle cx="5.5" cy="17.5" r="2.2" /><circle cx="18.5" cy="17.5" r="2.2" />
      <path d="M12 7.7v3.3M12 11l-5 4.6M12 11l5 4.6" />
    </svg>
  );
}

export function DeviceChip({ node, held }: { node: string | null; held?: boolean }) {
  const t = useT("app.chat.swarm");
  const td = useT("app.chat.devices");
  const { nodes } = useSwarm();
  const os = deviceOs(node, nodes);
  // "Vixi cloud": the same words as the terminal card, the sidebar and the device picker (app.chat.devices).
  const name = node ? deviceName(node, nodes) : td("cloud");
  return (
    <span className={held ? "badge badge-accent sw-chip" : "badge sw-chip"} data-os={os} data-held={held || undefined} title={held ? `${name} · ${t("usingScreen")}` : name} data-testid="swarm-device">
      <OsGlyph os={os} className="size-3.5 shrink-0" />
      <span className="truncate" dir="auto">{name}</span>
      {held && <span className="dot sw-live" aria-label={t("usingScreen")} />}
    </span>
  );
}


/** Which named model option a helper runs on (Best / Fast); nothing for an unnamed one. Never a model id. */
export function TierChip({ tier }: { tier: string | null | undefined }) {
  const t = useT("app.chat.model");
  if (!isModelTier(tier)) return null;
  const name = t(`tier.${tier}`);
  return (
    <span className="badge sw-chip" data-tier={tier} title={t("helperTier", { tier: name })} data-testid="swarm-tier">
      <span className="truncate">{name}</span>
    </span>
  );
}
