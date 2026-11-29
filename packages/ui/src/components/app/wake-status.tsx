"use client";
// One quiet row while Vixi is not running yet (QA-007). The wake itself starts at sign-in / app open (app-root's instance
// gate, independent of the welcome); this row only makes it visible wherever the chat column is: above the composer, and
// on the first-run welcome, which hides the composer.
import { installSharedClock } from "../../lib/shared-clock";
import { useT } from "../i18n/provider";
import { useApp } from "./app-root";
import { Vixi } from "../brand/mascot";
installSharedClock();   // one page clock for every endless working animation (lib/shared-clock.ts)

/**
 * `typing`: the composer is right below, so it says "you can start typing". `reserve`: keep the row's height once Vixi
 * runs, where the composer is not pinned to the bottom (a new chat's centred group): the input and the starters must not
 * jump under the pointer when the row goes away.
 */
export function WakeStatus({ typing = false, reserve = false }: { typing?: boolean; reserve?: boolean }) {
  const { instance, wakeError, retryWake } = useApp();
  return <WakeRow running={instance.status === "running"} queue={instance.queue ?? null} wakeError={wakeError} retryWake={retryWake} typing={typing} reserve={reserve} />;
}

export function WakeRow({ running, queue, wakeError, retryWake, typing, reserve }: {
  running: boolean; queue: { position: number } | null; wakeError: string | null; retryWake: () => unknown; typing: boolean; reserve: boolean;
}) {
  const t = useT("app.nav.gate");
  if (running) return reserve ? <div aria-hidden data-testid="waking-space" className="mx-auto mb-1.5 h-8" /> : null;
  if (wakeError) {
    return (
      <div role="status" data-testid="wake-error" className="banner banner-warn vx-fade mx-auto mb-2 w-full max-w-[var(--col)] text-start">
        <span className="dot" aria-hidden />
        <span className="banner-text">{wakeError} <span className="text-muted">{t("keepTrying")}</span></span>
        <button type="button" onClick={() => void retryWake()} className="btn btn-secondary btn-sm">{t("tryNow")}</button>
      </div>
    );
  }
  const queued = !!queue;
  const text = queue
    ? `${t("queuedTitle")} · ${t("position", { ahead: Math.max(0, queue.position - 1) })}`
    : typing ? t("wakingInline") : t("wakingTitle");
  return (
    <div role="status" aria-live="polite" data-testid="waking-inline" className="vx-fade mx-auto mb-1.5 flex h-8 max-w-[var(--col)] items-center justify-center gap-2 text-fs-13">
      <Vixi state={queued ? "sleep" : "working"} size={20} enter={false} />
      <span className="vx-sheen truncate">{text}</span>
    </div>
  );
}
