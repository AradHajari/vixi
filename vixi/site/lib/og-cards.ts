import type { Pose } from "@/components/brand/mascot";
import { USE_CASES } from "./use-cases";

/**
 * Open Graph cards per page, prerendered by app/og/[card]/route.tsx to /og/<id>.png. Section cards take their
 * copy from common.og.<id>; use-case cards from useCases.items.<slug>. The home page uses app/opengraph-image.tsx.
 */
export const SECTION_CARDS: Record<string, Pose> = {
  pricing: "celebrate", downloads: "devices", "use-cases": "point", integrations: "build", security: "shield",
  trust: "approve", about: "heart", brand: "hello2", status: "sleep", docs: "read", privacy: "shield", terms: "read",
};

export const CARD_IDS = [...Object.keys(SECTION_CARDS), ...USE_CASES.map((u) => `use-cases-${u.slug}`)];

/** The card for a page path, or undefined for the home page (it has the site card). */
export function cardFor(path: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return undefined;
  if (parts[0] === "use-cases" && parts[1]) return CARD_IDS.includes(`use-cases-${parts[1]}`) ? `use-cases-${parts[1]}` : "use-cases";
  return parts[0] && parts[0] in SECTION_CARDS ? parts[0] : undefined;
}
