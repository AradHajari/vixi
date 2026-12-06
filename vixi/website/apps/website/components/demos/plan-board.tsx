import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico } from "./icons";
import { HUES, Person, Spinner, cx } from "./kit";

/**
 * The planning board of the "Ideas" demos: a group's availability, the criteria Vixi derived (each tagged with where
 * it came from), the options scored against them, and the booking once you approve. One component, driven by data
 * (copy in messages, look + cue times in the scene), so every ideas scenario builds the same board with its own story.
 */

export type PlanSrc = "chat" | "calendar" | "weather" | "memory" | "maps";
const SRC: Record<PlanSrc, { icon: string; tone: string }> = {
  chat: { icon: "bubble", tone: "#1db46f" },
  calendar: { icon: "calendar", tone: "#3aa6ee" },
  weather: { icon: "sun", tone: "#f08a4b" },
  memory: { icon: "bookmark", tone: "#7b6cf2" },
  maps: { icon: "pin", tone: "#e5484d" },
};
const PEOPLE_HUES = [HUES.violet, HUES.mint, HUES.peach, HUES.sky, HUES.rose, HUES.sand];

export type PlanSpot = { title: string; desc: string; dist: string; price: string; rating: string };
export type PlanCopy = {
  people: string[];
  caption: { reading: string; resolved: string; told: string };
  context: string;
  tags: string[];
  spots: PlanSpot[];
  booked: string;
};
/** What the copy cannot say: where each tag came from, which tags each spot meets, icons, and the winner. */
export type PlanLook = { contextSrc: PlanSrc; tagSrc: PlanSrc[]; hits: boolean[][]; icons: string[]; tones: string[]; best: number };
export type PlanCues = {
  people: number; checks: number[]; resolved: number; context: number; tags: number[];
  spots: number[]; best: number; approve: number; allow: number; booked: number; reply: number; told: number; done: number;
};

/** Cue times (ms, from `S` = when Vixi starts) so every board builds at the same calm pace. */
export function planCues(S: number, people: number, tags: number): PlanCues {
  const checks = Array.from({ length: people }, (_, i) => S + 1200 + i * 250);
  const resolved = checks[people - 1] + 400;
  const context = resolved + 800;
  const tagAt = Array.from({ length: tags }, (_, i) => context + 600 + i * 550);
  const s0 = tagAt[tags - 1] + 900;
  const spots = [s0, s0 + 350, s0 + 700];
  const best = spots[2] + 1000;
  const approve = best + 600;
  const allow = approve + 1900;
  return { people: S + 700, checks, resolved, context, tags: tagAt, spots, best, approve, allow, booked: allow + 200, reply: allow + 400, told: allow + 1100, done: allow + 2200 };
}

const on = (t: number, at: number) => t >= at;
const rise = (v: boolean) => cx("dm-t", v ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0");

function SrcDot({ src, size = 14 }: { src: PlanSrc; size?: number }) {
  const tr = useT("demos.plan");
  const s = SRC[src];
  return (
    <span title={tr(`src.${src}`)} className="inline-flex shrink-0 items-center justify-center rounded-full"
      style={{ width: size, height: size, color: s.tone, background: `color-mix(in oklab, ${s.tone} 16%, transparent)` }}>
      <Ico name={s.icon} size={Math.round(size * 0.66)} stroke={2.2} />
    </span>
  );
}

/** One criteria chip: source glyph + label. Memory-derived ones are tinted so the memory trace stands out. */
function TagChip({ src, children, shown, context }: { src: PlanSrc; children: string; shown: boolean; context?: boolean }) {
  return (
    <li className={cx("inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border py-[3px] ps-1 pe-2.5 text-[11.5px] font-medium leading-[16px]",
      shown ? "dm-pop" : "opacity-0",
      context ? "border-transparent bg-(--d-mist) text-(--d-muted)" : src === "memory" ? "border-transparent bg-(--d-iris-soft) text-(--d-iris-text)" : "border-(--d-line) bg-(--d-paper) text-(--d-ink)")}>
      <SrcDot src={src} />{children}
    </li>
  );
}

function Tick({ hit, label }: { hit: boolean; label: string }) {
  return (
    <li className={cx("inline-flex items-center gap-0.5 whitespace-nowrap rounded-full py-px ps-1 pe-1.5 text-[10.5px] font-medium leading-[15px]",
      hit ? "bg-(--d-success-soft) text-(--d-success-text)" : "bg-(--d-mist) text-(--d-muted) line-through decoration-(--d-muted)/60")}>
      <Ico name={hit ? "check" : "x"} size={9} stroke={2.6} />{label}
    </li>
  );
}

function SpotCard({ spot, i, copy, look, t, cues, chat, className }: {
  spot: PlanSpot; i: number; copy: PlanCopy; look: PlanLook; t: number; cues: PlanCues; chat?: boolean; className?: string;
}) {
  const tr = useT("demos.plan");
  const hits = look.hits[i];
  const n = hits.filter(Boolean).length;
  const m = copy.tags.length;
  const winner = i === look.best;
  const decided = on(t, cues.best);
  const booked = winner && on(t, cues.booked);
  const meta = [spot.dist, spot.price, spot.rating && `★ ${spot.rating}`].filter(Boolean).join(" · ");
  return (
    <li className={cx("flex flex-col justify-center gap-1.5 rounded-[14px] border bg-(--d-paper) px-2.5 py-1.5 @3xl:px-3 @3xl:py-2.5",
      chat ? "dm-card-in" : rise(on(t, cues.spots[i])),
      decided && winner ? "dm-sel border-transparent" : "border-(--d-line)",
      decided && !winner && "opacity-50 saturate-50", className)}>
      <div className="flex items-center gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] @3xl:size-8"
          style={{ color: look.tones[i], background: `color-mix(in oklab, ${look.tones[i]} 14%, transparent)` }}>
          <Ico name={look.icons[i]} size={16} />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold">
            <span className="truncate">{spot.title}</span>
            {winner && decided && (
              <span className="dm-pop inline-flex shrink-0 items-center gap-0.5 rounded-full bg-(--d-iris-soft) px-1.5 py-px text-[10.5px] font-semibold text-(--d-iris-text)">
                <Ico name="check" size={9} stroke={2.8} />{tr("best")}
              </span>
            )}
          </p>
          <p className={cx("mt-0.5 truncate text-[11.5px]", booked && !chat ? "text-(--d-success-text) @3xl:text-(--d-muted)" : "text-(--d-muted)")}>
            {booked && !chat && <span className="font-medium @3xl:hidden">{tr("booked")} · {copy.booked}</span>}
            <span className={cx(booked && !chat && "@max-3xl:hidden")}>{spot.desc}<span className="@max-3xl:hidden"> · {meta}</span></span>
          </p>
        </div>
        <span className={cx("shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
          n === m ? "bg-(--d-success-soft) text-(--d-success-text)" : "bg-(--d-mist) text-(--d-muted)")}>
          <span className="@3xl:hidden">{n}/{m}</span><span className="hidden @3xl:inline">{tr("match", { n, m })}</span>
        </span>
      </div>
      <div className={cx("dm-stack", !chat && "@max-3xl:hidden!")}>
        <ul className={cx("flex flex-wrap gap-1", booked && "is-off")}>
          {copy.tags.map((tag, j) => <Tick key={tag} hit={hits[j]} label={tag} />)}
        </ul>
        {winner && (
          <p className={cx("flex min-w-0 items-center gap-1.5 rounded-[9px] bg-(--d-success-soft) px-2 py-1 text-[11.5px] leading-[16px] text-(--d-success-text)", !booked && "is-off")}>
            <Ico name="check" size={12} stroke={2.6} className="shrink-0" />
            <span className="min-w-0"><b className="font-semibold">{tr("booked")}</b> · {copy.booked}</span>
          </p>
        )}
      </div>
    </li>
  );
}

function Caption({ copy, t, cues }: { copy: PlanCopy; t: number; cues: PlanCues }) {
  const told = on(t, cues.told);
  const resolved = on(t, cues.resolved);
  const pill = "inline-flex items-center gap-1 rounded-[10px] px-2 py-0.5 text-[11.5px] font-medium leading-[16px]";
  return (
    <div className="dm-stack ms-auto min-w-0 flex-1 justify-items-end text-end">
      <span className={cx(pill, "text-(--d-muted)", resolved && "is-off")}><Spinner size={11} />{copy.caption.reading}</span>
      <span className={cx(pill, "bg-(--d-success-soft) text-(--d-success-text)", (!resolved || told) && "is-off")}><Ico name="calendar" size={12} stroke={2.2} className="shrink-0" />{copy.caption.resolved}</span>
      <span className={cx(pill, "bg-(--d-success-soft) text-(--d-success-text)", !told && "is-off")}><Ico name="check" size={12} stroke={2.4} className="shrink-0" />{copy.caption.told}</span>
    </div>
  );
}

export function PlanBoard({ t, copy, look, cues, title, sub, date }: { t: number; copy: PlanCopy; look: PlanLook; cues: PlanCues; title: string; sub: string; date: string }) {
  const tr = useT("demos.plan");
  const used = Array.from(new Set<PlanSrc>([look.contextSrc, ...look.tagSrc]));
  const label = "hidden text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--d-muted) @3xl:block";
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-cloud)">
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-(--d-line) bg-(--d-paper) px-3.5 @3xl:h-11">
        <AppTile app="ideas" size={22} />
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{title} <span className="font-normal text-(--d-muted)">· {sub}</span></p>
        <span className="shrink-0 text-[11.5px] text-(--d-muted)">{date}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden p-2 @3xl:gap-2.5 @3xl:p-4">
        {/* 1. the group, each calendar read */}
        <section className={cx("flex shrink-0 items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) px-2.5 py-1.5 @3xl:px-3 @3xl:py-2", rise(on(t, cues.people)))} aria-label={tr("group")}>
          <ul className="flex shrink-0 gap-1.5 @3xl:gap-2.5">
            {copy.people.map((name, i) => (
              <li key={name} className="flex flex-col items-center gap-0.5 @3xl:min-w-9">
                <span className="relative">
                  <Person name={name} hue={PEOPLE_HUES[i % PEOPLE_HUES.length]} size={26} />
                  <span className={cx("absolute -bottom-0.5 -end-1 inline-flex size-3.5 items-center justify-center rounded-full border-2 border-(--d-paper) bg-(--d-go) text-white dm-t",
                    on(t, cues.checks[i]) ? "scale-100 opacity-100" : "scale-50 opacity-0")}>
                    <Ico name="check" size={8} stroke={3.2} />
                  </span>
                </span>
                <span className="hidden text-[10.5px] leading-[13px] text-(--d-muted) @3xl:block">{name}</span>
              </li>
            ))}
          </ul>
          <Caption copy={copy} t={t} cues={cues} />
        </section>

        {/* 2. what Vixi found out, and where from */}
        <section className="shrink-0">
          <div className={cx("mb-1.5 items-center justify-between gap-2", label, "@3xl:flex")}>
            <span>{tr("looksFor")}</span>
            <span className="flex items-center gap-2 normal-case tracking-normal">
              {used.map((s) => <span key={s} className="inline-flex items-center gap-1 text-[10.5px] font-medium"><SrcDot src={s} size={12} />{tr(`src.${s}`)}</span>)}
            </span>
          </div>
          <ul className="flex flex-wrap gap-1.5">
            <TagChip src={look.contextSrc} shown={on(t, cues.context)} context>{copy.context}</TagChip>
            {copy.tags.map((tag, i) => <TagChip key={tag} src={look.tagSrc[i]} shown={on(t, cues.tags[i])}>{tag}</TagChip>)}
          </ul>
        </section>

        {/* 3 + 4. the options scored against them, then the booking */}
        <section className="flex min-h-0 flex-1 flex-col gap-1.5">
          <p className={label}>{tr("options")}</p>
          <ul className="flex min-h-0 flex-1 flex-col gap-1.5 @3xl:gap-2">
            {copy.spots.map((spot, i) => <SpotCard key={spot.title} spot={spot} i={i} copy={copy} look={look} t={t} cues={cues} className="@3xl:min-h-0 @3xl:flex-1" />)}
          </ul>
        </section>
      </div>
    </div>
  );
}

/** The phone has no surface beside the chat: the criteria and the winning option, stacked, in the thread. */
export function PlanChatBlock({ t, copy, look, cues }: { t: number; copy: PlanCopy; look: PlanLook; cues: PlanCues }) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-wrap gap-1.5">
        <TagChip src={look.contextSrc} shown context>{copy.context}</TagChip>
        {copy.tags.map((tag, i) => <TagChip key={tag} src={look.tagSrc[i]} shown>{tag}</TagChip>)}
      </ul>
      <ul><SpotCard spot={copy.spots[look.best]} i={look.best} copy={copy} look={look} t={t} cues={{ ...cues, spots: cues.spots.map(() => -1) }} chat /></ul>
    </div>
  );
}
