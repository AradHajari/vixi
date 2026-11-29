// "Shown only once it has lasted": a state that ends in a blink never flashes on screen (context UX-3, "Summarizing
// earlier messages…" is held 400 ms, same as web). The gate is plain timers so it can be tested without a renderer.
import { useEffect, useRef, useState } from "react";

export interface HeldGate { set(on: boolean): void; dispose(): void }

/** Calls `onChange(true)` once `set(true)` has lasted `ms`; `set(false)` cancels a pending show or hides at once. */
export function heldGate(ms: number, onChange: (held: boolean) => void): HeldGate {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  return {
    set(on) {
      if (!on) { cancel(); if (held) { held = false; onChange(false); } return; }
      if (held || timer) return;
      timer = setTimeout(() => { timer = null; held = true; onChange(true); }, ms);
    },
    dispose: cancel,
  };
}

/** True once `on` has held for `ms`. */
export function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  const gate = useRef<HeldGate | null>(null);
  useEffect(() => {
    const g = heldGate(ms, setHeld);
    gate.current = g;
    return () => { g.dispose(); gate.current = null; };
  }, [ms]);
  useEffect(() => { gate.current?.set(on); if (!on) setHeld(false); }, [on]);
  return on && held;
}
