// Shared pacing for streamed assistant text (web, Mac, Capacitor, Expo). Pure functions only.
// Deltas often arrive as one burst (the model finished in under a second); the view glides them in at reading speed.

/** A reply that starts from empty glides in over at least this long (ms), however fast the model finished it. */
export const MIN_GLIDE_MS = 800;
/** Reading-speed floor of that glide for very short replies (chars/s): "OK." must not wait 0.8 s. */
export const MIN_GLIDE_CPS = 83;

/**
 * The most characters that may be visible `glideMs` after the first character of a reply that started from empty.
 * Fast models (Haiku) finish a short answer in a third of a second; without a floor the burst lands in 0.3 s, which
 * reads as "all at once". The cap is the larger of 83 chars/s and "the whole text in MIN_GLIDE_MS" and ends when
 * `glideMs` reaches MIN_GLIDE_MS (a long reply is never held back after the first 0.8 s).
 */
export function glideLimit(targetLength: number, glideMs: number): number {
  if (glideMs >= MIN_GLIDE_MS) return targetLength;
  const cps = Math.max(MIN_GLIDE_CPS, (targetLength * 1000) / MIN_GLIDE_MS);
  return Math.min(targetLength, 1 + (Math.max(glideMs, 0) / 1000) * cps);
}

/**
 * How many characters are visible after `dtMs` more animation. The rate grows with the backlog, so a burst spreads over
 * a few frames and the visible text never lags far behind:
 * streaming: 40 + 1.5·backlog + 8·max(0, backlog-800) chars/s; ended: max(300, 4·backlog) chars/s.
 * Never overshoots, advances at least one char, clamps dt to 100 ms. Returns a float; render
 * `snapToWord(text, Math.floor(result))`. `glideMs` (ms since the first character of a reply that started from empty;
 * omit for text that was already there) applies `glideLimit`, so a burst reply takes at least MIN_GLIDE_MS.
 */
export function revealStep(shown: number, targetLength: number, dtMs: number, ended: boolean, glideMs = Infinity): number {
  if (shown >= targetLength) return targetLength;
  const backlog = targetLength - shown;
  const dt = Math.min(Math.max(dtMs, 0), 100) / 1000; // a stalled tab must not dump everything in one frame
  if (dt === 0) return shown;
  const cps = ended ? Math.max(300, backlog * 4) : 40 + backlog * 1.5 + 8 * Math.max(0, backlog - 800);
  const next = Math.min(targetLength, shown + Math.max(cps * dt, 1));
  return Math.max(shown, Math.min(next, glideLimit(targetLength, glideMs)));
}

/** Extends a cut point to the end of the word it falls in (up to `max` chars), so words appear whole. */
export function snapToWord(text: string, n: number, max = 12): number {
  if (n <= 0) return 0;
  if (n >= text.length) return text.length;
  let i = n;
  while (i < text.length && i - n < max && !/\s/.test(text[i]!)) i++;
  return i;
}
