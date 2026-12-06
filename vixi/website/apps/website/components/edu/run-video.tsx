"use client";
/**
 * A slot for a recorded run of the real app (lib/edu-runs.ts, docs/brand/EDU-RUNS.md): a muted, looping, inline video
 * with a poster, loaded only when it nears the viewport and playing only while it is on screen. Reduced motion: no
 * autoplay; the poster shows with native controls so the visitor can choose to play it.
 *
 * Captions (the .vtt step labels) are off by default; a small "CC" button turns them on (a real <button>, so it's
 * reachable and toggled from the keyboard; aria-pressed says whether they show).
 *
 * Until the recording exists (`recorded: false`), or if the video fails to load, the slot renders `fallback`: the live
 * code-built demo of the same flow. So the page is complete with or without the files.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "@/components/demos/hooks";
import { cx } from "@vixi/ui/lib/cx";
import { EDU_RUNS, runFiles, type EduRunId } from "@/lib/edu-runs";
import "./edu-site.css";

export function RunVideo({ run, label, ccLabel, fallback, className }: { run: EduRunId; label: string; ccLabel: string; fallback: ReactNode; className?: string }) {
  const meta = EDU_RUNS[run];
  const [failed, setFailed] = useState(false);
  if (!meta.recorded || failed) return <>{fallback}</>;
  return <RecordedRun run={run} label={label} ccLabel={ccLabel} captions={!!meta.captions} onFail={() => setFailed(true)} className={className} />;
}

function RecordedRun({ run, label, ccLabel, captions, onFail, className }: { run: EduRunId; label: string; ccLabel: string; captions: boolean; onFail: () => void; className?: string }) {
  const f = runFiles(run);
  const ref = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLTrackElement>(null);
  const reduced = useReducedMotion();
  const [load, setLoad] = useState(false);
  const [cc, setCc] = useState(false);
  // No `default` on the track: it stays hidden until the visitor turns captions on.
  useEffect(() => {
    const t = trackRef.current?.track;
    if (t) t.mode = cc ? "showing" : "hidden";
  }, [cc, load]);
  useEffect(() => {
    const v = ref.current;
    if (!v || typeof IntersectionObserver === "undefined") { setLoad(true); return; }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setLoad(true);
        if (!reduced) v.play().catch(() => { /* autoplay refused: the poster stays */ });
      } else v.pause();
    }, { rootMargin: "200px 0px", threshold: 0.01 });
    io.observe(v);
    return () => io.disconnect();
  }, [reduced]);
  return (
    <div className={cx("edu-run relative overflow-hidden rounded-[28px] bg-mist ring-1 ring-line", className)}>
      <video
        ref={ref} muted playsInline loop preload="none" poster={f.poster} aria-label={label} controls={reduced}
        onError={onFail} width={1600} height={1000} data-run={run}
      >
        {load && <source src={f.webm} type="video/webm" />}
        {load && <source src={f.mp4} type="video/mp4" onError={onFail} />}
        {load && captions && <track ref={trackRef} kind="captions" src={f.vtt} />}
      </video>
      {captions && (
        <button
          type="button" aria-pressed={cc} aria-label={ccLabel} title={ccLabel} onClick={() => setCc((v) => !v)} data-testid="run-cc"
          className={cx("edu-run-cc absolute end-3 top-3 rounded-md px-2 py-1 text-[12px] font-semibold leading-none tracking-[0.04em] ring-1 transition sm:end-4 sm:top-4",
            cc ? "bg-ink text-ink-fg ring-ink" : "bg-paper/85 text-ink ring-line backdrop-blur hover:bg-paper")}
        >CC</button>
      )}
    </div>
  );
}
