"use client";
// A side sheet on desktop (slides in from the end edge) and a bottom sheet on phones (slides up, drag the grip down to
// close). Esc / Back close it; focus moves in on open and back to where it was on close. Transform + opacity only.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackClose } from "../../lib/back-stack";
import { Icon } from "../app/icons";

const EXIT_MS = 200; // --t-2: the sheet stays mounted while it leaves

export function Sheet({ open, onClose, label, closeLabel, children, footer, header, actions, testid, flush, tall }: {
  open: boolean; onClose: () => void; label: string; closeLabel: string; children: ReactNode; footer?: ReactNode;
  /** Title area. Without one the sheet has no header row (the content brings its own); Close is still there for the keyboard. */
  header?: ReactNode;
  /** Icon buttons before Close. */
  actions?: ReactNode;
  testid?: string;
  /** The content owns its padding and scrolling. */
  flush?: boolean;
  /** Phones: always the full sheet height instead of the height of the content. */
  tall?: boolean;
}) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const dragY = useRef<{ y0: number; dy: number; id: number } | null>(null);
  useBackClose(open, onClose);
  useEffect(() => {
    if (open) {
      back.current = document.activeElement as HTMLElement | null;
      setMounted(true);
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(r);
    }
    setShown(false);
    const t = setTimeout(() => { setMounted(false); back.current?.focus?.({ preventScroll: true }); }, EXIT_MS);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!shown) return;
    const first = panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current;
    first?.focus({ preventScroll: true });
  }, [shown]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); onClose(); }
      if (e.key === "Tab" && panel.current) {
        const f = Array.from(panel.current.querySelectorAll<HTMLElement>("button,input,select,textarea,a[href],[tabindex]:not([tabindex='-1'])")).filter((x) => !x.hasAttribute("disabled") && x.offsetParent !== null);
        if (!f.length) return;
        const a = f[0]!, z = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose]);
  if (!mounted) return null;
  const close = <button type="button" className={header ? "icon-btn" : "icon-btn cal-sheet-x"} onClick={onClose} aria-label={closeLabel} title={closeLabel}><Icon name="x" className="size-[18px]" /></button>;
  return (
    <div className="cal-sheet-root" data-shown={shown || undefined} data-testid={testid}>
      <div className="cal-sheet-scrim" onClick={onClose} aria-hidden />
      <div
        ref={panel} className="cal-sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} data-flush={flush || undefined} data-tall={tall || undefined}
        onPointerDown={(e) => { if ((e.target as HTMLElement).closest(".cal-sheet-grip")) { dragY.current = { y0: e.clientY, dy: 0, id: e.pointerId }; (e.target as HTMLElement).setPointerCapture(e.pointerId); } }}
        onPointerMove={(e) => { const d = dragY.current; if (!d || d.id !== e.pointerId) return; d.dy = Math.max(0, e.clientY - d.y0); panel.current!.style.transform = `translate3d(0, ${d.dy}px, 0)`; }}
        onPointerUp={() => { const d = dragY.current; dragY.current = null; if (!d) return; panel.current!.style.transform = ""; if (d.dy > 90) onClose(); }}
      >
        <span className="cal-sheet-grip" aria-hidden />
        {header ? (
          <div className="cal-sheet-head">
            <div className="cal-sheet-title">{header}</div>
            {actions}
            {close}
          </div>
        ) : close}
        <div className="cal-sheet-body">{children}</div>
        {footer && <div className="cal-sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}
