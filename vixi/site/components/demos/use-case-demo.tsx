import type { UseCaseSlug } from "@/lib/use-cases";

/**
 * The animated product demo for one use case (the app-window mock: chat on the left, the work on the right).
 * Used by the home page "Watch Vixi work" tabs and by each /use-cases/<slug> page.
 * PLACEHOLDER: replaced by the real scenes (owned by the home-part-2 workstream). Keep this signature.
 */
export async function UseCaseDemo({ slug, className }: { slug: UseCaseSlug; className?: string }) {
  return (
    <div className={["app-window grid min-h-[520px] place-items-center text-muted", className].filter(Boolean).join(" ")} data-demo={slug}>
      {slug} demo
    </div>
  );
}
