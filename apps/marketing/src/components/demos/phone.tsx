import type { ReactNode } from "react";

/** A phone drawn in its own width (`cqw`), so it looks the same at every size. */
export function PhoneFrame({ children, width }: { children: ReactNode; width: number }) {
  return (
    <div
      className="relative shrink-0"
      style={{ aspectRatio: "9 / 19.5", width, containerType: "inline-size" }}
    >
      <div className="absolute inset-0 rounded-[15cqw] bg-[linear-gradient(145deg,#2a2a33,#0b0b10_55%,#1c1c24)] p-[2.6cqw] shadow-[0_30px_60px_-24px_rgba(20,15,60,.45),inset_0_0_0_1px_rgba(255,255,255,.08)]">
        <div className="relative h-full w-full overflow-hidden rounded-[12.6cqw] bg-(--d-paper)">
          <div className="absolute inset-x-0 top-0 z-20 flex h-[13cqw] items-center justify-between px-[8cqw] pt-[1cqw] text-[4.6cqw] font-semibold tabular-nums">
            <span>9:41</span>
            <svg viewBox="0 0 27 12" style={{ width: "7.6cqw" }} fill="none" aria-hidden>
              <rect
                x=".5"
                y=".5"
                width="23"
                height="11"
                rx="3.5"
                stroke="currentColor"
                opacity=".4"
              />
              <rect x="2" y="2" width="18" height="8" rx="2" fill="currentColor" />
              <path
                d="M25 4v4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                opacity=".5"
              />
            </svg>
          </div>
          <div
            className="absolute left-1/2 top-[4.4cqw] z-30 size-[5.6cqw] -translate-x-1/2 rounded-full bg-black"
            aria-hidden
          />
          <div className="absolute inset-0 pt-[13cqw]">{children}</div>
          <div
            className="absolute bottom-[2.2cqw] left-1/2 z-20 h-[1.4cqw] w-[36cqw] -translate-x-1/2 rounded-full bg-(--d-ink) opacity-80"
            aria-hidden
          />
        </div>
      </div>
    </div>
  );
}
