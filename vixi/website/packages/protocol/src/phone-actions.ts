/**
 * Phone actions and the Auto keys (docs/AUTO-MODE.md, "Phone actions"). The phone-side HNP verbs themselves (rebuild W10,
 * branch rebuild/w10-capacitor) are not on this line yet; when they land they MUST gate through this table and the existing
 * `AUTO_ACTIONS` / `shapeApprovalRequest` seam instead of a parallel permission system. No new key: a phone verb needs the
 * same key its desktop or cloud twin needs. A verb listed with [] is harmless and never needs a key; an unknown verb on a
 * phone needs `PHONE_UNKNOWN_KEYS` (fail closed: asks).
 */
import { AUTO_ACTIONS, type AutoAction, type AutoAllow, autoAllowed } from "./index";

export const PHONE_ACTION_KEYS: Readonly<Record<string, readonly AutoAction[]>> = {
  "phone.calendar.create": ["send_as_you"],
  "phone.calendar.delete": ["destructive"],
  "phone.contacts.create": ["send_as_you"],
  "phone.contacts.delete": ["destructive"],
  "phone.message.send": ["send_as_you"],
  "phone.call.start": ["send_as_you"],
  "phone.notification.dismiss": [],
  "phone.app.launch": [],
  "phone.app.install": ["install"],
  "phone.app.uninstall": ["install", "destructive"],
  "phone.pay": ["payments"],
  "phone.secret.type": ["passwords"],
  "file.put": ["uploads"],
  "file.get": [],
  "file.open": [],
  "file.delete": ["destructive"],
};
export const PHONE_UNKNOWN_KEYS: readonly AutoAction[] = ["send_as_you"];

/** Platforms whose OS lets Vixi act on the phone itself. iOS does not let an app control other apps. */
export function phoneActionsSupported(platform: string): boolean {
  return platform === "android";
}
export const PHONE_IOS_NOTE =
  "iPhone does not let any app control other apps, so Vixi can't act on this phone. It still works on your computer and in the cloud browser, and you can approve things from here.";

/** The keys a phone verb needs that are not allowed (empty = runs silently in Auto). */
export function phoneMissingKeys(allow: AutoAllow, verb: string): AutoAction[] {
  if (!verb.startsWith("phone.") && !verb.startsWith("file.")) return [];
  const need = PHONE_ACTION_KEYS[verb] ?? PHONE_UNKNOWN_KEYS;
  return need.filter((k) => AUTO_ACTIONS.includes(k) && !autoAllowed(allow, k));
}
