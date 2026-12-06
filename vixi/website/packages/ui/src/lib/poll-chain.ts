// A poll that never overlaps itself: the next tick is scheduled only after the previous one settled, and stopping it
// also silences a tick still in flight (a slow check that resolves after the dialog closed does nothing).

/**
 * Runs `tick` every `ms` (first run after `ms`). `tick` returns true to finish; it gets `stopped()` to check after each
 * await. Returns the stop function (for an effect's cleanup). A throwing tick keeps polling.
 */
export function pollChain(tick: (stopped: () => boolean) => Promise<boolean | void>, ms: number): () => void {
  let stop = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopped = () => stop;
  const run = async () => {
    timer = null;
    if (stop) return;
    let done = false;
    try { done = (await tick(stopped)) === true; } catch { /* keep polling */ }
    if (done) stop = true;
    else if (!stop) timer = setTimeout(run, ms);
  };
  timer = setTimeout(run, ms);
  return () => { stop = true; if (timer) clearTimeout(timer); timer = null; };
}
