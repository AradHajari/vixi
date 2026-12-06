// "Replaced" browser connections. Every re-install of the browser extension pairs a brand-new browser device, so an
// account that re-installed Chrome a few times lists "Chrome on Mac", "Chrome on Mac 2" ... and only the newest can ever
// come online again. Nothing here removes or revokes anything (the owner's rule: never delete a connection on its own):
// it only says which offline ones a newer one has taken over, so a client can fold them away under the active one, and
// control sends the answer as `Device.replacedBy` (computed per request, never stored).

/** What the rule needs from a device row (control's `Device` and the DB row both fit). */
export interface ReplaceableDevice {
  id: string; name: string; platform: string; os?: string | null; createdAt: string | Date; revokedAt?: string | Date | null;
}

/** "Chrome on Mac 3" -> "chrome on mac": the name without the " N" suffix control adds to keep names apart. */
export const deviceBaseName = (name: string): string => name.trim().replace(/\s+\d{1,3}$/, "").trim().toLowerCase();

const at = (v: string | Date) => (v instanceof Date ? v.getTime() : Date.parse(v) || 0);

/**
 * device id -> id of the newer browser device that replaced it. A browser device is replaced when it is offline and a
 * newer browser device of the same account has the same os and the same base name (the newest such one wins). Signed-out
 * devices neither get replaced nor replace. `online` says whether a device has a live link (unknown counts as online, so
 * a client without presence never hides anything).
 */
export function replacedBy(devices: readonly ReplaceableDevice[], online: (id: string) => boolean | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const live = devices.filter((d) => d.platform === "browser" && !d.revokedAt);
  for (const d of live) {
    if (online(d.id) !== false) continue;
    const base = deviceBaseName(d.name);
    let newest: ReplaceableDevice | null = null;
    for (const o of live) {
      if (o.id === d.id || (o.os ?? null) !== (d.os ?? null) || deviceBaseName(o.name) !== base || at(o.createdAt) <= at(d.createdAt)) continue;
      if (!newest || at(o.createdAt) > at(newest.createdAt)) newest = o;
    }
    if (newest) out.set(d.id, newest.id);
  }
  return out;
}
