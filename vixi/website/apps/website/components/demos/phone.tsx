import type { CSSProperties, ReactNode } from "react";
import { cx } from "./kit";

export type PhoneFrameProps = {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Width in px (height follows a 9:19.5 screen). Omit to size by CSS (set width or height on className). */
  width?: number;
  time?: string;
  /** Status bar ink: dark text on light screens (default) or light text on dark screens. */
  statusTone?: "dark" | "light";
  screenClassName?: string;
};

/** An original, iPhone-like frame: rounded bezel, island, 9:41 status bar. Children fill the screen. */
export function PhoneFrame({ children, className, style, width, time = "9:41", statusTone = "dark", screenClassName }: PhoneFrameProps) {
  return (
    <div
      className={cx("dm relative shrink-0", className)}
      style={{ aspectRatio: "9 / 19.5", width, ...style, containerType: "inline-size" }}
    >
      <div className="absolute inset-0 rounded-[15cqw] bg-[linear-gradient(145deg,#2a2a33,#0b0b10_55%,#1c1c24)] p-[2.6cqw] shadow-[0_30px_60px_-24px_rgba(20,15,60,.45),inset_0_0_0_1px_rgba(255,255,255,.08)]">
        <div className={cx("relative h-full w-full overflow-hidden rounded-[12.6cqw] bg-(--d-paper)", screenClassName)}>
          <div className={cx("absolute inset-x-0 top-0 z-20 flex h-[13cqw] items-center justify-between px-[8cqw] pt-[1cqw] text-[4.6cqw] font-semibold tabular-nums", statusTone === "light" ? "text-white" : "text-(--d-ink)")}>
            <span>{time}</span>
            <span className="flex items-center gap-[1.4cqw]" aria-hidden>
              <svg viewBox="0 0 18 12" style={{ width: "5.4cqw" }} fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
              <svg viewBox="0 0 16 12" style={{ width: "5cqw" }} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M1.5 4.5a9.5 9.5 0 0 1 13 0M4 7.3a6 6 0 0 1 8 0" /><circle cx="8" cy="10" r="1.2" fill="currentColor" stroke="none" /></svg>
              <svg viewBox="0 0 27 12" style={{ width: "7.6cqw" }} fill="none"><rect x=".5" y=".5" width="23" height="11" rx="3.5" stroke="currentColor" opacity=".4" /><rect x="2" y="2" width="18" height="8" rx="2" fill="currentColor" /><path d="M25 4v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".5" /></svg>
            </span>
          </div>
          <div className="absolute left-1/2 top-[3cqw] z-30 h-[8.4cqw] w-[30cqw] -translate-x-1/2 rounded-full bg-black" aria-hidden />
          <div className="absolute inset-0 pt-[13cqw]">{children}</div>
          <div className="absolute bottom-[2.2cqw] left-1/2 z-20 h-[1.4cqw] w-[36cqw] -translate-x-1/2 rounded-full bg-(--d-ink) opacity-80" aria-hidden />
        </div>
      </div>
    </div>
  );
}
