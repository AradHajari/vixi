import type { ImgHTMLAttributes } from "react";

import { cx } from "../cx";
import { useT } from "../i18n/provider";
import type { MascotPose } from "./poses";

const WIDTHS = [96, 192, 320, 512] as const;
const FULL_WIDTH = 768;

type Theme = "mascot" | "mascot-dark";

const srcSet = (theme: Theme, pose: MascotPose) =>
  [
    ...WIDTHS.map((width) => `/brand/${theme}/${width}/${pose}.avif ${width}w`),
    `/brand/${theme}/${pose}.avif ${FULL_WIDTH}w`,
  ].join(", ");

function MascotPicture({
  theme,
  pose,
  size,
  className,
  ...img
}: {
  theme: Theme;
  pose: MascotPose;
  size: number;
} & ImgHTMLAttributes<HTMLImageElement>) {
  return (
    <picture className="contents">
      <source
        className="hidden"
        type="image/avif"
        srcSet={srcSet(theme, pose)}
        sizes={`${size}px`}
      />
      <img
        src={`/brand/${theme}/${pose}.webp`}
        width={size}
        height={size}
        className={className}
        {...img}
      />
    </picture>
  );
}

/**
 * Vixi in a pose. Both themes render and CSS (`.mc-l` / `.mc-d`) hides one: the dark art has light
 * hands and feet, which would vanish on a white page. Pass `alt=""` when it only decorates.
 */
export function Mascot({
  pose,
  size,
  alt,
  className,
  priority = false,
}: {
  pose: MascotPose;
  size: number;
  alt?: string;
  className?: string;
  priority?: boolean;
}) {
  const t = useT("brandMark.mascot");
  const shared = {
    pose,
    size,
    alt: alt ?? t(pose),
    loading: priority ? "eager" : "lazy",
    decoding: "async",
    draggable: false,
  } as const;
  return (
    <>
      <MascotPicture theme="mascot" className={cx("select-none", className, "mc-l")} {...shared} />
      <MascotPicture
        theme="mascot-dark"
        className={cx("select-none", className, "mc-d")}
        {...shared}
      />
    </>
  );
}
