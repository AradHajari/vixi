"use client";
/**
 * Phone as camera: the laptop has no camera worth using, so "Use phone camera" shows a QR code. The phone's own camera
 * app reads it and opens the capture page (no login). You photograph three pages; each is cropped; Send. The pages fly
 * to the laptop and land as attachments in the chat composer, and you ask Vixi to check them.
 * A film on the shared timeline (loops while in view; reduced motion shows the last frame).
 * Copy: demos.eduPlay.capture.
 */
import { useRef, type CSSProperties } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { useTimeline } from "../hooks";
import { Ico } from "../icons";
import { cx } from "../kit";
import { ease, typed } from "../timeline";
import { PlayWindow } from "./play-kit";

const T = {
  press: 700, qr: 1100, cam: 2100, open: 3100, page: [3700, 4900, 6100] as const, shot: [4300, 5500, 6700] as const,
  send: 7300, fly: 7600, land: 8500, close: 9200, typeAt: 9500, reply: 11600, end: 14500,
};
const URL_TEXT = "app.tavix.dev/c/7KQ2";

/** One QR finder square (a component of its own: one defined inside Qr would be a new component type on every render). */
function Finder({ x, y }: { x: number; y: number }) {
  return <g><rect x={x} y={y} width="7" height="7" fill="currentColor" /><rect x={x + 1} y={y + 1} width="5" height="5" fill="#fff" /><rect x={x + 2} y={y + 2} width="3" height="3" fill="currentColor" /></g>;
}

/** A deterministic 25×25 QR-looking code: three finder squares and a hashed body. */
function Qr({ className }: { className?: string }) {
  const n = 25;
  const cells: Array<[number, number]> = [];
  const finder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (finder(x, y)) continue;
    const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    if (h - Math.floor(h) > 0.52) cells.push([x, y]);
  }
  return (
    <svg viewBox={`-1 -1 ${n + 2} ${n + 2}`} className={className} shapeRendering="crispEdges" aria-hidden>
      <rect x="-1" y="-1" width={n + 2} height={n + 2} fill="#fff" />
      <g className="text-[#0b0b10]">
        {cells.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" />)}
        <Finder x={0} y={0} /><Finder x={n - 7} y={0} /><Finder x={0} y={n - 7} />
      </g>
    </svg>
  );
}

/** A scanned homework page: a few handwritten-looking lines. */
function PageArt({ n, className, style }: { n: number; className?: string; style?: CSSProperties }) {
  return (
    <span className={cx("ep-paper flex flex-col gap-[7%] overflow-hidden rounded-[6%] p-[9%] shadow-sm", className)} style={style} aria-hidden>
      <span className="h-[5%] w-[40%] rounded-full bg-[#23314f]/70" />
      {[78, 64, 86, 52, 70].map((w, i) => <span key={i} className="h-[3.4%] rounded-full bg-[#23314f]/35" style={{ width: `${(w + n * 7 * (i % 2)) % 92}%` }} />)}
    </span>
  );
}

export function CaptureDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.capture");
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: T.end });
  const t = tl.t;
  const shots = T.shot.filter((x) => t >= x).length;
  const modal = t >= T.qr && t < T.close;
  const landed = t >= T.land;
  const prompt = s("prompt");
  const typedText = typed(prompt, t, T.typeAt, 34);
  const fly = ease(t, T.fly, T.land);

  return (
    <PlayWindow id="edu.capture" innerRef={ref} label={s("label")} title={s("title")} pose="devices" className={cx("h-[560px]", className)}
      right={<button type="button" onClick={tl.toggle} hidden={tl.reduced} className="inline-flex size-7 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist)" aria-label={tl.playing ? s("pause") : s("play")}><Ico name={tl.playing ? "pause" : "play"} size={12} stroke={2.4} /></button>}>
      <div className="relative h-full overflow-hidden bg-(--d-mist)" style={{ containerType: "size" }} aria-hidden inert>
        {/* the laptop: a chat with the composer at the bottom */}
        <div className="absolute start-[4%] top-[4%] flex h-[52%] w-[92%] @md:top-[6%] @md:h-[70%] @md:w-[66%] flex-col overflow-hidden rounded-[14px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]">
          <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-(--d-line) px-3 text-[11.5px] text-(--d-muted)">
            <Ico name="laptop" size={12} /><span className="truncate">{s("laptop")}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 p-3">
            {t >= T.reply && <p className="dm-rise text-[12.5px] leading-[18px]">{s("reply")}</p>}
            <div className={cx("rounded-[16px] border bg-(--d-mist) p-2 dm-t", t >= T.typeAt && t < T.reply ? "border-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]" : "border-(--d-line)")}>
              {landed && (
                <div className="mb-2 flex gap-1.5">
                  {[0, 1, 2].map((i) => <PageArt key={i} n={i} className="dm-pop h-11 w-8" />)}
                  <span className="dm-fade self-end text-[11px] text-(--d-muted)">{s("pages", { n: 3 })}</span>
                </div>
              )}
              <div className="flex items-center gap-2">
                <span className={cx("inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium dm-t",
                  t >= T.press && t < T.close ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "bg-(--d-paper) text-(--d-ink) ring-1 ring-(--d-line)", t >= T.press - 300 && t < T.press + 100 && "edu-tap")}>
                  <Ico name="phone" size={12} />{s("useCamera")}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px]">{typedText ? <>{t >= T.reply ? prompt : typedText}{t < T.reply && <span className="dm-caret text-(--d-iris)" />}</> : <span className="text-(--d-muted)">{s("askAnything")}</span>}</span>
              </div>
            </div>
          </div>
          {modal && (
            <div className="dm-fade absolute inset-0 flex items-center justify-center bg-[color-mix(in_oklab,var(--d-paper)_82%,transparent)]">
              <div className="dm-pop flex w-[78%] max-w-[300px] flex-col items-center rounded-[16px] border border-(--d-line) bg-(--d-paper) p-3 text-center shadow-[var(--d-shadow)]">
                <p className="text-[12.5px] font-semibold">{s("scanTitle")}</p>
                {shots === 0 ? <Qr className="mt-2 w-[46%] max-w-[120px] rounded-md" />
                  : <div className="mt-2 flex h-[86px] items-end gap-1.5">{[0, 1, 2].map((i) => i < Math.min(shots, t >= T.land ? 3 : shots) ? <PageArt key={i} n={i} className="dm-pop h-[78px] w-14" /> : <span key={i} className="h-[78px] w-14 rounded-[6%] border border-dashed border-(--d-line)" />)}</div>}
                <p className="mt-2 font-mono text-[10.5px] text-(--d-muted)" dir="ltr">{URL_TEXT}</p>
                <p className={cx("mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium", t >= T.open ? "text-(--d-success-text)" : "text-(--d-muted)")}>
                  <span className={cx("size-1.5 rounded-full", t >= T.open ? "bg-(--d-success)" : "bg-(--d-line)")} />
                  {t >= T.land ? s("received", { n: 3 }) : t >= T.open ? s("connected") : s("waiting")}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* the phone */}
        <div className="absolute bottom-[2%] end-[6%] h-[44%] w-[38%] max-w-[190px] @md:bottom-auto @md:end-[4%] @md:top-[20%] @md:h-[76%] @md:w-[31%] rounded-[18px] bg-[#0b0b10] p-[5px] shadow-[0_24px_50px_-20px_rgba(20,15,60,.55)]">
          <div className="relative h-full w-full overflow-hidden rounded-[14px] bg-[#16161c] text-white">
            {t < T.cam ? (
              <div className="flex h-full items-center justify-center text-[11px] text-white/60"><Ico name="phone" size={18} /></div>
            ) : t < T.open ? (
              // the phone's camera app reading the QR code
              <div className="dm-fade relative flex h-full flex-col items-center justify-center">
                <div className="relative w-[64%] rounded-md p-1 ring-2 ring-[#ffd60a]"><Qr className="w-full rounded-sm" /></div>
                <span className="dm-pop mt-3 inline-flex max-w-[92%] items-center gap-1 truncate rounded-full bg-[#ffd60a] px-2 py-1 text-[9.5px] font-semibold text-black" dir="ltr">tavix.dev</span>
              </div>
            ) : (
              // the capture page: viewfinder, crop corners, shutter, the strip of pages
              <div className="dm-fade flex h-full flex-col">
                <p className="shrink-0 px-2 pt-2 text-center text-[10px] font-medium text-white/80">{s("phoneTitle")}</p>
                <div className="relative mx-2 mt-1.5 min-h-0 flex-1 overflow-hidden rounded-[8px] bg-[#2a2a33]" style={{ ["--scan-h" as string]: "100%" }}>
                  {T.page.map((at, i) => t >= at && shots <= i + 1 && (t < T.shot[i] + 500 || i === 2) && (
                    <PageArt key={i} n={i} className={cx("absolute inset-[12%] dm-pop", t >= T.shot[i] && "scale-95 opacity-90 dm-t")} />
                  ))}
                  <span className="absolute inset-[9%] rounded-[4px]" style={{ boxShadow: "inset 14px 14px 0 -12px #fff, inset -14px -14px 0 -12px #fff" }} />
                  {T.shot.map((at) => t >= at && t < at + 360 && <span key={at} className="ep-flash absolute inset-0 bg-white" />)}
                  {t < T.send && <span className="ep-scan absolute inset-x-[12%] top-[8%] h-[2px] rounded-full bg-white/60" />}
                </div>
                <div className="flex shrink-0 items-center justify-between gap-1 px-2 py-2">
                  <span className="flex gap-0.5">{[0, 1, 2].map((i) => <span key={i} className={cx("h-4 w-2.5 rounded-[2px] dm-t @md:h-5 @md:w-3.5", i < shots ? "bg-white/85" : "bg-white/15")} />)}</span>
                  <span className={cx("inline-flex size-8 items-center justify-center rounded-full ring-2 ring-white/80", T.shot.some((a) => t >= a - 260 && t < a + 60) && "edu-tap")}><span className="size-6 rounded-full bg-white" /></span>
                  <span className={cx("inline-flex h-6 items-center whitespace-nowrap rounded-full px-2 text-[9.5px] font-semibold dm-t", shots === 3 ? "bg-white text-black" : "bg-white/15 text-white/60", t >= T.send - 300 && t < T.send + 100 && "edu-tap")}>
                    {t >= T.send ? <Ico name="check" size={10} stroke={2.6} /> : s("send", { n: shots })}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* the three pages flying from the phone to the laptop */}
        {t >= T.fly && t < T.land + 120 && [0, 1, 2].map((i) => (
          <PageArt key={i} n={i} className="absolute h-[9cqh] w-[6.5cqh] shadow-md"
            // from the phone's viewfinder (≈ 80%, 50%) to the laptop's composer (≈ 12%, 60%)
            style={{ insetInlineStart: `${80 - 66 * fly + i * 3}%`, top: `${48 + 10 * fly - Math.sin(fly * Math.PI) * 16}%`, transform: `rotate(${(1 - fly) * (i - 1) * 8}deg)`, opacity: t >= T.land ? 0 : 1 }} />
        ))}
      </div>
    </PlayWindow>
  );
}
