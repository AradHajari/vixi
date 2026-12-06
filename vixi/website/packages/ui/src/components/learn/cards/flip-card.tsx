"use client";
// A flashcard that flips on click (and Space/Enter when focused). Used by review sessions, the deck page and the
// deck preview card in chat.
import type { Card } from "@hermes/protocol";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { Markdown } from "../../app/markdown";

export { clozeFaces, faces } from "./cloze";
import { faces } from "./cloze";

export function FlipCard({ card, flipped, onFlip, size = "lg", className, frontLabel, backLabel, footer }: {
  card: Pick<Card, "kind" | "front_md" | "back_md" | "choices">; flipped: boolean; onFlip: () => void;
  size?: "sm" | "lg"; className?: string; frontLabel?: string; backLabel?: string; footer?: React.ReactNode;
}) {
  const t = useT("app.learn.cards.flip");
  const f = faces(card);
  const lg = size === "lg";
  return (
    <div className={cx("lr-flip", className)} data-size={size}>
      <button
        type="button" onClick={onFlip} aria-pressed={flipped} data-testid="flip-card" data-flipped={flipped}
        aria-label={flipped ? t("showFront") : t("showAnswer")}
        className={cx("lr-flip-card focus-visible:outline-offset-4", lg ? "h-[min(48vh,400px)] min-h-[240px]" : "h-40")}
      >
        <span className="lr-flip-face" aria-hidden={flipped}>
          <span className="lr-flip-label">{frontLabel ?? t("term")}</span>
          <span className={cx("flex flex-1 items-center justify-center overflow-y-auto text-center font-semibold tracking-tight", lg ? "px-6 text-fs-22 leading-[1.3] sm:text-[26px]" : "px-4 text-fs-15 leading-snug")}>
            <Markdown text={f.front} className="prose-hermes [&_p]:my-1" />
          </span>
          {footer && !flipped && <span className="px-5 pb-4 text-center text-xs text-faint-text">{footer}</span>}
        </span>
        <span className="lr-flip-face lr-flip-back" aria-hidden={!flipped}>
          <span className="lr-flip-label">{backLabel ?? t("definition")}</span>
          <span className={cx("flex flex-1 items-center justify-center overflow-y-auto text-center", lg ? "px-6 pb-6 text-fs-18 leading-[1.5] sm:text-fs-20" : "px-3 pb-3 text-fs-13 leading-[18px]")}>
            <Markdown text={f.back} className="prose-hermes [&_p]:my-1" />
          </span>
        </span>
      </button>
    </div>
  );
}
