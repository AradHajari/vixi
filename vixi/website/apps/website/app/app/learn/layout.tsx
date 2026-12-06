import type { Metadata } from "next";

// Only the print / PDF views live here now (study tools open as overlays over chat).
export const metadata: Metadata = { title: { absolute: "Vixi AI", template: "%s · Vixi AI" } };

export default function LearnLayout({ children }: { children: React.ReactNode }) {
  return children;
}
