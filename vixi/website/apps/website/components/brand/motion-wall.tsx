"use client";
import { useEffect, useRef } from "react";

/** The calm loops: slow, one small movement each, decorative (the section heading carries the meaning). */
export const MOTION = ["breathe", "think", "look", "read", "sip", "hourglass", "knit", "stars", "ring", "bar", "dots", "radar", "retry", "water", "failed"] as const;

/** Vixi's waiting and thinking loops as a quiet grid. Each plays only while on screen and not at all under reduced motion. */
export function MotionWall() {
  const root = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const vids = Array.from(root.current?.querySelectorAll("video") ?? []);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      const v = e.target as HTMLVideoElement;
      if (e.isIntersecting) void v.play().catch(() => {}); else v.pause();
    }), { rootMargin: "80px" });
    vids.forEach((v) => io.observe(v));
    return () => io.disconnect();
  }, []);
  return (
    <ul ref={root} className="mt-14 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
      {MOTION.map((m) => (
        <li key={m} className="overflow-hidden rounded-[22px] bg-white ring-1 ring-line">
          <video aria-hidden tabIndex={-1} muted loop playsInline preload="none" poster={`/brand/video/motion/${m}-poster.webp`} className="block aspect-square w-full mix-blend-multiply">
            <source src={`/brand/video/motion/${m}.webm`} type="video/webm" />
            <source src={`/brand/video/motion/${m}.mp4`} type="video/mp4" />
          </video>
        </li>
      ))}
    </ul>
  );
}
