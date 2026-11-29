// The chat on screen right now (pure; no React Native imports). Two readers: the foreground notification handler
// (a chat you are looking at stays quiet) and the realtime socket's presence frame (`viewing`, so the server skips
// the push for that chat altogether).
let current: string | null = null;
const listeners = new Set<(id: string | null) => void>();

export const viewingSession = () => current;
export function setViewingSession(id: string | null) {
  if (id === current) return;
  current = id;
  listeners.forEach((l) => l(id));
}
/** Clears it only when `id` is still the one on screen (a screen that lost focus after another one took over). */
export function clearViewingSession(id: string) { if (current === id) setViewingSession(null); }
export function onViewingChange(l: (id: string | null) => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** The presence frame body (Contract D): `viewing` only counts while the app is in front. */
export function presenceBody(foreground: boolean): { foreground: boolean; viewing: string | null } {
  return { foreground, viewing: foreground ? current : null };
}
