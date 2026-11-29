// A double-click on the drawer's Create button: the first click closes the drawer, the second lands on whatever is under
// it (the grid) and would start a new "Untitled" event. After the drawer closes, grid-originated creates are ignored for a
// moment (longer than any double-click interval).
export const SHEET_CLOSE_GRACE_MS = 600;

export function createCloseGuard(grace = SHEET_CLOSE_GRACE_MS, clock: () => number = Date.now) {
  let closedAt = -Infinity;
  return {
    /** Call whenever the drawer closes (save, cancel, delete). */
    closed: () => { closedAt = clock(); },
    /** True while a click that fell through from the closing drawer should be ignored. */
    blocked: () => clock() - closedAt < grace,
  };
}
