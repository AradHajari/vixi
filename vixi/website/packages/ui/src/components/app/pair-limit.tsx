"use client";
// The plan has room for one computer and one is paired: Upgrade, or Replace a computer the person no longer uses. With a
// code in hand (typed, scanned, ?pair=) Replace removes the old computer and approves the new one in the same step; from
// "Connect this computer" (the app pairs itself) it removes the old one and starts the connect again.
import { useState } from "react";
import { approvePairing, type Device } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { askConfirm } from "../../lib/confirm";
import { tf } from "../../lib/i18n/fallback";
import { useT } from "../i18n/provider";
import { Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { UpgradePrompt } from "./billing";
import { useDevices } from "./use-devices";

/** The person's paired computers that could make room (not control's own runtime devices). */
export const replaceableComputers = (devices: Device[] | null | undefined): Device[] =>
  (devices ?? []).filter((d) => d.platform === "node" && !d.platformHeld && !d.revokedAt);

export function PairLimitPrompt({ message, code, name, onDone, className }: {
  message: string;
  /** The computer asking to connect, when known: the prompt names it. */
  name?: string;
  /** The pending code: Replace approves it right after removing the old computer. */
  code?: string;
  /** After a replace: the new computer's name (with a code), or null (no code: the caller connects again). */
  onDone: (approvedName: string | null) => void;
  className?: string;
}) {
  const t = useT("app.devices.pairing");
  const { client, toast, devices: store, bumpConnections } = useApp();
  const old = replaceableComputers(useDevices().devices);
  const [busy, setBusy] = useState<string | null>(null);

  async function replace(d: Device) {
    const ok = await askConfirm({
      title: tf(t, "replaceTitle", "Replace {name}?", { name: d.name }),
      body: tf(t, "replaceBody", "{name} stops at once. Pair it again to use it.", { name: d.name }),
      confirmLabel: tf(t, "replace", "Replace {name}", { name: d.name }),
      danger: true,
    });
    if (!ok) return;
    setBusy(d.id);
    try {
      if (code) {
        const r = await approvePairing(client, code, { replace: d.id, confirmed: true });
        store.remove(d.id);
        if (r.status !== "approved") { if (r.status === "limit") toast(r.message, "error"); return; }
        toast(tf(t, "replaced", "{old} removed. {name} is connected.", { old: d.name, name: r.name }), "success");
        bumpConnections();
        onDone(r.name);
      } else {
        await client.revokeDevice(d.id);
        store.remove(d.id);
        toast(tf(t, "removed", "{name} removed", { name: d.name }), "success");
        onDone(null);
      }
      void store.refresh().catch(() => undefined);
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }

  return (
    <div className={cx("flex flex-col gap-2", className)} data-testid="pair-limit">
      {name && <p className="text-fs-13 font-medium text-text" data-testid="pair-limit-who">{tf(t, "limitWho", "{name} wants to connect. Your plan has room for {count, plural, one {# computer} other {# computers}}.", { name, count: 1 })}</p>}
      <UpgradePrompt feature="multipleComputers" message={message} />
      {old.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-testid="pair-replace">
          <span className="text-fs-13 text-muted">{tf(t, "replaceIntro", "Or replace a computer you no longer use:")}</span>
          {old.map((d) => (
            <button key={d.id} type="button" className="btn btn-secondary btn-sm" data-testid="pair-replace-option" disabled={busy !== null} onClick={() => void replace(d)}>
              {busy === d.id && <Spinner />}{tf(t, "replace", "Replace {name}", { name: d.name })}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
