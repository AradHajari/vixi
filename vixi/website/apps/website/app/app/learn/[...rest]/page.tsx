import { redirect } from "next/navigation";
import { legacyLearnTarget, studyHref } from "@vixi/ui/components/learn/overlay/target";

/**
 * Old /app/learn/* deep links (decks, quizzes, notes, plans, sets, review) open the same thing as an overlay over
 * chat; anything else (classes, guardian, school…) lands in chat. /app/learn/print/** is a real route and wins.
 */
export default async function LegacyLearnRoute({ params, searchParams }: {
  params: Promise<{ rest: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  const [{ rest }, sp] = await Promise.all([params, searchParams]);
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") q.set(k, v);
  const target = legacyLearnTarget(rest.map((s) => decodeURIComponent(s)), q);
  redirect(target ? studyHref(target) : "/app");
}
