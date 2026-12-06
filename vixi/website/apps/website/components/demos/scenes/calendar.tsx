import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, HUES, Person, cx, sendAt } from "../kit";
import { localized } from "../i18n";
import { HOLD, type Scene } from "./types";

export const calendar = localized((tr): Scene => {
const s = tr.sub("demos.scenes.calendar");
const prompt = s("prompt");
const S = sendAt(prompt);
const T = { mine: S + 700, others: S + 1900, before10: S + 3200, slots: S + 4200, text: S + 4300, chips: S + 5600, pick: S + 6800, approve: S + 7100, invite: S + 8800, land: S + 9500, reply: S + 9700, done: S + 11100 };

const DAYS = s.raw<string[]>("days");
const START = 9, END = 17;
type Ev = { d: number; s: number; e: number; label?: string };
const MINE: Ev[] = [
  { d: 0, s: 9, e: 10, label: s("mine.0") }, { d: 0, s: 13, e: 14, label: s("mine.1") }, { d: 1, s: 11.5, e: 12.5, label: s("mine.2") },
  { d: 1, s: 9, e: 11, label: s("mine.3") }, { d: 1, s: 15, e: 16, label: s("mine.4") }, { d: 4, s: 12, e: 13, label: s("mine.5") },
];
const SAM: Ev[] = [{ d: 0, s: 10, e: 12 }, { d: 1, s: 13, e: 15 }, { d: 2, s: 14.5, e: 16 }, { d: 3, s: 10, e: 11 }, { d: 4, s: 9, e: 12 }];
const PRIYA: Ev[] = [{ d: 0, s: 14, e: 16 }, { d: 1, s: 9, e: 10.5 }, { d: 2, s: 15, e: 16 }, { d: 3, s: 11.5, e: 13 }, { d: 4, s: 13, e: 16 }];
const SLOTS: Ev[] = [{ d: 2, s: 10, e: 11, label: s("slots.0") }, { d: 3, s: 13, e: 14, label: s("slots.1") }, { d: 1, s: 16, e: 17, label: s("slots.2") }];

const pos = (ev: Ev) => ({
  insetInlineStart: `${(ev.d / 5) * 100}%`, width: `${100 / 5}%`,
  top: `${((ev.s - START) / (END - START)) * 100}%`, height: `${((ev.e - ev.s) / (END - START)) * 100}%`,
});

function Surface({ t }: { t: number }) {
  const showOthers = t >= T.others;
  const landed = t >= T.land;
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="calendar" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold">{s("title")} <span className="font-normal text-(--d-muted)">· {s("range")}</span></p>
        <span className={cx("flex items-center gap-1 dm-t", showOthers ? "opacity-100" : "opacity-0")}>
          <Person name={s("sam")} hue={HUES.sky} size={20} />
          <Person name={s("priya")} hue={HUES.peach} size={20} />
        </span>
      </div>
      <div className="flex shrink-0 border-b border-(--d-line) ps-8 text-[10.5px] font-medium text-(--d-muted) @3xl:ps-10 @3xl:text-[11.5px]">
        {DAYS.map((d) => <div key={d} className="flex-1 py-1.5 text-center">{d}</div>)}
      </div>
      <div className="relative min-h-0 flex-1 ps-8 @3xl:ps-10">
        {/* hour lines */}
        {Array.from({ length: END - START }, (_, i) => (
          <div key={i} className="absolute inset-x-0 border-t border-(--d-line)" style={{ top: `${(i / (END - START)) * 100}%` }}>
            <span className="absolute start-1 -translate-y-1/2 bg-(--d-paper) pe-1 text-[9.5px] tabular-nums text-(--d-muted) @3xl:start-1.5 @3xl:text-[10.5px]">{((START + i - 1) % 12) + 1}</span>
          </div>
        ))}
        <div className="absolute inset-y-0 start-8 end-0 @3xl:start-10">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="absolute inset-y-0 border-s border-(--d-line)" style={{ insetInlineStart: `${((i + 1) / 5) * 100}%` }} />)}
          {/* not before 10 */}
          <div className={cx("absolute inset-x-0 top-0 flex items-center justify-end bg-(--d-mist) pe-2 dm-t-slow", t >= T.before10 ? "opacity-100" : "opacity-0")} style={{ height: `${(1 / (END - START)) * 100}%` }}>
            <span className="text-[10px] font-medium text-(--d-muted)">{s("notBefore")}</span>
          </div>
          {MINE.map((ev, i) => (
            <div key={i} className="absolute p-[2px]" style={pos(ev)}>
              <div className="h-full overflow-hidden rounded-md border-s-2 border-(--d-muted) bg-[color-mix(in_oklab,var(--d-muted)_14%,var(--d-paper))] px-1 py-0.5 text-[9.5px] font-medium leading-tight @3xl:px-1.5 @3xl:text-[11px]">{ev.label}</div>
            </div>
          ))}
          {[...SAM.map((e) => ({ ...e, c: "#3aa6ee" })), ...PRIYA.map((e) => ({ ...e, c: "#f2894f" }))].map((ev, i) => (
            <div key={`o${i}`} className={cx("absolute p-[2px] dm-t", showOthers && !landed ? "opacity-100" : "opacity-0")} style={{ ...pos(ev), transitionDelay: showOthers && !landed ? `${i * 50}ms` : "0ms" }}>
              <div className="dm-hatch h-full rounded-md opacity-45" style={{ color: ev.c, backgroundColor: `color-mix(in oklab, ${ev.c} 12%, transparent)` }} />
            </div>
          ))}
          {SLOTS.map((ev, i) => {
            const picked = i === 0 && t >= T.pick;
            const show = t >= T.slots + i * 220 && !(i > 0 && t >= T.pick);
            return (
              <div key={`s${i}`} className={cx("absolute p-[2px] dm-t", show && !landed ? "opacity-100" : "opacity-0")} style={pos(ev)}>
                <div className={cx("h-full rounded-md border-[1.5px] border-dashed border-(--d-iris) bg-(--d-iris-soft)", picked && "border-solid")} />
              </div>
            );
          })}
          {landed && (
            <div className="dm-land absolute z-10 p-[2px]" style={{ ...pos({ d: 2, s: 10, e: 11 }) }}>
              <div className="dm-glow-soft absolute inset-1 rounded-lg" />
              <div className="relative flex h-full flex-col justify-center overflow-hidden rounded-lg bg-(--d-ink) px-1.5 text-(--d-on-ink) shadow-[var(--d-raise)]">
                <p className="truncate text-[9.5px] font-semibold leading-tight @3xl:text-[11px]">{s("eventTitle")}</p>
                <p className="hidden truncate text-[10px] leading-tight opacity-70 @3xl:block">{s("eventTime")}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

return {
  app: "calendar",
  appLabel: tr("demos.ui.apps.calendar"),
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.mine, s("status.0")], [T.others, s("status.1")], [T.slots, s("status.2")], [T.chips, s("status.3")], [T.invite, s("status.4")]],
    steps: [
      { label: s("steps.0"), at: T.mine, done: T.others },
      { label: s("steps.1"), at: T.others, done: T.before10 },
      { label: s("steps.2"), at: T.before10, done: T.slots },
      { label: s("steps.3"), at: T.invite, done: T.land },
    ],
    blocks: [
      { at: T.text, text: s("free") },
      {
        at: T.chips,
        node: (t) => (
          <div className="flex flex-wrap gap-1.5">
            {SLOTS.map((slot, i) => {
              const picked = i === 0 && t >= T.pick;
              return (
                <span key={slot.label} className={cx("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium dm-t",
                  picked ? "border-(--d-ink) bg-(--d-ink) text-(--d-on-ink)" : t >= T.pick ? "border-(--d-line) text-(--d-muted) dm-dim" : "border-(--d-line) bg-(--d-paper)",
                  i === 0 && t >= T.pick - 400 && t < T.pick + 100 && "dm-press")}>
                  {picked && <Ico name="check" size={12} stroke={2.6} />}{slot.label}
                </span>
              );
            })}
          </div>
        ),
      },
      // Book the room and invite Sam and Priya with your OK.
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.invite} kind="Calendar" title={s("eventTitle")}
            rows={[[s("sam"), s("eventTime")], [s("priya"), s("eventTime")]]} doneLabel={s("doneLabel")} />
        ),
      },
      { at: T.reply, text: s("answer") },
      { at: T.reply + 1000, node: () => <Chip tone="plain"><Ico name="calendar" size={11} />{s("chip")}</Chip> },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
