"use client";
// HoldToApprove, web twin of apps/mobile/src/components/HoldToApprove.tsx: press and hold ~1 s (pointer, or Space/Enter
// on the keyboard). While held, the button fills from the leading edge; letting go early drains it and the button
// says "Hold to confirm"; a full hold draws a check. Used for destructive or outward card actions (merge, send, delete, cancel).
// Motion is transform + the ring's stroke; reduced motion keeps the timer and drops the motion. A screen reader's
// activation (a click with no pointer or key behind it) can't hold, so it confirms with two presses instead.
import { useEffect, useRef, useState } from "react";
import { useT } from "../../../i18n/provider";
import { Spinner, cx } from "../../../ui";
import { DrawnCheck } from "./icons";

export const HOLD_MS = 1000;
type Phase = "idle" | "holding" | "done" | "confirm" | "hint";

export function HoldToApprove({ label, describedBy, tone = "primary", disabled, busy, onConfirm, className, actionId }: {
  actionId?: string; label: string; describedBy?: string; tone?: "primary" | "danger"; disabled?: boolean; busy?: boolean; onConfirm: () => void; className?: string;
}) {
  const t = useT("app.chat.live");
  const [phase, setPhase] = useState<Phase>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fire = useRef(onConfirm);
  fire.current = onConfirm;
  const holding = useRef(false);
  const input = useRef(0);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const off = disabled || busy;
  const touch = () => { input.current = Date.now(); };
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const later = (ms: number, to: Phase) => { timer.current = setTimeout(() => { timer.current = null; setPhase(to); }, ms); };
  const confirmed = () => {
    setPhase("done");
    fire.current();
    // The check shows briefly; the card's waiting state (spinner) takes over from there.
    later(1200, "idle");
  };
  const start = () => {
    if (off || holding.current || phase === "done") return;
    clear();
    holding.current = true;
    setPhase("holding");
    timer.current = setTimeout(() => { holding.current = false; confirmed(); }, HOLD_MS);
  };
  const cancel = () => {
    if (!holding.current) return;
    holding.current = false;
    clear();
    // Let go too early: say what to do, then go back to the label.
    setPhase("hint");
    later(1600, "idle");
  };
  const shown = phase === "holding" ? "holding" : phase === "confirm" ? "confirm" : phase === "hint" ? "hint" : "label";
  const mark = busy ? "busy" : phase === "done" ? "done" : null;
  return (
    <button
      type="button"
      className={cx("btn lc-hold", tone === "danger" ? "btn-danger" : "btn-primary", className)}
      data-phase={phase}
      disabled={off}
      aria-label={phase === "confirm" ? t("pressAgain") : t("holdLabel", { label })}
      aria-describedby={describedBy}
      aria-busy={busy || undefined}
      data-testid="live-action" data-action-id={actionId} data-hold="true"
      onPointerDown={(e) => { touch(); if (e.button === 0) { e.currentTarget.setPointerCapture?.(e.pointerId); start(); } }}
      onPointerUp={() => { touch(); cancel(); }} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={(e) => { touch(); if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); start(); } }}
      onKeyUp={(e) => { touch(); if (e.key === " " || e.key === "Enter") { e.preventDefault(); cancel(); } }}
      onBlur={cancel}
      onClick={(e) => {
        e.preventDefault();
        // Assistive tech: the first press arms ("Press again to confirm"), a second one within 5 s confirms.
        if (off || e.detail !== 0 || Date.now() - input.current < 800) return;
        if (phase === "confirm") { clear(); confirmed(); return; }
        if (phase !== "idle" && phase !== "hint") return;
        clear();
        setPhase("confirm");
        later(5000, "idle");
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="lc-hold-fill" aria-hidden />
      {/* The mark (spinner while Vixi answers, a drawn check once confirmed) and every label share one cell, so the
          button keeps one width while its content changes. */}
      <span className="lc-hold-labels">
        <span data-on={mark === null && shown === "label" || undefined}>{label}</span>
        <span data-on={mark === null && shown === "holding" || undefined} aria-hidden>{t("keepHolding")}</span>
        <span data-on={mark === null && shown === "hint" || undefined} aria-hidden>{t("holdHint")}</span>
        {phase === "confirm" && <span data-on aria-hidden>{t("pressAgain")}</span>}
        <span data-on={mark !== null || undefined} aria-hidden>{mark === "busy" ? <Spinner className="size-4" label={t("waiting")} /> : mark === "done" ? <DrawnCheck className="size-4" /> : null}</span>
      </span>
    </button>
  );
}
