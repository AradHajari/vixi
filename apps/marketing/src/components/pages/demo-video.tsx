import { POSTER_WIDTHS, posterFile } from "../../lib/posters";

const SIZES = "(min-width: 1248px) 1200px, calc(100vw - 32px)";

/** `scripts/demo-video.ts` swaps the browser's controls, which cover the picture, for the bar below it. */
export function DemoVideo({
  folder,
  file,
  version,
  av1 = false,
  label,
  width = 1440,
  height = 900,
  sizes = SIZES,
}: {
  folder: string;
  file: string;
  version: string;
  /** There is a smaller copy, `<file>.av1.mp4`, for browsers that play AV1. */
  av1?: boolean;
  label: string;
  width?: number;
  height?: number;
  /** For a film narrower than the page. */
  sizes?: string;
}) {
  const url = (name: string) => `/${folder}/${name}?v=${version}`;
  const poster = (format: "avif" | "webp") =>
    POSTER_WIDTHS.map((w) => `${url(posterFile(file, w, format))} ${w}w`).join(", ");
  return (
    <div data-demo-video className="demo-video">
      {/* Lies behind the video, which is transparent until its first frame. A `poster` has one size and never waits. */}
      <picture>
        <source type="image/avif" srcSet={poster("avif")} sizes={sizes} />
        <img
          src={url(posterFile(file, 1120, "webp"))}
          srcSet={poster("webp")}
          sizes={sizes}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          alt=""
        />
      </picture>
      <video
        controls
        muted
        playsInline
        preload="none"
        width={width}
        height={height}
        aria-label={label}
      >
        {av1 && <source src={url(`${file}.av1.mp4`)} type='video/mp4; codecs="av01.0.08M.10"' />}
        <source src={url(`${file}.mp4`)} type="video/mp4" />
      </video>
      <div className="demo-video-bar" hidden>
        <button type="button" data-play aria-label="Play">
          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden>
            <path
              className="play"
              d="M4 2.4v11.2a.6.6 0 0 0 .92.5l8.6-5.6a.6.6 0 0 0 0-1L4.92 1.9A.6.6 0 0 0 4 2.4z"
            />
            <path className="pause" d="M3.5 2h3v12h-3zM9.5 2h3v12h-3z" />
          </svg>
        </button>
        <input type="range" min="0" max="1" step="any" defaultValue="0" aria-label="Position" />
        <output>0:00</output>
        <button type="button" data-speed aria-label="Speed, 1×">
          1×
        </button>
        <button type="button" data-full aria-label="Full screen">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
          </svg>
        </button>
      </div>
    </div>
  );
}
