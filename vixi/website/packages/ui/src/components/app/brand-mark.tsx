"use client";
// Real brand marks for app tiles (Connections, the AI subscription cards). The data is two chunks of its own (one colour
// marks ~100 KB, full colour logos ~37 KB): fetched together the first time a tile asks, then kept. A tile stays empty
// for that moment and the mark fades in.
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import type { BrandMarkData } from "./brand-marks";
import type { BrandLogoData, LogoNode } from "./brand-logos";

/** What a tile draws for a brand: a full colour logo, or a one colour mark. */
export type Brand = BrandLogoData | BrandMarkData;
type Data = { marks: Record<string, BrandMarkData>; of: Record<string, string>; logos: Record<string, BrandLogoData>; logoOf: Record<string, string> };
let data: Data | null = null;
let started = false;
const subs = new Set<() => void>();
function start() {
  if (started) return;
  started = true;
  // A failed fetch (offline) is not an error to show: tiles fall back to their plain icon.
  const marks = import("./brand-marks").then((m) => ({ marks: m.BRAND_MARKS, of: m.BRAND_OF }), () => ({ marks: {}, of: {} }));
  const logos = import("./brand-logos").then((m) => ({ logos: m.BRAND_LOGOS, logoOf: m.LOGO_OF }), () => ({ logos: {}, logoOf: {} }));
  void Promise.all([marks, logos]).then(([m, l]) => { data = { ...m, ...l }; for (const f of subs) f(); });
}
const subscribe = (f: () => void) => { subs.add(f); start(); return () => { subs.delete(f); }; };
const current = () => data;
const onServer = () => null;

/** The logo or mark for the first of `ids` that has one (a full colour logo before a one colour mark). `undefined`
 *  while the data loads, `null` when none of them has one. */
export function useBrandMark(...ids: (string | undefined)[]): Brand | null | undefined {
  const d = useSyncExternalStore(subscribe, current, onServer);
  if (!d) return undefined;
  for (const id of ids) {
    const m = id ? d.logos[d.logoOf[id] ?? id] ?? d.marks[d.of[id] ?? id] : undefined;
    if (m) return m;
  }
  return null;
}

/** True when the tile must stay light on the dark theme: the logo has dark parts of its own. */
export const needsPlate = (b: Brand | null | undefined) => !!b && "nodes" in b && !!b.plate;

// The only elements a logo may be built from (the generator and brand-marks.test.ts hold the same list).
const LOGO_TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "g", "defs", "linearGradient", "radialGradient", "stop", "mask", "filter", "feGaussianBlur"]);
function logoNode([tag, attrs, kids]: LogoNode, key: number): ReactElement | null {
  return LOGO_TAGS.has(tag) ? createElement(tag, { key, ...attrs }, kids?.map(logoNode)) : null;
}

/** A logo in its own colours, or a mark in the brand's colour (marks that are black or white in the brand's own use
 *  follow the text colour). */
export function BrandMark({ mark }: { mark: Brand }) {
  if ("nodes" in mark) {
    return (
      <svg viewBox={mark.vb} focusable="false" className="cn-logo vx-fade" data-wide={mark.wide ? "" : undefined} data-full={mark.full ? "" : undefined}>
        {mark.nodes.map(logoNode)}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" focusable="false" className="cn-mark vx-fade" data-mono={mark.mono ? "" : undefined} data-wide={mark.wide ? "" : undefined} style={{ ["--brand" as string]: `#${mark.hex}` }}>
      <path d={mark.d} fill="currentColor" />
    </svg>
  );
}
