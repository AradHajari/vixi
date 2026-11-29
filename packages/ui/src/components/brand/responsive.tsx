/**
 * Responsive mascot and gallery images (variants built by scripts/build-images.mjs; next.config has
 * images.unoptimized). <picture> with an AVIF source and a WebP fallback, both with srcset, so a 30 px Vixi loads a
 * ~2 KB file instead of the 768² original. Universal: no hooks, usable in server and client components.
 */
import type { CSSProperties, ImgHTMLAttributes } from "react";

/** Bump when the mascot images change: the files are cached for a week. */
const V = "?v=2";
const MASCOT_WIDTHS = [96, 192, 320, 512] as const;
const GALLERY_WIDTHS = [480, 720] as const;

function srcSet(dir: string, name: string, widths: readonly number[], full: number, ext: "webp" | "avif") {
  return [...widths.map((w) => `/${dir}/${w}/${name}.${ext}${V} ${w}w`), `/${dir}/${name}.${ext}${V} ${full}w`].join(", ");
}

/** The smallest variant at least `px` wide (for a fixed-size image at 2× density). */
export function mascotSrc(pose: string, px = 768, dark = false): string {
  const w = MASCOT_WIDTHS.find((v) => v >= px * 2);
  const dir = dark ? "mascot-dark" : "mascot";
  return (w ? `/brand/${dir}/${w}/${pose}.webp` : `/brand/${dir}/${pose}.webp`) + V;
}

/** A single mascot <img> that swaps to the dark-theme art (light hands and feet) with the theme, via the .mc-l / .mc-d classes in globals.css. */
export function MascotImg({ pose, px = 768, className, ...img }: Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & { pose: string; px?: number }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img src={mascotSrc(pose, px)} className={[className, "mc-l"].filter(Boolean).join(" ")} {...img} />
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img src={mascotSrc(pose, px, true)} className={[className, "mc-d"].filter(Boolean).join(" ")} {...img} />
    </>
  );
}

type ImgProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet" | "sizes"> & { style?: CSSProperties };

/** Vixi in a pose. `sizes` defaults to the rendered width. */
export function MascotPicture({ pose, width, sizes, className, ...img }: ImgProps & { pose: string; width: number; sizes?: string; className?: string }) {
  const s = sizes ?? `${width}px`;
  const one = (dir: "mascot" | "mascot-dark", cls: string) => (
    <picture className="contents">
      <source type="image/avif" srcSet={srcSet(`brand/${dir}`, pose, MASCOT_WIDTHS, 768, "avif")} sizes={s} />
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img src={`/brand/${dir}/${pose}.webp${V}`} srcSet={srcSet(`brand/${dir}`, pose, MASCOT_WIDTHS, 768, "webp")} sizes={s} width={width} className={[className, cls].filter(Boolean).join(" ")} {...img} />
    </picture>
  );
  // Two copies, one per theme: the dark art has light hands and feet (the black ones vanish on a dark page). CSS hides the other.
  return <>{one("mascot", "mc-l")}{one("mascot-dark", "mc-d")}</>;
}

/** A gallery still (960×1200). */
export function GalleryPicture({ name, sizes, ...img }: ImgProps & { name: string; sizes: string }) {
  return (
    <picture className="contents">
      <source type="image/avif" srcSet={srcSet("brand/gallery", name, GALLERY_WIDTHS, 960, "avif")} sizes={sizes} />
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img src={`/brand/gallery/${name}.webp`} srcSet={srcSet("brand/gallery", name, GALLERY_WIDTHS, 960, "webp")} sizes={sizes} {...img} />
    </picture>
  );
}
