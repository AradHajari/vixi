"use client";
import { useEffect, useState } from "react";

const cx = (...a: Array<string | false | undefined>) => a.filter(Boolean).join(" ");

/**
 * Personal / For teams jump links at the top of /pricing. Same segmented look and width as the Monthly / Yearly toggle
 * below, and the segment for the section on screen shows as selected (it follows the scroll).
 */
export function PricingTabs({ label, personal, forTeams }: { label: string; personal: string; forTeams: string }) {
  const [on, setOn] = useState<"personal" | "work">("personal");
  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      const work = document.getElementById("work");
      setOn(work && work.getBoundingClientRect().top < window.innerHeight * 0.45 ? "work" : "personal");
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);
  const seg = (id: "personal" | "work", text: string) => (
    <a href={`#${id}`} aria-current={on === id ? "location" : undefined} data-testid={`pricing-tab-${id}`}
      className={cx(
        "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-center transition-[background-color,color,box-shadow] duration-200 ease-out",
        on === id ? "bg-paper text-ink shadow-sm" : "text-muted hover:text-ink",
      )}>{text}</a>
  );
  return (
    <nav aria-label={label} className="animate-rise mt-8 grid w-full max-w-[340px] grid-cols-2 gap-1 rounded-full bg-mist p-1 text-sm font-medium">
      {seg("personal", personal)}
      {seg("work", forTeams)}
    </nav>
  );
}
