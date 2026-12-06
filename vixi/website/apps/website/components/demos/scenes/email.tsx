import { AppTile, Ico } from "../icons";
import { ActButton, ApprovalCard, Chip, Collapse, HUES, Person, cx, sendAt } from "../kit";
import { countUp, prog, typed } from "../timeline";
import { localized } from "../i18n";
import { scenarioMeta } from "../scenarios/meta";
import { HOLD, type Scene } from "./types";

export const email = localized((tr): Scene => {
const s = tr.sub("demos.scenes.email");
const prompt = scenarioMeta("email.a", tr).prompt;
const S = sendAt(prompt);
const T = { read: S + 700, archive: S + 2400, unsub: S + 4000, draft: S + 4900, reply: S + 6800, approve: S + 8400, allow: S + 10400, sent: S + 10600, final: S + 10900, done: S + 12400 };

type Row = { from: string; subj: string; time: string; hue: string; news?: boolean; draft?: string };
const row = (i: number) => ({ from: s(`rows.${i}.from`), subj: s(`rows.${i}.subj`), time: s(`rows.${i}.time`) });
const ROWS: Row[] = [
  { ...row(0), hue: HUES.violet, draft: s("rows.0.draft") },
  { ...row(1), hue: HUES.mint, draft: s("rows.1.draft") },
  { ...row(2), hue: HUES.peach, news: true },
  { ...row(3), hue: HUES.rose, news: true },
  { ...row(4), hue: HUES.sand, news: true },
];

function Surface({ t }: { t: number }) {
  const scan = prog(t, T.read, T.archive - 200);
  let n = 0;
  const archived = countUp(t, T.archive, T.archive + 1500, 372);
  const unread = t < T.archive ? 400 : 400 - archived;
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="gmail" size={22} />
        <p className="flex-1 text-[13px] font-semibold">{s("inbox")} <span className="font-normal tabular-nums text-(--d-muted)">· {s("unread", { n: unread })}</span></p>
        <Ico name="search" size={15} className="text-(--d-muted)" />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {t >= T.read && t < T.archive && (
          <div className="pointer-events-none absolute inset-x-0 h-14 bg-gradient-to-b from-transparent via-(--d-iris-soft) to-transparent" style={{ top: `${scan * 100 - 10}%` }} />
        )}
        <div className={cx("grid grid-cols-[minmax(0,1fr)] overflow-hidden dm-t", t >= T.archive ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
          <div className="min-h-0">
            <div className="mx-3 mt-3 flex items-center gap-2.5 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px]">
              <Ico name="archive" size={15} className="text-(--d-iris)" />
              <span className="flex-1">{s.rich("archived", { n: archived, b: (c) => <b className="tabular-nums">{c}</b> })}</span>
              <span className="text-(--d-muted)">{tr("demos.ui.undo")}</span>
            </div>
            <div className={cx("mx-3 mt-2 flex items-center gap-2.5 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] dm-t", t >= T.unsub ? "opacity-100" : "opacity-0")}>
              <Ico name="bell" size={15} className="text-(--d-iris)" />
              <span className="min-w-0 flex-1 truncate">{s.rich("neverOpen", { b: (c) => <b>{c}</b> })}</span>
              <Chip tone="iris">{s("unsubscribe")}</Chip>
            </div>
          </div>
        </div>
        <ul className="mt-1">
          {ROWS.map((r, k) => {
            const i = r.news ? n++ : -1;
            const gone = r.news && t >= T.archive + i * 140;
            const drafted = r.draft && t >= T.draft + (k === 0 ? 700 : 1500);
            const sent = r.draft && t >= T.sent;
            return (
              <li key={r.from} className={cx("grid grid-cols-[minmax(0,1fr)] dm-t", gone ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}>
                <div className="min-h-0 overflow-hidden">
                  <div className="flex items-center gap-3 border-b border-(--d-line) px-3.5 py-2.5">
                    <Person name={r.from} hue={r.hue} size={30} />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="flex items-center gap-2 text-[13px]">
                        <span className={cx("truncate", !r.news && "font-semibold")}>{r.from}</span>
                        <span className="ms-auto shrink-0 text-[11px] text-(--d-muted)">{r.time}</span>
                      </p>
                      <p className="mt-0.5 flex items-center gap-2 text-[12px] text-(--d-muted)">
                        <span className="truncate">{r.subj}</span>
                        {drafted && !sent && <Chip tone="iris" className="dm-pop ms-auto shrink-0"><Ico name="pen" size={10} />{s("draftReady")}</Chip>}
                        {sent && <Chip tone="success" className="dm-pop ms-auto shrink-0"><Ico name="check" size={10} stroke={2.6} />{s("sent")}</Chip>}
                      </p>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {t >= T.draft + 700 && (
          <div className={cx("absolute inset-x-3 bottom-3 hidden dm-t @3xl:block", t >= T.sent + 1500 && "pointer-events-none translate-y-1.5 opacity-0")}>
          <div className="dm-sheet rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3 shadow-[var(--d-raise)]">
            <Collapse open={t < T.sent}>
                <p className="flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><Ico name="pen" size={12} />{s("draftTo")}</p>
                <p className="mt-1.5 text-[13px] leading-[19px]">
                  {typed(ROWS[0].draft!, t, T.draft + 900, 55)}
                  {t < T.draft + 900 + 1300 && <span className="dm-caret text-(--d-iris)" />}
                </p>
                <div className="mt-2 flex justify-end"><ActButton t={t} at={T.allow} className="h-7 px-3 text-[12.5px]">{s("send")}</ActButton></div>
            </Collapse>
            <Collapse open={t >= T.sent}>
              <p className="flex items-center justify-center gap-2 text-[12.5px] font-medium leading-[18px] text-(--d-success-text)"><Ico name="check" size={14} stroke={2.6} />{s("repliesSent")}</p>
            </Collapse>
          </div>
          </div>
        )}
      </div>
    </div>
  );
}

return {
  app: "gmail",
  appLabel: "Gmail",
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.read, s("status.read")], [T.archive, s("status.archive")], [T.draft, s("status.draft")], [T.approve, s("status.wait")], [T.allow, s("status.send")]],
    steps: [
      { label: s("steps.0"), at: T.read, done: T.archive },
      { label: s("steps.1"), at: T.archive, done: T.unsub },
      { label: s("steps.2"), at: T.draft, done: T.reply },
    ],
    blocks: [
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Send" title={s("approval.title")}
            allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            {[0, 1].map((i) => <p key={i} className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]"><b>{s(`rows.${i}.from`)}</b> · {s(`rows.${i}.draft`)}</p>)}
          </ApprovalCard>
        ),
      },
      { at: T.final, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: tr("demos.ui.done"),
  },
};
});
