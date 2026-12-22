import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { LearnMore } from "../marketing/section";
import { Demo } from "./demo";
import type { SceneId } from "./scenes";

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const TABS = [
  { scene: "memory", href: "/memory" },
  { scene: "pullRequests", href: "/use-cases/pull-requests" },
  { scene: "chrome", href: "/chrome" },
  { scene: "computer", href: "/computer" },
  { scene: "handoff", href: "/docs/portable-handoffs" },
] as const satisfies ReadonlyArray<{ scene: SceneId; href: string }>;

/** Tabs over one demo window. Untouched, each film hands over to the next. */
function Showcase() {
  const t = useT("demos.scenes");
  const label = useT("demos.showcase");
  const base = useId();
  const [index, setIndex] = useState(0);
  const [hover, setHover] = useState<number>();
  /** Bumps on every pick, so picking the open tab replays it. */
  const [run, setRun] = useState(0);
  const row = useRef<HTMLDivElement>(null);
  const glass = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = TABS[index]!;
  const target = hover ?? index;

  useClientLayoutEffect(() => {
    const tabs = row.current;
    const capsule = glass.current;
    if (!tabs || !capsule) return;
    const place = () => {
      const tab = tabs.querySelectorAll<HTMLElement>("[role=tab]")[target];
      if (!tab) return;
      capsule.style.transform = `translate3d(${tab.offsetLeft}px,0,0)`;
      capsule.style.width = `${tab.offsetWidth}px`;
      if (capsule.dataset.ready === undefined)
        requestAnimationFrame(() => {
          capsule.dataset.ready = "";
        });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [target]);

  useEffect(() => {
    const tabs = row.current;
    const tab = tabs?.querySelectorAll<HTMLElement>("[role=tab]")[index];
    if (!tabs || !tab) return;
    tabs.scrollTo({
      left: tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2,
      behavior: "smooth",
    });
  }, [index]);

  const show = (next: number) => {
    setIndex((next + TABS.length) % TABS.length);
    setRun(run + 1);
  };
  const select = (next: number, focus = false) => {
    const to = (next + TABS.length) % TABS.length;
    show(to);
    if (focus) row.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
    const rect = panel.current?.getBoundingClientRect();
    if (rect && (rect.top < 64 || rect.bottom > window.innerHeight))
      panel.current?.scrollIntoView({
        block: rect.height + 72 > window.innerHeight ? "start" : "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const targets: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: TABS.length - 1,
    };
    const to = targets[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(to, true);
  };

  return (
    <div className="dm w-full">
      <div className="flex justify-center">
        <div
          ref={row}
          role="tablist"
          aria-label={label("tabs")}
          onKeyDown={onKeyDown}
          onPointerLeave={() => setHover(undefined)}
          className="dm-tabs flex max-w-full gap-1 overflow-x-auto rounded-full bg-(--d-mist) p-1"
        >
          <span ref={glass} aria-hidden className="dm-glass" />
          {TABS.map(({ scene }, i) => (
            <button
              key={scene}
              type="button"
              role="tab"
              id={`${base}-tab-${i}`}
              aria-selected={i === index}
              aria-controls={`${base}-panel`}
              tabIndex={i === index ? 0 : -1}
              onClick={() => select(i)}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setHover(i);
              }}
              className={cx(
                "dm-tab inline-flex h-11 shrink-0 items-center rounded-full px-4 text-[14px] font-medium transition-colors duration-500 ease-out sm:h-9",
                i === target ? "text-(--d-ink)" : "text-(--d-muted)",
              )}
            >
              {t(`${scene}.tab`)}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={panel}
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-tab-${index}`}
        className="mt-6 scroll-mt-20 @3xl:mt-8"
      >
        <Demo
          key={`${active.scene}-${run}`}
          scene={active.scene}
          fresh={run > 0}
          onEnd={() => show(index + 1)}
        />
        <p className="mt-5 text-center">
          <LearnMore href={active.href} aria-label={t(`${active.scene}.learnMore`)} />
        </p>
      </div>
    </div>
  );
}

export const ShowcaseIsland = withIslandI18n(Showcase);
