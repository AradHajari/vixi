/** Film 1: Answer the security questionnaire. Inbox → 84 questions answered with sources → 6 gaps → human review → approved email → audit. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ApprovalCard, HUES, cx, sendAt } from "@/components/demos/kit";
import { countUp, streamed } from "@/components/demos/timeline";
import { MailCard } from "@/components/demos/scenarios/money-ui";
import { Chip } from "@/components/demos/kit";
import type { FilmDef } from "./film";
import { AuditList, Banner, HOLD, IconBadge, MailBody, MemNote, Panel, Rows, Src, Workbench, pills, step, type WbView } from "./parts";

type QA = { q: string; a?: string; src?: string; v?: boolean };

export const questionnaireFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.q");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { mail: S + 300, read: S + 700, sheet: S + 2800, row0: S + 3300, rowGap: 850, fillEnd: S + 8200, mem: S + 3600, text1: S + 8300, gaps: S + 8700, text2: S + 10000, review: S + 11800, ask: S + 16200, allow: S + 21000, sent: S + 21200, audit: S + 22600, ans: S + 24600, done: S + 27000 };
  const rows = s.raw<QA[]>("rows");
  const gaps = s.raw<Array<[string, string]>>("review.rows");
  const rowAt = (i: number) => B.row0 + i * B.rowGap;
  const gapsShown = (t: number) => rows.filter((r, i) => !r.a && t >= rowAt(i)).length;
  const reviewAt = (i: number) => B.review + 500 + i * 650;
  const docAt = (i: number) => reviewAt(i) + 900;

  const views: WbView[] = [
    { at: B.mail, key: "mail", app: "gmail", label: s("inbox"), node: () => (
      <Panel title={s("inbox")} sub={s("mail.sub")}>
        <MailCard from={s("mail.from")} hue={HUES.sky} subject={s("mail.subject")} meta={s("mail.meta")} chip={<Chip tone="warn">{s("mail.due")}</Chip>}>
          <p className="text-[12.5px] leading-[18px]">{s("mail.body")}</p>
          <p className="inline-flex w-fit items-center gap-2 rounded-xl border border-(--d-line) bg-(--d-paper) px-2.5 py-1.5 text-[12px]"><Ico name="file" size={14} className="text-(--d-muted)" /><b className="font-semibold">{s("mail.file")}</b><span className="text-(--d-muted)">{s("mail.fileMeta")}</span></p>
        </MailCard>
      </Panel>
    ) },
    { at: B.sheet, key: "sheet", icon: "file", label: s("sheet.tab"), node: (t) => {
      const done = countUp(t, B.row0, B.fillEnd, 78);
      return (
        <Panel title={s("sheet.title")} sub={s("sheet.sub")}>
          <div className="flex h-full min-h-0 flex-col">
            <div className="mb-1.5 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
              <p className="text-[12.5px] font-semibold tabular-nums">{s("sheet.progress", { done })}</p>
              <span className="relative h-1.5 w-24 overflow-hidden rounded-full bg-(--d-line)"><span className="absolute inset-y-0 start-0 rounded-full bg-(--d-ink) dm-t" style={{ width: `${(done / 84) * 100}%` }} /></span>
              {gapsShown(t) > 0 && <Chip tone="warn" className="dm-pop">{s("sheet.gaps", { count: t >= B.gaps ? 6 : gapsShown(t) })}</Chip>}
            </div>
            <ul className="min-h-0 flex-1 overflow-hidden border-t border-(--d-line)">
              {rows.map((r, i) => {
                const on = t >= rowAt(i);
                return (
                  <li key={r.q} className={cx("border-b border-(--d-line) px-1 py-[7px] dm-t @3xl:py-2", i > 4 && "hidden @3xl:block", on ? "opacity-100" : "opacity-0")}>
                    <p className="truncate text-[12px] font-medium">{r.q}</p>
                    <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px]">
                      {r.a ? (
                        <>
                          <span className="min-w-0 flex-1 truncate text-(--d-muted)">{on ? streamed(r.a, t, rowAt(i), 22) : ""}</span>
                          {r.src && t >= rowAt(i) + 500 && <Src verified={r.v}>{r.src}</Src>}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_oklab,#f5a524_14%,transparent)] px-2 py-0.5 text-[11.5px] font-medium text-(--d-warn-text)"><Ico name="user" size={11} />{s("sheet.gap")}</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </Panel>
      );
    } },
    { at: B.review, key: "review", icon: "user", label: s("review.tab"), node: (t) => (
      <Panel title={s("review.title")} sub={s("review.sub")}>
        <Rows t={t} rows={gaps.map(([q, who], i) => ({
          key: q, at: reviewAt(i), lead: <IconBadge name="user" />, title: q, sub: t >= docAt(i) ? who : s("review.needs"),
          right: t >= docAt(i) ? <Chip tone={i === 5 ? "plain" : "success"}>{i === 5 ? s("review.notOffered") : s("review.done")}</Chip> : <Chip tone="warn">{s("review.open")}</Chip>,
        }))} />
      </Panel>
    ) },
    { at: B.audit, key: "audit", icon: "shield", label: s("audit.tab"), node: (t) => (
      <AuditList t={t} title={s("audit.title")} sub={s("audit.sub")}
        rows={[0, 1, 2, 3].map((i) => ({ at: B.audit + 300 + i * 650, icon: (["send", "search", "pen", "doc"] as const)[i], text: s(`audit.rows.${i}.t`), who: s(`audit.rows.${i}.w`) }))}
        foot={{ at: B.audit + 3100, node: <Banner title={s("audit.banner")} sub={s("audit.bannerSub")} /> }} />
    ) },
  ];

  return {
    id: "questionnaire", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.read, s("steps.read.0")], [B.sheet + 500, s("steps.answer.0")], [B.gaps, s("steps.gaps.0")], [B.review, s("steps.review.0")], [B.ask, tr("demos.ui.thinking")], [B.sent, s("steps.send.0")], [B.audit, s("steps.log.0")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills([step(s.raw("steps.read"), B.read, B.sheet)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.sheet + 700, node: pills([step(s.raw("steps.answer"), B.sheet + 700, B.fillEnd + 200)]) },
        { at: B.text1, text: s("text1"), wps: 20 },
        { at: B.gaps, node: pills([step(s.raw("steps.gaps"), B.gaps, B.text2 - 300)]) },
        { at: B.text2, text: s("text2"), wps: 20 },
        { at: B.review, node: pills([step(s.raw("steps.review"), B.review, B.ask - 400)]) },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Send" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <MailBody to={s("approval.to")} subject={s("approval.subject")} lines={s.raw<string[]>("approval.lines")} attach={s("approval.attach")} toLabel={tr("demos.r6.ui.to")} subjectLabel={tr("demos.r6.ui.subject")} />
          </ApprovalCard>
        ) },
        { at: B.sent, node: pills([step(s.raw("steps.send"), B.sent, B.audit), step(s.raw("steps.log"), B.audit, B.audit + 2200)]) },
        { at: B.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
  };
});
