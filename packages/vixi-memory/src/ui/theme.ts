import { useEffect, useState, type RefObject } from "react";

import type { MemoryMapPalette } from "./map/types.ts";

/** The palette clusters are colored from, by a hash of the cluster's id. */
const CLUSTER_TOKENS = [0, 1, 2, 3, 4, 5].map((index) => `--vm-prism-${index}`);

const FALLBACK = {
  light: { background: "#f2f2f5", foreground: "#0b0b10", muted: "#6e6e73", border: "#e6e6eb" },
  dark: { background: "#000000", foreground: "#f5f5f7", muted: "#a1a1aa", border: "#33333e" },
} as const;

const hex = (value: number) => value.toString(16).padStart(2, "0");

/**
 * Resolves the root's `--vm-*` tokens to opaque hex for WebGL. Any CSS color works (oklch,
 * color-mix, var chains): a hidden probe lets the browser compute it, then a 1×1 canvas paints it
 * over the resolved background so translucent tokens come out as the color the user sees.
 */
export function resolveMapPalette(root: Element, dark: boolean): MemoryMapPalette {
  const doc = root.ownerDocument;
  const view = doc.defaultView ?? window;
  const style = view.getComputedStyle(root);
  const fallback = dark ? FALLBACK.dark : FALLBACK.light;
  const probe = doc.createElement("span");
  probe.style.display = "none";
  root.appendChild(probe);
  const canvas = doc.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  const paint = (color: string, under: string): string => {
    probe.style.color = "";
    probe.style.color = color;
    if (probe.style.color === "" || context === null) return under;
    const computed = view.getComputedStyle(probe).color;
    context.globalCompositeOperation = "copy";
    context.fillStyle = under;
    context.fillRect(0, 0, 1, 1);
    context.globalCompositeOperation = "source-over";
    context.fillStyle = computed;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  };
  const token = (name: string) => style.getPropertyValue(name).trim();

  try {
    const background = paint(token("--vm-bg") || fallback.background, fallback.background);
    const resolve = (name: string, fallbackColor: string) =>
      paint(token(name) || fallbackColor, background);
    const foreground = resolve("--vm-fg", fallback.foreground);
    const muted = resolve("--vm-muted", fallback.muted);
    const accent = resolve("--vm-accent", foreground);
    return {
      background,
      foreground,
      muted,
      border: resolve("--vm-border", fallback.border),
      accent,
      danger: resolve("--vm-danger", "#e5484d"),
      clusters: CLUSTER_TOKENS.map((name) => resolve(name, accent)),
      dark,
    };
  } finally {
    probe.remove();
  }
}

const samePalette = (a: MemoryMapPalette | null, b: MemoryMapPalette) =>
  a !== null && JSON.stringify(a) === JSON.stringify(b);

/** Re-resolves when the theme prop, the page's theme attributes or the OS scheme change. */
export function useMapPalette(
  rootRef: RefObject<HTMLElement | null>,
  dark: boolean,
): MemoryMapPalette | null {
  const [palette, setPalette] = useState<MemoryMapPalette | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the host page's theme attributes and the OS color scheme
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    let frame = 0;
    const update = () => {
      const next = resolveMapPalette(root, dark);
      setPalette((previous) => (samePalette(previous, next) ? previous : next));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    const attributeFilter = ["class", "style", "data-theme"];
    const observer = new MutationObserver(schedule);
    observer.observe(root.ownerDocument.documentElement, { attributes: true, attributeFilter });
    observer.observe(root, { attributes: true, attributeFilter });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      media.removeEventListener("change", schedule);
    };
  }, [rootRef, dark]);
  return palette;
}
