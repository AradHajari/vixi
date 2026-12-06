// Which rendition of an image to ask for: the smallest cached width (FILE_IMAGE_WIDTHS) that still covers the box at the
// screen's pixel density, so a 160 px tile never downloads a 2048 px picture and a full-screen view is sharp.
// `<img srcset>` cannot carry the bearer token, so the app fetches the chosen width itself (file-data.ts) and this is the
// same selection a srcset/sizes pair would make.
import { FILE_IMAGE_WIDTHS } from "@hermes/protocol";

/** Longest side of the pictures actually stored: no point asking for more pixels than the original has. */
export function pickWidth(cssPx: number, dpr = 1, natural?: number, ladder: readonly number[] = FILE_IMAGE_WIDTHS): number {
  const want = Math.ceil(Math.max(1, cssPx) * Math.min(3, Math.max(1, dpr)));
  // 32 is the blur-up placeholder, never the picture itself.
  const steps = ladder.filter((w) => w > 32);
  let pick = steps.find((w) => w >= want) ?? steps[steps.length - 1]!;
  if (natural && natural > 0) {
    // An original smaller than the pick: the next step down that still covers it is as sharp as the file gets.
    const cover = steps.find((w) => w >= natural) ?? steps[steps.length - 1]!;
    pick = Math.min(pick, cover);
  }
  return pick;
}

/** The `srcset` string for a file URL builder, e.g. `…/img?w=256 256w, …/img?w=512 512w`. */
export function srcSet(url: (w: number) => string, ladder: readonly number[] = FILE_IMAGE_WIDTHS): string {
  return ladder.filter((w) => w > 32).map((w) => `${url(w)} ${w}w`).join(", ");
}

/** Box (CSS px) an image of `w`×`h` takes inside `maxW`×`maxH` without upscaling: the skeleton's size, so nothing shifts. */
export function fitBox(w: number | undefined, h: number | undefined, maxW: number, maxH: number): { w: number; h: number } {
  if (!w || !h) return { w: Math.round(maxW), h: Math.round(Math.min(maxH, maxW * 0.75)) };
  const s = Math.min(maxW / w, maxH / h, 1);
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

/** Whether the 2048 px rendition is worth fetching on top of the one already chosen for this screen: not when the original is
 *  no bigger than that pick (it is already as sharp as the file gets), and not on a Data Saver / slow connection. */
export function wantsHiRes(want: number, natural?: { w: number; h: number } | null, saveData = false): boolean {
  if (saveData || want >= 2048) return false;
  return !natural || Math.max(natural.w, natural.h) > want;
}
