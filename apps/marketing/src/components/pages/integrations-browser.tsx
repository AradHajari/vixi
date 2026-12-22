import { useDeferredValue, useId, useMemo, useRef, useState } from "react";

import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { type AppId, AppGlyph, appName, GLYPHS } from "../marketing/app-glyph";
import { LineIcon } from "../marketing/line-icon";

type ItemId = AppId | "memory";

/** Group ids are also page anchors: the menu links to `/integrations#code`. */
const GROUPS = {
  agents: ["claude", "codex", "opencode", "antigravity", "grok", "kiro", "pi", "muse", "fx", "acp"],
  code: ["github", "gitlab", "bitbucket", "azure", "forgejo", "gitea", "linear", "jira"],
  computer: ["chrome", "computer", "browser", "simulator", "terminal"],
  tools: ["memory", "mcp", "onepassword"],
} satisfies Record<string, ItemId[]>;

type GroupId = keyof typeof GROUPS;
const GROUP_IDS = Object.keys(GROUPS) as GroupId[];

const isApp = (id: ItemId): id is AppId => id in GLYPHS;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N} ]/gu, " ");

function Row({ id, name, line, how }: { id: ItemId; name: string; line: string; how: string }) {
  const t = useT("pages.integrations.search");
  return (
    <li className="icon-host flex min-h-[80px] items-center gap-4 px-5 py-4 sm:px-6">
      {isApp(id) ? <AppGlyph app={id} size={40} decorative /> : <LineIcon name={id} />}
      <div className="min-w-0 flex-1">
        <h3 className="text-[16px] font-semibold leading-tight tracking-[-0.012em] text-ink">
          {name}
        </h3>
        <p className="mt-1 text-[14.5px] leading-snug text-muted">{line}</p>
      </div>
      <p className="hidden max-w-[220px] shrink-0 text-end text-[13.5px] leading-snug text-muted md:block">
        <span className="sr-only">{t("how")}</span>
        {how}
      </p>
    </li>
  );
}

function IntegrationsBrowser() {
  const root = useT();
  const t = useT("pages.integrations");
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<GroupId | "all">("all");
  const query = useDeferredValue(search);
  const searchId = useId();
  const top = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    return GROUP_IDS.filter((id) => group === "all" || group === id)
      .map((id) => ({
        id,
        items: GROUPS[id]
          .map((item: ItemId) => {
            const [line, how] = t.raw<[string, string]>(`items.${item}`);
            const name = isApp(item) ? appName(root, item) : "Vixi Memory";
            return { id: item, name, line, how };
          })
          .filter((item) => {
            const text = normalize(`${item.name} ${item.line} ${item.how} ${t(`groups.${id}`)}`);
            return terms.every((term) => text.includes(term));
          }),
      }))
      .filter((entry) => entry.items.length > 0);
  }, [query, group, root, t]);
  const count = groups.reduce((sum, entry) => sum + entry.items.length, 0);

  /** Results change below the bar, so bring the top of the list into view when it is not. */
  const reveal = () => {
    const y = top.current?.getBoundingClientRect().top ?? 0;
    if (y >= 0 && y <= innerHeight * 0.6) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    top.current?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
  };

  return (
    <div ref={top} className="scroll-mt-14">
      <div className="sticky top-14 z-10 -mx-4 bg-mist/90 px-4 py-4 backdrop-blur-xl sm:mx-0 sm:px-0">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative w-full lg:max-w-[260px]">
            <label htmlFor={searchId} className="sr-only">
              {t("search.label")}
            </label>
            <svg
              viewBox="0 0 20 20"
              className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden
            >
              <circle cx="8.8" cy="8.8" r="5.6" />
              <path d="m13 13 4 4" />
            </svg>
            <input
              id={searchId}
              type="search"
              value={search}
              onChange={(event) => {
                if (!search) reveal();
                setSearch(event.target.value);
              }}
              placeholder={t("search.placeholder")}
              autoComplete="off"
              className="h-11 w-full rounded-full bg-paper pe-11 ps-11 text-[16px] text-ink ring-1 ring-line placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iris)] [&::-webkit-search-cancel-button]:appearance-none"
            />
            {search && (
              <button
                type="button"
                aria-label={t("search.clear")}
                onClick={() => setSearch("")}
                className="absolute end-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-mist hover:text-ink"
              >
                <svg
                  viewBox="0 0 16 16"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden
                >
                  <path d="m4 4 8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </div>
          <div
            role="group"
            aria-label={t("search.filter")}
            className="-mx-4 flex scroll-px-4 gap-1.5 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0.5 [&::-webkit-scrollbar]:hidden"
          >
            {(["all", ...GROUP_IDS] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={group === id}
                onClick={() => {
                  setGroup(id);
                  reveal();
                }}
                className={cx(
                  "h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-[14px] font-medium tracking-[-0.01em] transition-colors sm:h-9 sm:px-3.5",
                  group === id
                    ? "bg-ink text-[var(--ink-fg)]"
                    : "bg-paper text-ink ring-1 ring-line hover:bg-cloud",
                )}
              >
                {id === "all" ? t("search.all") : t(`groups.${id}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {t("search.shown", { count })}
      </p>

      {groups.length > 0 ? (
        <div className="mt-8 space-y-12 lg:mt-12 lg:space-y-16">
          {groups.map((entry) => (
            <section
              key={entry.id}
              id={entry.id}
              aria-labelledby={`${entry.id}-title`}
              className="grid scroll-mt-44 gap-4 lg:scroll-mt-36 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-10"
            >
              <div className="lg:pt-5">
                <h2
                  id={`${entry.id}-title`}
                  className="font-display text-[clamp(22px,2.2vw,26px)] font-semibold tracking-[-0.022em] text-ink"
                >
                  {t(`groups.${entry.id}`)}
                </h2>
                <p className="mt-1.5 max-w-[240px] text-[15px] leading-snug text-muted">
                  {t(`groupLines.${entry.id}`)}
                </p>
              </div>
              <ul className="divide-y divide-line overflow-hidden rounded-[24px] bg-paper ring-1 ring-line">
                {entry.items.map((item) => (
                  <Row key={item.id} {...item} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="mt-12 rounded-[28px] bg-paper p-10 text-center ring-1 ring-line">
          <p className="font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
            {t("search.emptyTitle")}
          </p>
          <p className="mx-auto mt-2 max-w-[460px] text-[16px] leading-relaxed text-muted">
            {t("search.emptyBody")}
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setGroup("all");
            }}
            className="btn-pill btn-pill-secondary mt-6"
          >
            {t("search.showAll")}
          </button>
        </div>
      )}
    </div>
  );
}

export const IntegrationsBrowserIsland = withIslandI18n(IntegrationsBrowser);
