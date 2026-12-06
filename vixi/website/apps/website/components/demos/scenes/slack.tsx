import { AppTile, Ico } from "../icons";
import { ApprovalCard, HUES, Person, cx, pressState, sendAt } from "../kit";
import { prog, typed } from "../timeline";
import { localized } from "../i18n";
import { HOLD, type Scene } from "./types";

export const slack = localized((tr): Scene => {
const s = tr.sub("demos.scenes.slack");
const ch = tr.sub("demos.surfaces.channel");
const prompt = s("prompt");
const S = sendAt(prompt);
const REPLY = s("reply");
const T = { read: S + 700, summary: S + 2600, draft: S + 5200, type: S + 5500, approve: S + 7000, allow: S + 9000, posted: S + 9200, reply: S + 9400, done: S + 10600 };

const MSGS = [
  { who: s("people.lena"), hue: HUES.violet, time: "9:02", k: 0 },
  { who: s("people.omar"), hue: HUES.mint, time: "9:20", k: 1 },
  { who: s("people.jules"), hue: HUES.peach, time: "10:05", k: 2 },
  { who: s("people.lena"), hue: HUES.violet, time: "10:11", k: 3 },
];

function Surface({ t }: { t: number }) {
  const scan = prog(t, T.read, T.summary - 200);
  const draft = t >= T.type && t < T.posted ? typed(REPLY, t, T.type, 50) : "";
  const posted = t >= T.posted;
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="slack" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold"># sales <span className="font-normal text-(--d-muted)">· {s("newSince")}</span></p>
        <Ico name="user" size={15} className="text-(--d-muted)" />
        <span className="text-[11.5px] text-(--d-muted)">24</span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col justify-end gap-0.5 overflow-hidden px-1 pb-2">
        {MSGS.map((m, i) => {
          const lit = t >= T.read && t < T.summary && Math.abs(scan * MSGS.length - i - 0.5) < 0.9;
          return (
            <div key={i} className={cx("flex gap-2.5 rounded-xl px-2.5 py-1.5 dm-t", lit && "bg-(--d-iris-soft)")}>
              <Person name={m.who} hue={m.hue} size={30} />
              <div className="min-w-0 leading-tight">
                <p className="text-[12.5px]"><b>{m.who}</b> <span className="text-[10.5px] text-(--d-muted)">{m.time}</span></p>
                <p className="mt-0.5 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{s.rich(`msgs.${m.k}`, { mention: (c) => <span className="rounded bg-(--d-iris-soft) px-0.5 text-(--d-iris-text)">{c}</span> })}</p>
              </div>
            </div>
          );
        })}
        {posted && (
          <div className="dm-rise flex gap-2.5 rounded-xl px-2.5 py-1.5">
            <Person name={s("you")} hue={HUES.ink} size={30} />
            <div className="min-w-0 leading-tight">
              <p className="flex items-center gap-1.5 text-[12.5px]"><b>{s("you")}</b><span className="inline-flex items-center gap-1 rounded-full bg-(--d-mist) px-1.5 text-[10px] text-(--d-muted)">{ch("sentByTuti")}</span><span className="text-[10.5px] text-(--d-muted)">11:42</span></p>
              <p className="mt-0.5 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{REPLY}</p>
              {t >= T.posted + 900 && <p className="dm-pop mt-1 inline-flex items-center gap-1 rounded-full border border-(--d-line) px-1.5 text-[11px]"><Ico name="heart" size={11} className="text-(--d-danger-text)" />2</p>}
            </div>
          </div>
        )}
      </div>
      <div className="px-3 pb-3">
        <div className={cx("flex h-10 items-center gap-2 rounded-xl border px-3 text-[12.5px] dm-t", draft ? "border-[color-mix(in_oklab,var(--d-iris)_40%,transparent)]" : "border-(--d-line)")}>
          {draft ? <span className="min-w-0 flex-1 truncate">{draft}<span className="dm-caret text-(--d-iris)" /></span> : <span className="flex-1 text-(--d-muted)">{s("placeholder")}</span>}
          {draft && <span className="hidden items-center gap-1 text-[10.5px] text-(--d-iris) @3xl:inline-flex">{ch("draftedByTuti")}</span>}
          <span className={cx("dm-btn dm-btn-go -me-1.5 size-7 shrink-0", draft ? "opacity-100" : "opacity-40", pressState(t, T.posted))} aria-hidden><Ico name="send" size={13} stroke={2.2} /></span>
        </div>
      </div>
    </div>
  );
}

return {
  app: "slack",
  appLabel: "Slack",
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.read, s("status.0")], [T.summary, s("status.1")], [T.draft, s("status.2")], [T.approve, s("status.3")], [T.allow, s("status.4")]],
    steps: [
      { label: s("steps.0"), at: T.read, done: T.summary },
      { label: s("steps.1"), at: T.draft, done: T.approve },
    ],
    blocks: [
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Post" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <p className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{REPLY}</p>
          </ApprovalCard>
        ),
      },
      { at: T.reply, text: s("summary"), wps: 20 },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
