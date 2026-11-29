// Shared by the web harness, the desktop app and the mobile app.
import { withFallback, type Messages } from "@vixi/ui/lib/i18n/format";
import { DEFAULT_LOCALE, type Locale } from "@vixi/ui/lib/i18n/config";
import { APP_SHARED_NAMESPACES } from "@vixi/ui/lib/i18n/app-namespaces";

// One lazy chunk per language for the app's own strings (`app.*`), plus the few shared namespaces taken out of the
// site dictionary by name (Rollup drops the rest of the 700 KB marketing file), so only what the app reads ships.
const own = import.meta.glob("../../app-assets/messages/app/*.json", { import: "default" });
// Vite needs static glob options, hence one line per namespace (keep in step with APP_SHARED_NAMESPACES).
const shared: Record<(typeof APP_SHARED_NAMESPACES)[number], Record<string, () => Promise<unknown>>> = {
  common: import.meta.glob("../../app-assets/messages/*.json", { import: "common" }),
  brandMark: import.meta.glob("../../app-assets/messages/*.json", { import: "brandMark" }),
  auth: import.meta.glob("../../app-assets/messages/*.json", { import: "auth" }),
  copy: import.meta.glob("../../app-assets/messages/*.json", { import: "copy" }),
  plans: import.meta.glob("../../app-assets/messages/*.json", { import: "plans" }),
  browserSetup: import.meta.glob("../../app-assets/messages/*.json", { import: "browserSetup" }),
  brand: import.meta.glob("../../app-assets/messages/*.json", { import: "brand" }),
};
const loadOne = async (l: Locale): Promise<Messages> => {
  const out: Record<string, unknown> = {};
  for (const ns of APP_SHARED_NAMESPACES) out[ns] = await shared[ns][`../../app-assets/messages/${l}.json`]!();
  return { ...out, ...((await own[`../../app-assets/messages/app/${l}.json`]!()) as Messages) } as Messages;
};

const cache = new Map<Locale, Promise<Messages>>();
export const loadMessages = (l: Locale): Promise<Messages> => {
  let p = cache.get(l);
  if (!p) {
    p = l === DEFAULT_LOCALE ? loadOne(l) : Promise.all([loadOne(DEFAULT_LOCALE), loadOne(l)]).then(([en, loc]) => withFallback(en, loc));
    cache.set(l, p);
  }
  return p;
};
