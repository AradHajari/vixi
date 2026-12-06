// Weather and map glyphs in the app's icon system (24px viewBox, round caps, currentColor; components/app/icons.tsx).
import type { SVGProps } from "react";
import { iconStroke } from "../../lib/icon-stroke";
import type { WxIcon } from "./parse";

const cloud = "M7.5 18.5h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 10.1 4.2 4.2 0 0 0 7.5 18.5z";
const smallCloud = "M8.5 19h8a3.5 3.5 0 0 0 .5-6.96A4.8 4.8 0 0 0 7.8 11.7 3.7 3.7 0 0 0 8.5 19z";
const sun = <><circle cx="12" cy="12" r="4" /><path d="M12 2.8v1.8M12 19.4v1.8M5.5 5.5l1.3 1.3M17.2 17.2l1.3 1.3M2.8 12h1.8M19.4 12h1.8M5.5 18.5l1.3-1.3M17.2 6.8l1.3-1.3" /></>;
const moon = <path d="M19 14.2A7.5 7.5 0 1 1 9.8 5a6 6 0 0 0 9.2 9.2z" />;

const W: Record<WxIcon, (day: boolean) => React.ReactNode> = {
  clear: (day) => (day ? sun : moon),
  partly: (day) => <>{day ? <path d="M9 3.5v1.3M3.5 9h1.3M5.1 5.1l.9.9M12.9 5.1l-.9.9M6.3 11.2A3.3 3.3 0 1 1 11.7 7.4" /> : <path d="M11.5 4.5a4.2 4.2 0 0 0-5.6 5.6 4.5 4.5 0 0 0 5.6-5.6z" />}<path d={smallCloud} /></>,
  cloudy: () => <path d={cloud} />,
  fog: () => <><path d="M7 12.5h.5a4.5 4.5 0 0 1 9-1 3.5 3.5 0 0 1 1.5 1" /><path d="M4 15.5h16M6 18.5h12M8 21h8" /></>,
  drizzle: () => <><path d="M7.5 15h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 6.6 4.2 4.2 0 0 0 7.5 15z" /><path d="M9 18v.5M12 19.5v.5M15 18v.5" /></>,
  rain: () => <><path d="M7.5 15h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 6.6 4.2 4.2 0 0 0 7.5 15z" /><path d="M9 17.5l-1 3M13 17.5l-1 3M17 17.5l-1 3" /></>,
  showers: () => <><path d="M4.5 6.5l.8.8M8 3v1.2M2.8 10h1.2" /><path d="M8.5 15h8a3.5 3.5 0 0 0 .5-6.96A4.8 4.8 0 0 0 7.8 7.7 3.7 3.7 0 0 0 8.5 15z" /><path d="M10 17.5l-1 3M14.5 17.5l-1 3" /></>,
  sleet: () => <><path d="M7.5 15h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 6.6 4.2 4.2 0 0 0 7.5 15z" /><path d="M9 17.5l-1 3M15 18.5h.01M12 20.5h.01" /></>,
  snow: () => <><path d="M7.5 14h9a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 5.6 4.2 4.2 0 0 0 7.5 14z" /><path d="M8 17.5h.01M12 17.5h.01M16 17.5h.01M10 20.5h.01M14 20.5h.01" /></>,
  thunder: () => <><path d="M7.5 15h1M15.5 15h1a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.6 6.6 4.2 4.2 0 0 0 7.5 15" /><path d="M12.5 12l-2.5 4.5h3.5L11 21" /></>,
};

export function WxGlyph({ icon, day = true, className = "size-5", ...rest }: { icon: WxIcon; day?: boolean } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={iconStroke(className)} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} data-wx={icon} {...rest}>
      {W[icon](day)}
    </svg>
  );
}

const M = {
  route: <><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="6" r="2.2" /><path d="M8.2 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.8" /></>,
  pin: <><path d="M12 21s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0c0 5.4 6.5 11 6.5 11z" /><circle cx="12" cy="10" r="2.3" /></>,
  locate: <><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="2" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" /></>,
  external: <path d="M14 4.5h5.5V10M19.5 4.5l-8.5 8.5M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  tag: <><path d="M3.5 12.6V4.9a1.4 1.4 0 0 1 1.4-1.4h7.7l8 8a1.4 1.4 0 0 1 0 2l-7.7 7.7a1.4 1.4 0 0 1-2 0z" /><circle cx="8.2" cy="8.2" r="1.6" /></>,
  walk: <><circle cx="13" cy="4.5" r="1.8" /><path d="M10 21l2.2-6.2L15 17v4M8 12.5l2-4.5 3.5.5 2 3.5 2.5 1M12.2 14.8l1.3-6.3" /></>,
  transit: <><rect x="5.5" y="3.5" width="13" height="14" rx="3" /><path d="M5.5 11h13M9 21l1.5-3.5M15 21l-1.5-3.5" /><circle cx="9" cy="14.3" r=".6" /><circle cx="15" cy="14.3" r=".6" /></>,
  warn: <><path d="M12 4.2 21 19.5H3z" /><path d="M12 10v4.2M12 17h.01" /></>,
};

export function MapGlyph({ name, className = "size-5", ...rest }: { name: keyof typeof M } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={iconStroke(className)} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      {M[name]}
    </svg>
  );
}
