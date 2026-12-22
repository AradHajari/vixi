import { useT } from "../../ui/i18n/provider";
import { richLink } from "../../ui/link";
import { cx } from "../../ui/cx";
import { Reveal } from "./reveal";

/** `<link>` in an answer goes to the entry's `href`. */
export interface FaqEntry {
  q: string;
  a: string;
  href?: string;
}

/** Reads its entries from the message list at `namespace`. */
export function Faq({ namespace, className }: { namespace: string; className?: string }) {
  const t = useT(namespace);
  return (
    <Reveal inner className={cx("lp-faq border-t border-line", className)}>
      {t.raw<FaqEntry[]>("").map((entry, i) => (
        <details key={entry.q} className="border-b border-line">
          <summary className="flex cursor-pointer items-center justify-between gap-6 py-6 text-start">
            <h3 className="font-display text-[19px] font-semibold leading-snug tracking-[-0.016em] sm:text-[21px]">
              {entry.q}
            </h3>
            <span
              aria-hidden
              className="lp-plus inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-paper text-ink ring-1 ring-line"
            >
              <svg
                viewBox="0 0 16 16"
                className="size-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M8 2.5v11M2.5 8h11" />
              </svg>
            </span>
          </summary>
          <div className="body-lg max-w-[760px] pb-7 pe-12 text-muted">
            {t.rich(`${i}.a`, {
              link: entry.href ? richLink(entry.href, "link-more") : (text) => text,
            })}
          </div>
        </details>
      ))}
    </Reveal>
  );
}
