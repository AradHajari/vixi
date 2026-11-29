"use client";
// Where a chat runs (the cloud, or a named paired computer with an online dot) and a live "running" mark. Rows show icons
// only (name in the tooltip); the chat header shows the name. Fed by control's session index + session.activity frames.
import { isRunActive, type Session } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { UiGlyph } from "./tool-icons";
import { useDeviceOnline } from "../use-devices";

/** The display name of a session's origin (the cloud's name is localized). */
export function originName(s: Pick<Session, "origin"> | undefined | null, t: (k: string) => string): string | null {
  const o = s?.origin;
  if (!o) return null;
  return o.kind === "cloud" ? t("cloud") : o.name || t("computer");
}

/** `removed`: the chat's computer was removed from the account (S4): its name reads "(removed)", with no online dot. */
export function OriginBadge({ session, compact = false, removed = false, className }: { session: Pick<Session, "origin" | "run_state">; compact?: boolean; removed?: boolean; className?: string }) {
  const t = useT("app.chat.origin");
  const o = session.origin;
  const running = isRunActive(session.run_state);
  const node = o?.kind === "node";
  const gone = node && removed;
  // The device store's word (live through device.presence); the row's own flag only until the store knows the device.
  const online = useDeviceOnline(node ? o?.deviceId : null, o?.online) !== false;
  if (!o && !running) return null;
  const name = originName(session, t);
  const label = [
    name ? (gone ? t("removedHint", { name }) : t("runsOn", { name })) : null,
    node && !gone ? (online ? t("online") : t("offline")) : null,
    running ? t("running") : null,
  ].filter(Boolean).join(" · ");
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1 text-faint-text", className)} title={label} aria-label={label} role="img" data-testid="origin-badge" data-origin={o?.kind} data-running={running || undefined} data-removed={gone || undefined}>
      {running && <span aria-hidden className="dot text-accent" style={{ animation: "vx-breathe 1.4s ease-in-out infinite" }} />}
      {o && (
        <span aria-hidden className="relative inline-flex">
          <UiGlyph name={node ? "laptop" : "cloud"} className={compact ? "size-3.5" : "size-4"} />
          {node && !gone && <span className={cx("absolute -bottom-0.5 -end-0.5 size-1.5 rounded-full ring-1 ring-bg", online ? "bg-success" : "bg-faint")} />}
        </span>
      )}
      {!compact && name && <span aria-hidden className="max-w-[12rem] truncate text-fs-12 max-[480px]:hidden">{gone ? t("removedName", { name }) : name}</span>}
    </span>
  );
}
