import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, cx, sendAt } from "../kit";
import { localized } from "../i18n";
import { scenarioMeta } from "../scenarios/meta";
import { HOLD, type Scene } from "./types";

export const memory = localized((tr): Scene => {
const s = tr.sub("demos.scenes.memory");
const prompt = scenarioMeta("memory.a", tr).prompt;
const S = sendAt(prompt);
const T = { recall: S + 700, order: S + 3400, approve: S + 6000, allow: S + 8000, placed: S + 8200, reply: S + 8400, done: S + 9800 };

const mem = (i: number, icon: string) => ({ icon, k: s(`mem.${i}.k`), v: s(`mem.${i}.v`), chip: s(`mem.${i}.chip`) });
const MEM = [mem(0, "heart"), mem(1, "user"), mem(2, "tag"), mem(3, "food")];
const ITEMS = [
  { n: s("items.0"), q: 2, p: "12.00" },
  { n: s("items.1"), q: 3, p: "45.00", tag: s("tags.nutFree") },
  { n: s("items.2"), q: 2, p: "30.00" },
  { n: s("items.3"), q: 1, p: "28.00", tag: s("tags.veg") },
];
const lit = (i: number) => T.recall + 300 + i * 600;

function Surface({ t }: { t: number }) {
  const placed = t >= T.placed;
  return (
    <div className="dm-split grid h-full grid-rows-[auto_minmax(0,1fr)] gap-3 @3xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] @3xl:grid-rows-1">
      <div className="flex min-h-0 flex-col overflow-hidden dm-surface bg-(--d-paper)">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
          <AppTile app="memory" size={22} />
          <p className="flex-1 text-[13px] font-semibold">{tr("demos.surfaces.memory.title")}</p>
        </div>
        <ul className="grid grid-cols-2 gap-1.5 p-2 @3xl:flex @3xl:flex-1 @3xl:flex-col @3xl:gap-2 @3xl:p-3">
          {MEM.map((m, i) => {
            const on = t >= lit(i);
            return (
              <li key={m.k} className={cx("flex items-center gap-2 rounded-xl px-2.5 py-1.5 dm-t @3xl:py-2.5", on ? "dm-sel bg-(--d-cloud)" : "bg-(--d-mist)")}>
                <Ico name={m.icon} size={15} className={cx("shrink-0 dm-t", on ? "text-(--d-iris)" : "text-(--d-muted)")} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[11px] text-(--d-muted) @3xl:text-[11.5px]">{m.k}</p>
                  <p className="truncate text-[12px] font-semibold @3xl:text-[13px]">{m.v}</p>
                </div>
                <span className="hidden gap-1.5 text-(--d-muted) @3xl:flex"><Ico name="pen" size={13} /><Ico name="trash" size={13} /></span>
              </li>
            );
          })}
          <li className="col-span-2 hidden px-1 pt-1 text-[11.5px] leading-snug text-(--d-muted) @3xl:mt-auto @3xl:block">
            <Ico name="eye" size={12} className="me-1 inline align-[-2px]" />{tr("demos.surfaces.memory.foot")}
          </li>
        </ul>
      </div>
      <div className="relative flex min-h-0 flex-col overflow-hidden dm-surface bg-(--d-paper)">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
          <AppTile app="food" size={22} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-semibold">{s("store")}</p>
            <p className="truncate text-[11px] text-(--d-muted)">{s("delivery")}</p>
          </div>
          {placed && <Chip tone="success" className="dm-pop"><Ico name="check" size={10} stroke={2.6} />{s("ordered")}</Chip>}
        </div>
        {t < T.order + 400 && (
          <div className={cx("pointer-events-none absolute inset-x-0 top-11 bottom-0 flex flex-col items-center justify-center gap-2 text-center dm-t", t >= T.order ? "opacity-0" : "opacity-100")}>
            <span className="inline-flex size-10 items-center justify-center rounded-full bg-(--d-mist) text-(--d-muted)"><AppTile app="food" size={22} /></span>
            <p className="text-[12.5px] font-medium">{s("empty")}</p>
            <p className="max-w-[200px] text-[11.5px] leading-snug text-(--d-muted)">{s("emptySub")}</p>
          </div>
        )}
        <ul className="min-h-0 flex-1 overflow-hidden px-3.5 py-1">
          {ITEMS.map((it, i) => (
            <li key={it.n} className={cx("flex items-center gap-2 border-b border-(--d-line) py-[7px] text-[12.5px] dm-t @3xl:py-2.5 @3xl:text-[13px]", t >= T.order + i * 420 ? "opacity-100" : "translate-y-1 opacity-0")}>
              <span className="w-5 shrink-0 tabular-nums text-(--d-muted)">{it.q}×</span>
              <span className="min-w-0 flex-1 truncate">{it.n}</span>
              {it.tag && <Chip tone="success" className="hidden @3xl:inline-flex">{it.tag}</Chip>}
              <span className="tabular-nums">{it.p}</span>
            </li>
          ))}
        </ul>
        <div className={cx("flex items-center justify-between border-t border-(--d-line) px-3.5 py-2.5 text-[13px] dm-t", t >= T.order + 1800 ? "opacity-100" : "opacity-0")}>
          <span className="text-(--d-muted)">{s("total")} <span className="text-(--d-success-text)">· {s("underBudget")}</span></span>
          <b className="tabular-nums">{s("amount")}</b>
        </div>
      </div>
    </div>
  );
}

return {
  app: "memory",
  appLabel: tr("demos.ui.apps.memory"),
  duration: T.done + HOLD,
  Surface,
  moments: { approval: T.approve + 700 },
  chat: {
    prompt,
    status: [[T.recall, s("status.0")], [T.order, s("status.1")], [T.approve, s("status.2")], [T.allow, s("status.3")]],
    steps: [
      { label: s("steps.0"), at: T.recall, done: T.order },
      { label: s("steps.1"), at: T.order, done: T.approve },
    ],
    blocks: [
      {
        at: T.recall + 200,
        node: (t) => (
          <div className="flex flex-wrap gap-1.5">
            {MEM.map((m, i) => (t >= lit(i) ? <Chip key={m.k} tone="prism" className="dm-pop"><Ico name="sparkle" size={10} />{m.chip}</Chip> : null))}
          </div>
        ),
      },
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Checkout" title={s("approval.title")}
            merchant={{ app: "food", name: s("store"), sub: s("approval.sub") }}
            rows={[[s("approval.payWith"), "Visa •••• 4242"], [s("total"), s("amount")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ),
      },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
