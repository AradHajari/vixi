"use client";
import { usePathname } from "next/navigation";
import { Mascot } from "@/components/brand/mascot";

/** Pages that already end with a closing mascot; the footer's peeking Vixi would be a second one. */
const closesWithMascot = (path: string) => path === "/" || path === "/about" || path.startsWith("/use-cases/") || path === "/downloads";

/** Vixi peeking over the footer's bottom rule (one mascot per section, never cropped into a circle). */
export function FooterPeek() {
  const path = usePathname() ?? "/";
  if (closesWithMascot(path)) return null;
  return <Mascot pose="peek" size={84} className="pointer-events-none absolute -top-[69px] end-0 hidden sm:block" />;
}
