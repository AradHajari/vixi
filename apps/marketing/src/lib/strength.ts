// The rule of src/strength.ts in the Vixi Memory repository: every mention starts four clocks, which lose half their
// value every 1, 8, 64 and 512 days.
const HALF_LIVES = [1, 8, 64, 512];
const speeds = HALF_LIVES.map((days) => days ** -0.5);
const fastest = speeds.reduce((sum, speed) => sum + speed, 0);

const strength = (days: number) =>
  HALF_LIVES.reduce((sum, half, i) => sum + (speeds[i]! / fastest) * 2 ** (-days / half), 0);

/** How heavy a memory is on `day`, from 0 to 1, if it came up on the days in `mentions`. */
function weightOn(day: number, mentions: readonly number[]) {
  const total = mentions.reduce((sum, at) => (at <= day ? sum + strength(day - at) : sum), 0);
  return total / (total + 0.1);
}

export const YEAR = 365;

/** SVG paths for one year: x is the day, y runs from 0 (weight 1) to 100 (weight 0). */
export function strengthChart(mentions: readonly number[]) {
  const first = Math.min(...mentions);
  const points: string[] = [];
  for (let day = first; day <= YEAR; day += 0.5)
    points.push(`${day.toFixed(1)} ${(100 - weightOn(day, mentions) * 100).toFixed(2)}`);
  const line = points.join("L");
  const times = mentions.length === 1 ? "one mention" : `${mentions.length} mentions`;
  return {
    curve: `M${line}`,
    area: `M${first.toFixed(1)} 100L${line}L${YEAR} 100Z`,
    marks: mentions.map((day) => `M${day.toFixed(1)} 0V10`).join(""),
    sum: `After ${times}, its weight at the end of the year is ${weightOn(YEAR, mentions).toFixed(2)}.`,
  };
}
