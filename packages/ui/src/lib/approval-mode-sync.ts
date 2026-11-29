// The chat's Ask / Smart / Auto control (QA-003): a pick shows at once and never flips back on its own. One sequencer
// orders the server's answers: the initial load and every pick's PUT can land in any order.
//
// * A pick shows immediately (optimistic) and bumps `seq`; only the answer to the latest pick is shown.
// * The load that was in flight when the person picked is ignored (it describes the state before the pick).
// * An older pick's answer still counts as confirmed (the server did apply it), but never shows over a newer pick.
// * A failed pick goes back to the latest confirmed state, only while it is still the latest pick.
// * `reset()` (another chat) drops every answer still in flight.

export interface ModeSyncView<S> { state: S | null; busy: boolean }

export class ModeSync<S> {
  private seq = 0;
  private confirmedSeq = 0;
  private confirmed: S | null = null;
  private shown: S | null = null;
  private busy = false;
  /** The latest pick failed and the last confirmed state shows. */
  private latestFailed = false;

  constructor(private readonly emit: (v: ModeSyncView<S>) => void) {}

  private show(state: S | null, busy: boolean) {
    this.shown = state;
    this.busy = busy;
    this.emit({ state, busy });
  }

  /** The state on screen now (the latest pick, or the last confirmed state). */
  get current(): S | null { return this.shown; }

  /** Another chat: forget everything; answers still in flight are dropped. `seed` is the last known state of that chat
   *  (shown at once, so a chat switch never flashes the default; the next load corrects it). */
  reset(seed: S | null = null): void {
    this.seq += 1;
    this.confirmedSeq = this.seq;
    this.confirmed = seed;
    this.latestFailed = false;
    this.show(seed, false);
  }

  /** Load the server state (also the refresh: focus, another device's change; a pick made meanwhile wins). Returns false when it was dropped (a pick or a reset came first, or it failed). */
  async load(get: () => Promise<S>): Promise<boolean> {
    const my = this.seq;
    let s: S;
    try { s = await get(); } catch { return false; }
    if (my < this.confirmedSeq || (my !== this.seq && this.confirmed !== null)) return false;   // a reset, or newer news
    this.confirmed = s;
    this.confirmedSeq = my;
    if (my !== this.seq) return false;   // a pick is in flight: kept only as the state to go back to if it fails
    this.show(s, this.busy);
    return true;
  }

  /** A pick: `optimistic` shows now, `put` saves it. Resolves with the error when the latest pick failed (to tell the
   *  person), else null. */
  async pick(optimistic: S, put: () => Promise<S>): Promise<unknown> {
    const my = ++this.seq;
    this.latestFailed = false;
    this.show(optimistic, true);
    try {
      const s = await put();
      if (my > this.confirmedSeq) { this.confirmed = s; this.confirmedSeq = my; }
      if (my === this.seq) this.show(s, false);
      // The latest pick already failed and went back: this older pick did land, so it is the state now.
      else if (this.latestFailed && my === this.confirmedSeq) this.show(s, false);
      return null;
    } catch (e) {
      if (my !== this.seq) return null;   // a newer pick decides what shows
      this.latestFailed = true;
      this.show(this.confirmed, false);
      return e;
    }
  }
}
