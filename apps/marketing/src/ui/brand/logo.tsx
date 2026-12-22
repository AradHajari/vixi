import { cx } from "../cx";
import {
  VIXI_MARK_PATH,
  VIXI_MARK_SIZE,
  VIXI_INK,
  VIXI_RED,
  VIXI_SQUARES_PATH,
  VIXI_STAR_PATH,
  VIXI_LETTERS_PATH,
  VIXI_WORDMARK_HEIGHT,
  VIXI_WORDMARK_WIDTH,
  VIXI_X_OFFSET,
} from "./logo-paths";

/** `color` is ink with a red star, from --logo-ink and --logo-star. `mono` is currentColor. */
type LogoTone = "color" | "mono";

const ASPECT = VIXI_WORDMARK_WIDTH / VIXI_WORDMARK_HEIGHT;

const INK = `var(--logo-ink, ${VIXI_INK})`;
const STAR = `var(--logo-star, ${VIXI_RED})`;

function MarkShapes({ tone }: { tone: LogoTone }) {
  if (tone === "mono") return <path d={VIXI_MARK_PATH} />;
  return (
    <>
      <path fill={INK} d={VIXI_SQUARES_PATH} />
      <path fill={STAR} d={VIXI_STAR_PATH} />
    </>
  );
}

/** The X symbol, which is also the app icon. `size` is its height in px. */
export function VixiMark({
  size = 24,
  className,
  title,
  tone = "color",
}: {
  size?: number;
  className?: string;
  title?: string;
  tone?: LogoTone;
}) {
  return (
    <svg
      viewBox={`0 0 ${VIXI_MARK_SIZE} ${VIXI_MARK_SIZE}`}
      width={size}
      height={size}
      fill="currentColor"
      className={cx("shrink-0", className)}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      <MarkShapes tone={tone} />
    </svg>
  );
}

/** The full wordmark. `size` is its height in px, 14 at least. */
export function VixiLogo({
  size = 20,
  className,
  label = "Vixi",
  tone = "color",
}: {
  size?: number;
  className?: string;
  label?: string;
  tone?: LogoTone;
}) {
  return (
    <svg
      viewBox={`0 0 ${VIXI_WORDMARK_WIDTH} ${VIXI_WORDMARK_HEIGHT}`}
      width={Math.round(size * ASPECT * 100) / 100}
      height={size}
      fill="currentColor"
      className={cx("shrink-0", tone === "mono" && "text-ink", className)}
      role="img"
      aria-label={label}
      focusable="false"
    >
      <path fill={tone === "mono" ? undefined : INK} d={VIXI_LETTERS_PATH} />
      <g transform={`translate(${VIXI_X_OFFSET} 0)`}>
        <MarkShapes tone={tone} />
      </g>
    </svg>
  );
}
