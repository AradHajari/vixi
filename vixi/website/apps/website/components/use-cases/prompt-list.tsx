"use client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { CopyChip } from "@/components/pages/copy-chip";
import { cx } from "@vixi/ui/lib/cx";

/** Example prompts as copyable rows. "Hey Vixi," is shown muted so the request reads first. */
export function PromptList({ prompts, className }: { prompts: readonly string[]; className?: string }) {
  const t = useT("useCasePage");
  return (
    <ul className={cx("grid gap-3", className)}>
      {prompts.map((p) => {
        const [, wake, rest] = /^(Hey Vixi,\s*)?(.*)$/.exec(p) ?? [];
        return (
          <li key={p}>
            <CopyChip
              text={p}
              label={t("copyPrompt", { prompt: p })}
              className="flex w-full items-center justify-between gap-5 rounded-[20px] bg-paper px-5 py-4 ring-1 ring-line transition-shadow duration-200 hover:ring-[color-mix(in_oklab,var(--line)_40%,var(--ink))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iris sm:px-6 sm:py-5"
              hintClassName="shrink-0"
            >
              <span className="text-[17px] leading-snug tracking-[-0.01em] text-ink sm:text-[18px]">
                {wake && <span className="text-muted">{wake}</span>}
                {rest}
              </span>
            </CopyChip>
          </li>
        );
      })}
    </ul>
  );
}
