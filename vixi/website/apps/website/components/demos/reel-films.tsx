"use client";
/**
 * Hero reel v2: six scripted mini-films of COMBINED workflows (copy: demos.reel2.<film>). Every film has the same
 * shape, so the hero reads the same way each time:
 *   1. the request (on screen from the first frame),
 *   2. five step rows tick one after another, each with its app's icon; one of them is the memory trace (iris),
 *   3. the steps fold into a one-line strip (app icons + the memory chip) and a RESULT surface builds up,
 *   4. an approval that shows what you approve (rows + amount/limit), its button taps itself,
 *   5. the done line, then one follow-through line in another app.
 * Times are script ms (the clock plays them PACE x slower); a film lasts HERO_FILM_MS (~12 s script, ~17 s on screen).
 */
import { useContext, useState, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { AppTile, Ico, type AppKey } from "./icons";
import { ApprovalCard, Chip, Collapse, HiddenPane, HUES, Person, Spinner, cx } from "./kit";
import { engage } from "./hooks";
import { ENGINE_NAME } from "./code-term";
import type { DemoId } from "./types";

export type HeroFilm = { id: string; demo: DemoId; label: string; title: string; dur: number; sr: string; render: (lt: number, still: boolean) => ReactNode };

/** Script times (ms). `result` is when the steps fold away; the card builds up over ~1.9 s; the tap lands at `tap`. */
export const REEL2 = { first: 800, gap: 950, result: 5700, approve: 7500, tap: 9100, follow: 9900, dur: 12000 } as const;
export const HERO_FILM_MS = REEL2.dur;


type Glyph = AppKey | "weather" | "maps";

/** An app tile for a step: the app's own tile, or a plain glyph for the things that are not an app (weather, maps). */
function Tile({ k, size = 20 }: { k: Glyph; size?: number }) {
  if (k !== "weather" && k !== "maps") return <AppTile app={k} size={size} />;
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size, borderRadius: size * 0.28, background: "color-mix(in oklab, currentColor 7%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 13%, transparent)" }}>
      <Ico name={k === "weather" ? "sun" : "pin"} size={Math.round(size * 0.54)} />
    </span>
  );
}

type Def = {
  id: string; demo: DemoId; steps: Glyph[]; mem: number; follow: Glyph;
  res: (s: Translator, dt: number) => ReactNode;
};

const show = (dt: number, at: number) => dt >= at;
const POP = "dm-pop";
/** A result row: icon + two lines + a trailing node. */
function Row({ icon, title, sub, end, tone = "paper", className }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode; tone?: "paper" | "win"; className?: string }) {
  return (
    <div className={cx(POP, "flex min-w-0 items-center gap-2.5 rounded-[14px] border p-2", tone === "win" ? "border-transparent bg-(--d-paper) shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]" : "border-(--d-line) bg-(--d-paper)", className)}>
      {icon}
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        {sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}
      </div>
      {end}
    </div>
  );
}

const Stat = ({ k, v, className }: { k: string; v: ReactNode; className?: string }) => (
  <div className={cx("flex items-baseline justify-between gap-2 text-[12px]", className)}><span className="text-(--d-muted)">{k}</span><span className="truncate font-semibold tabular-nums">{v}</span></div>
);

/* ---------- the six results ---------- */

function CodeResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  const ENG: Array<{ e: "claude" | "codex"; tests: number; add: number; del: number; note: string; at: number }> = [
    { e: "claude", tests: 49, add: 14, del: 2, note: r("smaller"), at: 0 },
    { e: "codex", tests: 50, add: 61, del: 18, note: r("bigger"), at: 450 },
  ];
  const pick = show(dt, 1500);
  return (
    <div className="grid grid-cols-2 gap-2" data-reel-result="code">
      {ENG.map((x) => {
        const win = pick && x.e === "claude";
        // The other card is not dimmed (its small text must stay AA); the winner's ring and chip mark the pick.
        return (
          <div key={x.e} data-engine-card={x.e} data-chosen={win || undefined}
            className={cx(POP, "min-w-0 rounded-[14px] border p-2.5 dm-t", win ? "border-transparent bg-(--d-paper) shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]" : "border-(--d-line) bg-(--d-paper)")}>
            <div className="flex items-center gap-2"><AppTile app={x.e} size={22} /><p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{ENGINE_NAME[x.e]}</p></div>
            <div className="mt-2 space-y-1">
              {show(dt, x.at + 250) ? <Stat className="dm-fade" k={r("tests")} v={<span className="text-(--d-success-text)">{r("passed", { count: x.tests })}</span>} /> : <Stat k={r("tests")} v={<Spinner size={11} />} />}
              {show(dt, x.at + 650) ? <Stat className="dm-fade" k={r("diff")} v={<span dir="ltr"><span className="text-(--d-success-text)">+{x.add}</span> <span className="text-(--d-danger-text)">−{x.del}</span></span>} /> : <Stat k={r("diff")} v="–" />}
            </div>
            <div className="mt-2 flex h-[22px] items-center">
              {pick && (win ? <Chip tone="success" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{r("pick")}</Chip> : <Chip className="dm-fade">{x.note}</Chip>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HangoutResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  const hues = [HUES.violet, HUES.mint, HUES.peach, HUES.sky, HUES.rose];
  return (
    <div className="flex flex-col gap-2" data-reel-result="hangout">
      <div className={cx(POP, "flex items-center gap-2")}>
        <span className="flex -space-x-1.5">{[0, 1, 2, 3, 4].map((i) => <Person key={i} name={r(`people.${i}`)} hue={hues[i]} size={24} className="ring-2 ring-(--d-paper)" />)}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-(--d-success-text)"><Ico name="check" size={12} stroke={2.6} className="me-1 inline" />{r("free")}</span>
      </div>
      {show(dt, 500) && (
        <div className={cx(POP, "flex flex-wrap items-center gap-1.5")}>
          <Chip tone="warn"><Ico name="sun" size={11} />{r("weather")}</Chip>
          {show(dt, 800) && [0, 1, 2].map((i) => <Chip key={i} tone="iris" className="dm-pop">{r(`tags.${i}`)}</Chip>)}
        </div>
      )}
      {show(dt, 1300) && (
        <Row tone="win" icon={<AppTile app="ideas" size={28} />} title={r("place")} sub={`${r("placeSub")} · ${r("more")}`} end={<Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{r("best")}</Chip>} />
      )}
    </div>
  );
}

function DinnerResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  return (
    <div className="flex flex-col gap-2" data-reel-result="dinner">
      <Row icon={<AppTile app="food" size={28} />} title={r("dinner")} sub={r("dinnerSub")} end={<Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{r("safe")}</Chip>} />
      {show(dt, 600) && <Row icon={<AppTile app="card" size={28} />} title={r("gift")} sub={r("giftSub")} end={<Chip tone="iris"><Ico name="bookmark" size={11} />{r("said")}</Chip>} />}
    </div>
  );
}

function TripResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  return (
    <div className="flex flex-col gap-2" data-reel-result="trip">
      <Row icon={<AppTile app="flights" size={28} />} title={r("flight")} sub={r("flightSub")} end={<span className="text-[14px] font-semibold tabular-nums">{r("price")}</span>} />
      {show(dt, 600) && (
        <div className={cx(POP, "flex items-center gap-1.5 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2")}>
          <AppTile app="calendar" size={28} />
          <div className="grid min-w-0 flex-1 grid-cols-4 gap-1">
            {[0, 1, 2, 3].map((i) => <span key={i} className="rounded-[8px] bg-(--d-success-soft) px-1 py-1 text-center text-[11.5px] font-medium leading-[14px] text-(--d-success-text)">{r(`days.${i}`)}</span>)}
          </div>
          <span className="shrink-0 text-[11.5px] text-(--d-muted)">{r("free")}</span>
        </div>
      )}
      {show(dt, 1200) && <Row icon={<Tile k="maps" size={28} />} title={r("hotel")} sub={r("hotelSub")} end={<Chip tone="iris"><Ico name="doc" size={11} />{r("plan")}</Chip>} />}
    </div>
  );
}

function ShopResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  const bars = [38, 52, 44, 70, 58, 86, 100];
  return (
    <div className="flex flex-col gap-2" data-reel-result="shop">
      <div className={cx(POP, "flex items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2.5")}>
        <AppTile app="store" size={28} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[11.5px] text-(--d-muted)">{r("sales")}</p>
          <p className="text-[16px] font-semibold tabular-nums tracking-[-0.01em]">{r("amount")} <span className="text-[12px] font-medium text-(--d-success-text)">{r("delta")}</span></p>
        </div>
        <div className="flex h-9 items-end gap-[3px]" aria-hidden>
          {bars.map((h, i) => <span key={i} className="w-[7px] rounded-[2px] bg-(--d-ink) dm-t-slow" style={{ height: show(dt, 150 + i * 60) ? `${h}%` : "6%", opacity: i === 6 ? 0.9 : 0.28 }} />)}
        </div>
      </div>
      {show(dt, 900) && (
        <div className={cx(POP, "rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2.5")}>
          <p className="flex items-center justify-between text-[11.5px] text-(--d-muted)"><span>{r("low")}</span><span>{r("order")}</span></p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {[0, 1, 2].map((i) => show(dt, 1100 + i * 250) && <Chip key={i} tone="warn" className="dm-pop">{r(`items.${i}`)}</Chip>)}
          </div>
        </div>
      )}
    </div>
  );
}

function AirportResult({ s, dt }: { s: Translator; dt: number }) {
  const r = s.sub("res");
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1.15fr)] items-center gap-2" data-reel-result="airport">
      <div className={cx(POP, "min-w-0 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2.5")}>
        <AppTile app="mac" size={26} />
        <p className="mt-2 truncate text-[12.5px] font-semibold">{r("file")}</p>
        <p className="truncate text-[11px] text-(--d-muted)">{r("where")}</p>
      </div>
      <Ico name="chevron" size={16} className={cx("text-(--d-muted) rtl:rotate-180 dm-t", show(dt, 700) ? "opacity-100" : "opacity-0")} />
      {show(dt, 900) ? (
        <div className={cx(POP, "min-w-0 rounded-[14px] border border-transparent bg-(--d-paper) p-2.5 shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]")}>
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[11px] font-medium text-(--d-muted)">{r("pass")}</p>
            <span aria-hidden className="grid size-7 shrink-0 grid-cols-4 gap-px rounded-[4px] bg-(--d-ink) p-[3px]">{Array.from({ length: 16 }, (_, i) => <span key={i} className={cx("rounded-[1px]", [0, 2, 3, 5, 6, 9, 10, 12, 15].includes(i) ? "bg-(--d-paper)" : "bg-transparent")} />)}</span>
          </div>
          <p className="mt-1 truncate text-[13px] font-semibold">{r("route")}</p>
          <p className="truncate text-[11px] text-(--d-muted)">{r("gate")} · {r("boards")} · {r("seat")}</p>
        </div>
      ) : <span />}
    </div>
  );
}

const DEFS: Def[] = [
  { id: "code", demo: "code", steps: ["slack", "claude", "terminal", "memory", "github"], mem: 3, follow: "slack", res: (s, dt) => <CodeResult s={s} dt={dt} /> },
  { id: "hangout", demo: "ideas", steps: ["whatsapp", "calendar", "weather", "memory", "maps"], mem: 3, follow: "whatsapp", res: (s, dt) => <HangoutResult s={s} dt={dt} /> },
  { id: "dinner", demo: "memory", steps: ["whatsapp", "calendar", "memory", "food", "card"], mem: 2, follow: "calendar", res: (s, dt) => <DinnerResult s={s} dt={dt} /> },
  { id: "trip", demo: "travel", steps: ["calendar", "flights", "memory", "maps", "ideas"], mem: 2, follow: "calendar", res: (s, dt) => <TripResult s={s} dt={dt} /> },
  { id: "shop", demo: "shopping", steps: ["store", "drive", "memory", "gmail", "card"], mem: 2, follow: "slack", res: (s, dt) => <ShopResult s={s} dt={dt} /> },
  { id: "airport", demo: "devices", steps: ["mac", "files", "calendar", "memory", "flights"], mem: 3, follow: "calendar", res: (s, dt) => <AirportResult s={s} dt={dt} /> },
];

/* ---------- one film ---------- */

function Film({ def, s, at, still }: { def: Def; s: Translator; at: number; still: boolean }) {
  const tr = useT("demos.reel2");
  const stepsLabel = useT("demos.reel")("steps");
  const n = def.steps.length;
  const folded = at >= REEL2.result;
  // Click the folded "N steps" line to look at the steps again (the list drops down under it and pushes the cards down; the scene scrolls).
  const [peek, setPeek] = useState(false);
  const hidden = useContext(HiddenPane);
  const dt = still ? 1e6 : at - REEL2.result;
  const stepAt = (i: number) => REEL2.first + i * REEL2.gap;
  const memLabel = s(`steps.${def.mem}`);
  const apprIn = at >= REEL2.approve;
  const apprDt = at - REEL2.approve;
  const a = s.sub("appr");
  return (
    <>
      <p className="ms-auto max-w-[92%] shrink-0 text-pretty rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14.5px] leading-[20px] text-(--d-on-ink) sm:max-w-[88%] sm:px-4 sm:py-2 sm:text-[15.5px] sm:leading-[21px]">{s("request")}</p>

      <Collapse open={!folded} className="shrink-0">
        <ul className="flex flex-col gap-1 pb-0.5" aria-label={stepsLabel} data-reel-steps>
          {def.steps.map((g, i) => {
            if (at < stepAt(i)) return null;
            const done = at >= stepAt(i) + REEL2.gap - 80;
            const mem = i === def.mem;
            return (
              <li key={i} data-ci data-mem={mem || undefined} className={cx("dm-pop flex h-[30px] items-center gap-2.5 bg-transparent px-1 text-[13.5px] font-medium dm-t", done ? "text-(--d-success-text)" : "text-(--d-ink)")}>
                <Tile k={mem ? "memory" : g} size={20} />
                <span className="min-w-0 flex-1 truncate">{s(`steps.${i}`)}</span>
                {done ? <Ico name="check" size={14} stroke={2.6} className="shrink-0" /> : <Spinner size={12} className="shrink-0 text-(--d-muted)" />}
              </li>
            );
          })}
        </ul>
      </Collapse>
      <Collapse open={folded} className="shrink-0">
        <button type="button" tabIndex={hidden ? -1 : undefined} aria-expanded={peek} onClick={(e) => { engage(e.currentTarget); setPeek((p) => !p); }} data-reel-strip data-steps-toggle
          className="-ms-1 flex h-[26px] w-full items-center gap-1.5 rounded-lg px-1 text-[12.5px] font-medium text-(--d-success-text) transition-opacity hover:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--d-iris)">
          <Ico name="chevron" size={13} stroke={2.4} className={cx("shrink-0 transition-transform duration-200 rtl:-scale-x-100", peek && "rotate-90 rtl:rotate-90")} />
          <span className="flex shrink-0 -space-x-1 max-[430px]:hidden">{def.steps.map((g, i) => <span key={i} className="rounded-[6px] bg-(--d-paper) ring-2 ring-(--d-paper)"><Tile k={i === def.mem ? "memory" : g} size={20} /></span>)}</span>
          <span className="shrink-0">{tr("stepsN", { n })}</span>
          <Chip tone="iris" className="ms-auto min-w-0 max-w-[78%] min-[431px]:max-w-[62%]"><Ico name="bookmark" size={11} className="shrink-0" /><span className="truncate">{memLabel}</span></Chip>
        </button>
      </Collapse>
      <Collapse open={folded && peek} className="shrink-0">
        <ul className="flex flex-col gap-1 pb-0.5" aria-label={stepsLabel} data-reel-steps-list>
          {def.steps.map((g, i) => {
            if (at < stepAt(i)) return null;
            const done = at >= stepAt(i) + REEL2.gap - 80;
            const mem = i === def.mem;
            return (
              <li key={i} data-ci data-mem={mem || undefined} className={cx("dm-pop flex h-[30px] items-center gap-2.5 bg-transparent px-1 text-[13.5px] font-medium dm-t", done ? "text-(--d-success-text)" : "text-(--d-ink)")}>
                <Tile k={mem ? "memory" : g} size={20} />
                <span className="min-w-0 flex-1 truncate">{s(`steps.${i}`)}</span>
                {done ? <Ico name="check" size={14} stroke={2.6} className="shrink-0" /> : <Spinner size={12} className="shrink-0 text-(--d-muted)" />}
              </li>
            );
          })}
        </ul>
      </Collapse>

      {folded && <div className={cx("shrink-0", !still && "dm-reel-card")}>{def.res(s, dt)}</div>}

      {apprIn && (
        <div className="shrink-0" data-reel-approval>
          <ApprovalCard t={still ? 1e6 : apprDt} at={0} approveAt={REEL2.tap - REEL2.approve} kind={a("kind")} title={a("title")}
            rows={[[a("k0"), a("v0")], [a("k1"), a("v1")]]} allowLabel={a("allow")} doneLabel={a("done")} />
          {(still || at >= REEL2.follow) && (
            <p data-reel-follow className="dm-pop mt-2 flex items-center gap-2 px-1 text-[13px] font-medium text-(--d-success-text)">
              <Tile k={def.follow} size={20} /><span className="min-w-0 truncate">{s("follow")}</span>
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** How many films the hero reel plays. */
export const HERO_FILM_COUNT = DEFS.length;

export function heroFilms(tr: Translator): HeroFilm[] {
  return DEFS.map((def) => {
    const s = tr.sub(`demos.reel2.${def.id}`);
    return {
      id: `hero.${def.id}`, demo: def.demo, label: s("label"), title: s("request"), dur: REEL2.dur,
      sr: tr("demos.reel.srScene", { label: s("label"), request: s("request"), steps: [0, 1, 2, 3, 4].map((i) => s(`steps.${i}`)).join(". ") }),
      render: (lt, still) => <Film def={def} s={s} at={lt} still={still} />,
    };
  });
}
