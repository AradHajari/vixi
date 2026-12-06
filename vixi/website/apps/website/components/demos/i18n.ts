/**
 * Demos in the visitor's language. Every scene / scenario is a factory of a root translator, built once per locale:
 *
 *   export const emailB = localized((t): ScenarioScene => {
 *     const s = t.sub("demos.scenarios.email.b");          // this scenario's strings
 *     const prompt = scenarioMeta("email.b", t).prompt;    // the request, from demos.meta
 *     const S = sendAt(prompt);                            // timings follow the translated text length
 *     return { appLabel: s("appLabel"), chat: { … }, … };
 *   });
 *
 * Components call `useScenario(demo, key)` (or `resolveScene(entry, t)` with a translator they already have).
 * Strings live in messages/en.json under demos.* (docs/brand/I18N.md).
 */
import type { Translator } from "@vixi/ui/lib/i18n/format";

export type Localized<T> = ((t: Translator) => T) & { readonly localized: true };

/** Wraps a factory so it runs once per locale (scenes are pure data + render functions). */
export function localized<T>(factory: (t: Translator) => T): Localized<T> {
  const byLocale = new Map<string, T>();
  const f = ((t: Translator) => {
    let v = byLocale.get(t.locale);
    if (v === undefined) { v = factory(t); byLocale.set(t.locale, v); }
    return v;
  }) as Localized<T>;
  Object.defineProperty(f, "localized", { value: true });
  return f;
}

/** A registry entry: a localized factory, or (while a file is being converted) a plain value. */
export type MaybeLocalized<T> = T | Localized<T>;

export function resolveScene<T>(entry: MaybeLocalized<T>, t: Translator): T {
  return typeof entry === "function" && (entry as Localized<T>).localized ? (entry as Localized<T>)(t) : (entry as T);
}
