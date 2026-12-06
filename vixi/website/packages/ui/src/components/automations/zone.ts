import { fmtDateTime } from "../calendar/dates";

/** The automation's own zone when it differs from this device's (the trigger sentence reads in that zone), else null. */
export function otherZone(tz: string | null | undefined, device?: string): string | null {
  if (!tz) return null;
  try { return (device ?? Intl.DateTimeFormat().resolvedOptions().timeZone) === tz ? null : tz; } catch { return null; }
}
/** "Tue, Nov 10, 8:15 AM EST" in `zone`: same shape as fmtDateTime plus the zone name, so a time shown in another zone says which. */
export function fmtDateTimeIn(at: number, zone: string, locale?: string): string {
  try { return new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" }).format(at); }
  catch { return fmtDateTime(at, locale); }
}

