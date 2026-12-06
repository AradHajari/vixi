import { AppTile, Ico } from "../icons";
import { ApprovalCard, HUES, Person, ResultCard, cx, sendAt } from "../kit";
import { prog } from "../timeline";
import { localized } from "../i18n";
import { scenarioMeta } from "../scenarios/meta";
import { HOLD, type Scene } from "./types";

export const github = localized((tr): Scene => {
const s = tr.sub("demos.scenes.github");
const prompt = scenarioMeta("github.a", tr).prompt;
const S = sendAt(prompt);
const T = { read: S + 700, label: S + 1900, post: S + 6200, allow: S + 7800, posted: S + 8000, reply: S + 8300, done: S + 9800 };

const LABEL: Record<string, string> = {
  "needs you": "#f08a4b", urgent: "#e5484d", waiting: "#6e6e73", approved: "#1db46f",
};
const ISSUES = [
  { n: 231, title: s("issues.0"), labels: ["needs you"], who: s("people.lena"), hue: HUES.violet },
  { n: 232, title: s("issues.1"), labels: ["waiting"], who: s("people.omar"), hue: HUES.mint },
  { n: 233, title: s("issues.2"), labels: ["needs you", "urgent"], who: s("people.omar"), hue: HUES.mint },
  { n: 234, title: s("issues.3"), labels: ["approved"], who: s("people.jules"), hue: HUES.peach },
  { n: 235, title: s("issues.4"), labels: ["waiting"], who: s("people.sam"), hue: HUES.sky },
  { n: 236, title: s("issues.5"), labels: ["needs you"], who: s("people.sam"), hue: HUES.sky },
];
const at = (i: number) => T.label + i * 650;

function Surface({ t }: { t: number }) {
  const scan = prog(t, T.read, T.label);
  const done = ISSUES.filter((_, i) => t >= at(i)).length;
  return (
    <div className="relative h-full">
      <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
          <AppTile app="github" size={22} />
          <p className="flex-1 truncate text-[13px] font-semibold">vixi/web <span className="font-normal text-(--d-muted)">· {s("issuesTab")}</span></p>
          <span className="text-[11.5px] tabular-nums text-(--d-muted)">{s("triaged", { done })}</span>
        </div>
        <ul className="relative min-h-0 flex-1 overflow-hidden">
          {t >= T.read && t < T.label && <div className="pointer-events-none absolute inset-x-0 h-12 bg-gradient-to-b from-transparent via-(--d-iris-soft) to-transparent" style={{ top: `${scan * 100 - 8}%` }} />}
          {ISSUES.map((is, i) => {
            const on = t >= at(i);
            const active = t >= at(i) - 650 && t < at(i) && t >= T.label - 650;
            return (
              <li key={is.n} className={cx("flex items-center gap-3 border-b border-(--d-line) px-3.5 py-2 dm-t @3xl:py-2.5", active && "bg-(--d-iris-soft)")}>
                <Ico name="pr" size={16} className="shrink-0 text-(--d-success-text)" />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[12.5px] font-semibold @3xl:text-[13px]">{is.title}</p>
                  <div className="mt-1 flex min-h-[18px] items-center gap-1 overflow-hidden">
                    <span className="me-1 shrink-0 text-[11px] tabular-nums text-(--d-muted)">#{is.n}</span>
                    {on && is.labels.map((l, j) => (
                      <span key={l} className="dm-pop shrink-0 rounded-full border px-1.5 text-[10.5px] font-medium leading-[16px]"
                        style={{ color: `color-mix(in oklab, ${LABEL[l]} 55%, var(--d-ink))`, borderColor: `color-mix(in oklab, ${LABEL[l]} 40%, transparent)`, background: `color-mix(in oklab, ${LABEL[l]} 10%, transparent)`, animationDelay: `${j * 90}ms` }}>{l}</span>
                    ))}
                  </div>
                </div>
                <span className={cx("dm-t", on ? "scale-100 opacity-100" : "scale-75 opacity-0")}>
                  {is.who ? <Person name={is.who} hue={is.hue} size={24} /> : <span className="inline-flex size-6 items-center justify-center rounded-full border border-dashed border-(--d-line) text-(--d-muted)"><Ico name="user" size={12} /></span>}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      {t >= T.posted && (
        <div className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
          <p className="flex items-center gap-2 text-[12px]"><AppTile app="slack" size={18} /><b># eng</b><span className="flex items-center gap-1 text-(--d-muted)">Vixi</span><span className="ms-auto text-[11px] text-(--d-muted)">{s("justNow")}</span></p>
          <p className="mt-1.5 text-[12.5px] leading-[18px]">{s.rich("post", { b: (c) => <b>{c}</b> })}</p>
        </div>
      )}
    </div>
  );
}

return {
  app: "github",
  appLabel: "GitHub",
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.read, s("status.0")], [T.label, s("status.1")], [T.post, s("status.2")]],
    steps: [
      { label: s("steps.0"), at: T.read, done: T.label },
      { label: s("steps.1"), at: T.label, done: T.post },
      { label: s("steps.2"), at: T.post, done: T.posted },
    ],
    blocks: [
      // Posting in #eng as you goes through the approval card.
      { at: T.post, node: (t) => (
        <ApprovalCard t={t} at={T.post} approveAt={T.allow} kind="Post" title={s("approval.title")} doneLabel={s("approval.done")} />
      ) },
      { at: T.reply, text: s("answer") },
      { at: T.reply + 1300, node: () => <ResultCard icon={<AppTile app="slack" size={30} />} title={s("card.title")} sub={s("card.sub")} /> },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
