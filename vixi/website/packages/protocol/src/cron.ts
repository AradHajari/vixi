// Cron expressions and time zones, validated where people type them (teammate schedules, workflow triggers): "nope" used to be
// accepted and then failed when the scheduler tried to use it.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
// [min, max, names]
const FIELDS: Array<[number, number, string[]]> = [[0, 59, []], [0, 23, []], [1, 31, []], [1, 12, MONTHS], [0, 7, DAYS]];

function value(v: string, lo: number, hi: number, names: string[], offset: number): number | null {
  if (/^\d+$/.test(v)) { const n = Number(v); return n >= lo && n <= hi ? n : null; }
  const i = names.indexOf(v.toLowerCase());
  return i >= 0 ? i + offset : null;
}

function fieldOk(f: string, [lo, hi, names]: [number, number, string[]]): boolean {
  const offset = names === MONTHS ? 1 : 0;
  return f.split(",").every((part) => {
    const [range, step, ...rest] = part.split("/");
    if (rest.length || range === "") return false;
    if (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1)) return false;
    if (range === "*") return true;
    const [a, b, ...more] = range!.split("-");
    if (more.length || a === undefined) return false;
    const x = value(a, lo, hi, names, offset);
    if (x === null) return false;
    if (b === undefined) return true;
    const y = value(b, lo, hi, names, offset);
    return y !== null && y >= x;
  });
}

/** A standard 5-field cron (minute hour day-of-month month day-of-week), with lists, ranges, steps and month/day names. */
export function isValidCron(expr: string): boolean {
  if (typeof expr !== "string" || expr.length > 100) return false;
  const f = expr.trim().split(/\s+/);
  return f.length === 5 && f.every((x, i) => fieldOk(x, FIELDS[i]!));
}

/** An IANA time zone name the runtime knows ("America/Toronto", "UTC"). */
export function isValidTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}
