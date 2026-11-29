// S6 (owner PDF p7): the send button turns into Stop the moment a message is sent (a steer clears the text while Vixi works;
// a new turn starts streaming), right under the pointer. A second click (double-click, an impatient re-click) then stopped the
// long command. After any send the button keeps its send face, inert, for STOP_HOLD_MS. Plain timers, so it is unit-tested
// without a renderer; the Expo composer has the same helper (apps/mobile chat/stopHold.ts).

/** How long the send button stays inert (never Stop) after any send: a steer or a new turn both turn it into Stop. */
export const STOP_HOLD_MS = 1200;

export interface StopHold { hold(): void; dispose(): void }

/** `onChange(true)` at the first `hold()`, `onChange(false)` once `ms` passed since the last one. */
export function createStopHold(ms: number, onChange: (held: boolean) => void): StopHold {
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

/** Whether the composer button reads Stop: only while the run is active, nothing is typed to steer it, and no send was just made. */
export function showStopButton(o: { held: boolean; helper: boolean; helperActive: boolean; streaming: boolean; steering: boolean; typed: boolean }): boolean {
  if (o.held) return false;
  return o.helper ? o.helperActive && !o.typed : o.streaming && !o.steering;
}
