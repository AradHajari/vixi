/**
 * Hybrid logical clock. Encoded so that string order is causal order:
 * `<wall ms, 15 digits>-<counter, 6 digits>-<deviceId>`. Any language can parse and compare it.
 */
export interface HlcState {
  readonly wall: number;
  readonly counter: number;
}

const WALL_DIGITS = 15;
const COUNTER_DIGITS = 6;
const MAX_COUNTER = 10 ** COUNTER_DIGITS - 1;

export const encodeHlc = (state: HlcState, deviceId: string): string =>
  `${String(state.wall).padStart(WALL_DIGITS, "0")}-${String(state.counter).padStart(COUNTER_DIGITS, "0")}-${deviceId}`;

export interface ParsedHlc extends HlcState {
  readonly deviceId: string;
}

export const parseHlc = (hlc: string): ParsedHlc => {
  const wall = Number(hlc.slice(0, WALL_DIGITS));
  const counter = Number(hlc.slice(WALL_DIGITS + 1, WALL_DIGITS + 1 + COUNTER_DIGITS));
  const deviceId = hlc.slice(WALL_DIGITS + COUNTER_DIGITS + 2);
  if (!Number.isFinite(wall) || !Number.isFinite(counter) || deviceId === "") {
    throw new Error(`Malformed HLC: ${hlc}`);
  }
  return { wall, counter, deviceId };
};

export const hlcWall = (hlc: string): number => Number(hlc.slice(0, WALL_DIGITS));

/** Next local timestamp: never behind the wall clock, never behind anything seen. */
export const tickHlc = (previous: HlcState, now: number): HlcState => {
  if (now > previous.wall) return { wall: now, counter: 0 };
  if (previous.counter >= MAX_COUNTER) return { wall: previous.wall + 1, counter: 0 };
  return { wall: previous.wall, counter: previous.counter + 1 };
};

/** Folds a remote timestamp in so later local ticks sort after it. */
export const receiveHlc = (previous: HlcState, remote: HlcState, now: number): HlcState => {
  const wall = Math.max(previous.wall, remote.wall, now);
  if (wall === previous.wall && wall === remote.wall) {
    return { wall, counter: Math.max(previous.counter, remote.counter) + 1 };
  }
  if (wall === previous.wall) return { wall, counter: previous.counter + 1 };
  if (wall === remote.wall) return { wall, counter: remote.counter + 1 };
  return { wall, counter: 0 };
};
