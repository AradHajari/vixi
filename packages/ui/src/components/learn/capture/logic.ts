// Pure logic for phone-as-camera (docs/education/CONTRACT.md §2.3, §7): the laptop sheet's live item list, the
// phone page's page strip and corner editing. No React, no DOM (unit tested in logic.test.ts).
import type { CaptureEvent, CaptureItem } from "@hermes/protocol";
import type { Point, Quad } from "@hermes/client/edu";

// ── laptop sheet ──────────────────────────────────────────────────────────────

export interface SheetState { items: CaptureItem[]; status: "open" | "closed" | "expired"; phoneDone: boolean }

/** Applies one `capture` event for this session (other sessions are ignored). Idempotent for repeated items. */
export function applyCaptureEvent(s: SheetState, sessionId: string, e: CaptureEvent | null | undefined): SheetState {
  if (!e || e.sessionId !== sessionId) return s;
  switch (e.type) {
    case "item": {
      if (!e.item || s.items.some((i) => i.id === e.item!.id)) return s;
      return { ...s, items: [...s.items, e.item].sort((a, b) => a.ord - b.ord || a.createdAt.localeCompare(b.createdAt)) };
    }
    case "deleted": return e.itemId ? { ...s, items: s.items.filter((i) => i.id !== e.itemId) } : s;
    case "done": return { ...s, phoneDone: true };
    case "closed": return { ...s, status: "closed" };
    default: return s;
  }
}

/** Merges a fetched item list (GET /capture/:id) with live ones, keeping order. */
export function mergeItems(a: CaptureItem[], b: CaptureItem[]): CaptureItem[] {
  const map = new Map<string, CaptureItem>();
  for (const i of [...a, ...b]) map.set(i.id, i);
  return [...map.values()].sort((x, y) => x.ord - y.ord || x.createdAt.localeCompare(y.createdAt));
}

/** 581_000 ms → "9:41"; never negative. */
export function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "https://app.tavix.dev/c/AbCdEf…" → "app.tavix.dev/c/AbCdEf…wXyZ" (readable to type, still unique-looking). */
export function shortLink(url: string): string {
  try {
    const u = new URL(url);
    const tok = u.pathname.replace(/^\/c\//, "");
    const t = tok.length > 14 ? `${tok.slice(0, 8)}…${tok.slice(-4)}` : tok;
    return `${u.host}/c/${t}`;
  } catch {
    return url;
  }
}

/** Primary button label: "Add 2 photos" / "Add 1 photo" / "Add" (custom labels get the count too). */
export function doneButtonLabel(label: string | undefined, n: number): string {
  const base = label ?? "Add";
  return n ? `${base} ${n} photo${n === 1 ? "" : "s"}` : base;
}

/** File name and mime for a captured blob ("edu/x.png" + image/png → "Photo 1.png"). */
export function photoFileName(index: number, mime: string): string {
  const ext = /png/.test(mime) ? "png" : /webp/.test(mime) ? "webp" : "jpg";
  return `Photo ${index + 1}.${ext}`;
}

// ── phone page strip ──────────────────────────────────────────────────────────

/** Moves item i by d (-1 left, +1 right); out of range is a no-op. */
export function move<T>(list: readonly T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

// ── corners ───────────────────────────────────────────────────────────────────

/** A default crop when nothing was detected: the frame inset by `inset` (fraction). */
export function defaultQuad(w: number, h: number, inset = 0.06): Quad {
  const x0 = w * inset, y0 = h * inset, x1 = w * (1 - inset), y1 = h * (1 - inset);
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** Scales a quad between coordinate spaces (e.g. detection frame → photo, photo → on-screen preview). */
export function scaleQuad(q: Quad, sx: number, sy = sx): Quad {
  return q.map((p) => ({ x: p.x * sx, y: p.y * sy })) as Quad;
}

/** Index of the corner within `radius` of p (nearest), or -1. */
export function hitCorner(q: Quad, p: Point, radius: number): number {
  let best = -1, bd = radius * radius;
  q.forEach((c, i) => {
    const d = (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
    if (d <= bd) { bd = d; best = i; }
  });
  return best;
}

/** Moves one corner, clamped to the image. */
export function moveCorner(q: Quad, i: number, p: Point, w: number, h: number): Quad {
  const out = q.map((c) => ({ ...c })) as Quad;
  out[i] = { x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) };
  return out;
}

/** True when the quad is a usable crop: convex, not self-intersecting, at least `minFrac` of the image. */
export function quadUsable(q: Quad, w: number, h: number, minFrac = 0.04): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i]!, b = q[(i + 1) % 4]!, c = q[(i + 2) % 4]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) return false;
    const s = Math.sign(cross);
    if (sign && s !== sign) return false;
    sign = s;
  }
  let area = 0;
  for (let i = 0; i < 4; i++) { const a = q[i]!, b = q[(i + 1) % 4]!; area += a.x * b.y - b.x * a.y; }
  return Math.abs(area) / 2 >= minFrac * w * h;
}

/** Quad corners as an SVG polygon `points` attribute. */
export const quadPoints = (q: Quad) => q.map((p) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`).join(" ");

/** Fits (w, h) into a box of maxSide on the longest side. */
export function fit(w: number, h: number, maxSide: number): { w: number; h: number; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

/** Phone-page copy for a session state or an API error code. */
export function phoneStateCopy(kind: "expired" | "closed" | "invalid" | "full"): { title: string; body: string } {
  switch (kind) {
    case "expired": return { title: "This link expired", body: "Capture links last 10 minutes. Show a new QR code on your laptop and scan it again." };
    case "closed": return { title: "Session ended", body: "The capture session was closed on your laptop. Show a new QR code there to take more photos." };
    case "full": return { title: "That's the limit", body: "A session holds up to 30 photos. Send these, then start a new one on your laptop." };
    default: return { title: "This link doesn't work", body: "It may be mistyped or already used. Show a new QR code on your laptop and scan it with your camera." };
  }
}
