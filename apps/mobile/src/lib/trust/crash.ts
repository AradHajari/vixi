// A screen that failed to render (pure): the note the crash screen's Report sends with buildReport (report.ts), so it
// reaches POST /v1/feedback like any problem report. What broke first, then as many stack and component-stack frames
// as fit; URLs keep only their path (query strings can carry codes). Never chat text or tokens.
import { NOTE_MAX } from "./report";

const scrubUrls = (s: string) => s.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#)]*)[?#][^\s)]*/gi, "$1");
/** Stack frames: any query string or hash on a file or URL goes ("index.bundle?platform=ios&…:1:2" is "index.bundle:1:2"). */
const scrubFrames = (s: string) => s.replace(/(\S)[?#][^\s):]*/g, "$1");
const frames = (s: string | undefined, n: number) => scrubFrames(s ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, n);

export function crashNote(boundary: string, error: { message: string; stack?: string }, componentStack?: string, max = NOTE_MAX): string {
  const parts = [`Screen crashed (${boundary}): ${scrubUrls(error.message).slice(0, 400)}`];
  const stack = frames(error.stack, 14).filter((l, i) => !(i === 0 && l.includes(error.message.slice(0, 60))));
  const comp = frames(componentStack, 14);
  if (stack.length) parts.push("", "Stack:", ...stack);
  if (comp.length) parts.push("", "Component stack:", ...comp);
  let note = parts.join("\n");
  while (note.length > max && parts.length > 1) { parts.pop(); note = parts.join("\n"); }
  return note.slice(0, max);
}
