import { getTranslations } from "next-intl/server";
import type { UseCaseSlug } from "@/lib/use-cases";
import { DemoPlayer } from "./player";
import type { DemoUi, Scene } from "./types";

/** Scene data and window strings for a use case, from messages/en/showcase.json (showcase.demos.<slug>, showcase.ui). */
export async function getDemo(slug: UseCaseSlug): Promise<{ scene: Scene; ui: DemoUi }> {
  const t = await getTranslations("showcase");
  return { scene: t.raw(`demos.${slug}`) as Scene, ui: t.raw("ui") as DemoUi };
}

/**
 * The animated product demo for one use case: an app window with the chat on the left and the work on the right.
 * Used by the home page "Watch Vixi work" tabs and by each /use-cases/<slug> page. Self-contained: drop it on any
 * page. It plays only while on screen, pauses when hidden, and shows its final frame under reduced motion.
 */
export async function UseCaseDemo({ slug, className }: { slug: UseCaseSlug; className?: string }) {
  const { scene, ui } = await getDemo(slug);
  return <DemoPlayer scene={scene} ui={ui} className={className} />;
}
