// Copy added in code before its key exists in every dictionary (the dictionaries live with each app shell): the key when
// the loaded messages have it, else the English fallback formatted the same way (placeholders, plurals).
import type { Translator, Vars } from "./format";

export function tf(t: Translator, key: string, fallback: string, vars?: Vars): string {
  return t.has(key) ? t(key, vars) : t.format(fallback, vars);
}
