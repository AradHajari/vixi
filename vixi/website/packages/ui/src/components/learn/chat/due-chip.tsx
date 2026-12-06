"use client";
// "12 cards due · Review" above the composer when GET /edu/review/due has cards; opens the review overlay
// (/app?study=review). Quiet: nothing while loading, on errors, or when nothing is due.
import { useEffect, useState } from "react";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { ChatLink } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { LearnGlyph } from "../ui/glyphs";
import { useEdu } from "../ui/hooks";

/** `refresh` changes (e.g. when a study overlay closes) → refetch the count. */
export function DueChip({ refresh, className }: { refresh?: unknown; className?: string }) {
  const t = useT("app.learn.chat.dueChip");
  const edu = useEdu();
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    edu.reviewDue({ limit: 1 }).then((d) => { if (live) setN(d.counts.new + d.counts.learning + d.counts.review); }, () => { if (live) setN(0); });
    return () => { live = false; };
  }, [edu, refresh]);
  if (n <= 0) return null;
  return (
    <div className={cx("mx-auto mb-1 flex w-full max-w-[var(--col)]", className)}>
      <ChatLink href={studyHref("review")} data-testid="due-chip"
        className="chip vx-fade">
        <LearnGlyph name="cards" />
        <span>{t.rich("label", { count: n, dot: (c) => <span className="text-faint-text">{c}</span>, review: (c) => <span className="font-medium text-text">{c}</span> })}</span>
      </ChatLink>
    </div>
  );
}
