// Wraps one react-native export so its props are translated (used by patch.ts). Kept free of react-native imports so it
// is unit tested without a device.
import { createElement, type ComponentType } from "react";
import { tr } from "./index";

export type Props = Record<string, unknown>;
type ForwardRef = { render?: (p: Props, ref: unknown) => unknown };
export const trNode = (n: unknown): unknown => (typeof n === "string" ? tr(n) : Array.isArray(n) ? n.map(trNode) : n);
export const trProp = (v: unknown) => (typeof v === "string" ? tr(v) : v);

/**
 * Translates the props of one react-native export. Native: React 19 function components have no render() to wrap, so the
 * export is replaced with a thin wrapper (the module reads exports lazily, so every `import { Text } from "react-native"`
 * gets it). Web: react-native-web's exports can't be redefined (doing so threw at import and blanked the page in every
 * non-English browser), but its Text and TextInput are forwardRef objects, so their render function is wrapped in place.
 */
export function patchExport(rn: Record<string, unknown>, name: string, map: (p: Props) => Props): "export" | "render" | "none" {
  const Orig = rn[name] as ComponentType<Props> & ForwardRef;
  const T = (p: Props) => createElement(Orig, map(p));
  T.displayName = name;
  try {
    Object.defineProperty(rn, name, { configurable: true, enumerable: true, get: () => T });
    if (rn[name] === T) return "export";
  } catch { /* not configurable: react-native-web */ }
  if (Orig && typeof Orig.render === "function") {
    const render = Orig.render;
    Orig.render = (p, ref) => render(map(p), ref);
    return "render";
  }
  console.warn(`[i18n] can't translate ${name} on this platform`);
  return "none";
}

