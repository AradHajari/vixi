/** `scripts/demo-video.ts` swaps the browser's controls, which cover the picture, for the bar below it. */
export function DemoVideo({
  src,
  poster,
  label,
  width = 1440,
  height = 900,
}: {
  src: string;
  poster: string;
  label: string;
  width?: number;
  height?: number;
}) {
  return (
    <div data-demo-video className="demo-video">
      <video
        controls
        muted
        playsInline
        preload="none"
        width={width}
        height={height}
        poster={poster}
        src={src}
        aria-label={label}
      />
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
