import type { Pose } from "@/components/brand/mascot";
import type { IconName } from "@/components/marketing/icons";

/**
 * The ten use cases (BRAND.md URL map: /use-cases/<slug>). Copy lives in messages/en/useCases.json under
 * useCases.items.<slug>. status "soon" = not live yet; every surface that lists it shows "Coming soon".
 */
export const USE_CASES = [
  { slug: "coding", icon: "code", pose: "code", status: "live" },
  { slug: "email", icon: "mail", pose: "mail", status: "live" },
  { slug: "calendar", icon: "calendar", pose: "calendar", status: "live" },
  { slug: "slack", icon: "chat", pose: "chat", status: "live" },
  { slug: "travel", icon: "plane", pose: "travel", status: "live" },
  { slug: "payments", icon: "card", pose: "pay", status: "soon" },
  { slug: "github", icon: "branch", pose: "branch", status: "live" },
  { slug: "memory", icon: "brain", pose: "memory", status: "live" },
  { slug: "devices", icon: "devices", pose: "devices", status: "live" },
  { slug: "shopping", icon: "bag", pose: "shop", status: "live" },
] as const satisfies ReadonlyArray<{ slug: string; icon: IconName; pose: Pose; status: "live" | "soon" }>;

export type UseCaseSlug = (typeof USE_CASES)[number]["slug"];
export const USE_CASE_SLUGS = USE_CASES.map((u) => u.slug);
export const hrefForUseCase = (slug: UseCaseSlug) => `/use-cases/${slug}`;
