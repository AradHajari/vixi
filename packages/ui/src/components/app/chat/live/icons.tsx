// The few glyphs only live cards need (callout tones, stars, steppers, deltas, marks). 24 px box, the same stroke
// system as tool-icons.tsx. Everything else comes from ToolGlyph / UiGlyph.
import type { SVGProps } from "react";

const P = {
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.2M12 7.8h.01" /></>,
  success: <><circle cx="12" cy="12" r="8.5" /><path d="M8.2 12.4l2.6 2.6 5-5.4" /></>,
  warning: <><path d="M12 4.2l8.3 14.3H3.7z" /><path d="M12 10v4M12 16.6h.01" /></>,
  danger: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.8v4.7M12 16h.01" /></>,
  star: <path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z" />,
  minus: <path d="M6 12h12" />,
  plus: <path d="M12 6v12M6 12h12" />,
  up: <path d="M12 18.5v-13M6.5 11L12 5.5 17.5 11" />,
  down: <path d="M12 5.5v13M6.5 13l5.5 5.5 5.5-5.5" />,
  flat: <path d="M5.5 12h13" />,
  play: <path d="M8.5 5.8v12.4l10-6.2z" fill="currentColor" />,
  pause: <path d="M8.5 6v12M15.5 6v12" />,
  wave: <path d="M5 10v4M8.5 7v10M12 4.5v15M15.5 8v8M19 10.5v3" />,
  quote: <path d="M5 16.5c0-4 1.2-6.6 4.2-8.5M12.8 16.5c0-4 1.2-6.6 4.2-8.5" />,
} as const;
export type LcIconName = keyof typeof P;

export function LcIcon({ name, className = "size-4", strokeWidth = 1.7, ...rest }: { name: LcIconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      {P[name]}
    </svg>
  );
}

/** A check that draws itself (done steps, the settled card, ticked boxes). */
export function DrawnCheck({ className = "size-3" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={`lc-draw ${className}`}>
      <path d="M3.5 8.4l3 3 6-6.4" pathLength={1} />
    </svg>
  );
}

/** A ring that fills clockwise: `value` 0..1 (meters), or driven by CSS while holding (hold-to-confirm). */
export function Ring({ value, className = "size-4", strokeWidth = 2.4 }: { value?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={`lc-ring ${className}`}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity={0.22} strokeWidth={strokeWidth} />
      <circle className="lc-ring-fill" cx="12" cy="12" r="9" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" pathLength={1}
        style={value === undefined ? undefined : { strokeDashoffset: 1 - Math.max(0, Math.min(1, value)) }} />
    </svg>
  );
}
