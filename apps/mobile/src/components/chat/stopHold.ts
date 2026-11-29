// S6 (owner PDF p7): the send circle turns into Stop the moment a message is sent (a steer clears the text while Vixi
// works; a new turn starts streaming), right under the finger. A second tap (double tap, an impatient re-tap) then stopped
// the long command. After any send the circle keeps its send face, inert, for STOP_HOLD_MS (the web composer does the
// same: packages/ui chat/composer.tsx). Plain timers, so it is tested without a renderer.
import { useEffect, useRef, useState } from "react";

export const STOP_HOLD_MS = 1200;

export interface StopHold { hold(): void; dispose(): void }

/** `onChange(true)` at each `hold()`, `onChange(false)` once `ms` passed since the last one. */
export function stopHold(ms: number, onChange: (held: boolean) => void): StopHold {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    hold() {
      if (timer) clearTimeout(timer);
      else onChange(true);
      timer = setTimeout(() => { timer = null; onChange(false); }, ms);
    },
    dispose() { if (timer) clearTimeout(timer); timer = null; },
  };
}

/** The send button's mode: Stop only while Vixi works, nothing is typed, and no send happened a moment ago. */
export const sendMode = (streaming: boolean, steering: boolean, held: boolean): "send" | "stop" => (streaming && !steering && !held ? "stop" : "send");

/** [held, hold]: call `hold()` right after a send. */
export function useStopHold(ms = STOP_HOLD_MS): [boolean, () => void] {
  const [held, setHeld] = useState(false);
  const gate = useRef<StopHold | null>(null);
  useEffect(() => { const g = stopHold(ms, setHeld); gate.current = g; return () => { g.dispose(); gate.current = null; }; }, [ms]);
  return [held, () => gate.current?.hold()];
}
