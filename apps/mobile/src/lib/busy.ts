// "Don't restructure the UI now": work in flight that a remount would destroy (a streaming answer, an upload).
// The appearance switch waits for this to be clear instead of tearing the screen down mid-run.
let n = 0;
export const isBusy = () => n > 0;
/** Marks work in flight; call the returned function exactly once when it ends (extra calls are ignored). */
export function beginBusy(): () => void {
  n++;
  let done = false;
  return () => { if (!done) { done = true; n = Math.max(0, n - 1); } };
}
