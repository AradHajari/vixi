/** Film 2: A new hire asks the company. Two-key search → cited, verified answer + a restricted doc → access request → reminder. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ApprovalCard, Chip, HUES, ResultCard, cx, sendAt } from "@/components/demos/kit";
import type { FilmDef } from "./film";
import { Banner, HOLD, IconBadge, Panel, Quote, Rows, Workbench, pills, step, type WbView } from "./parts";
import { MemNote } from "./parts";

export const askFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.a");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { search: S + 300, row: S + 900, mem: S + 3000, text1: S + 3700, cite: S + 6300, text2: S + 7500, ask: S + 9200, allow: S + 13200, sent: S + 13400, rem: S + 14800, cal: S + 15200, ans: S + 17400, done: S + 20000 };
  const rowAt = (i: number) => B.row + i * 800;
  const results = [0, 1, 2].map((i) => ({ t: s(`results.${i}.t`), s: s(`results.${i}.s`), r: s(`results.${i}.r`) }));

  const views: WbView[] = [
    { at: B.search, key: "search", icon: "search", label: s("search.tab"), node: (t) => (
      <Panel title={s("search.title")} sub={s("search.sub")} right={t >= rowAt(2) + 600 ? <Chip tone="iris" className="dm-pop">{s("search.logged")}</Chip> : undefined}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <Rows t={t} rows={results.map((r, i) => {
            const locked = i === 2;
            const sent = locked && t >= B.sent;
            return {
              key: String(i), at: rowAt(i), lead: locked ? <IconBadge name="lock" /> : <IconBadge name="doc" />, title: r.t, sub: r.s,
              litAt: i === 0 ? [B.cite, B.text2] as [number, number] : undefined, dimAt: locked ? rowAt(2) + 400 : undefined,
              right: i === 0 ? <Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{s("search.verified")}</Chip>
                : locked ? <Chip tone={sent ? "iris" : "warn"} className="dm-t">{sent ? s("search.requested") : s("search.restricted")}</Chip>
                : <Chip>{s("search.allowed")}</Chip>,
            };
          })} />
          <p className={cx("flex items-start gap-2 rounded-[14px] bg-(--d-mist) px-3 py-2 text-[12px] leading-[17px] text-(--d-muted) dm-t", t >= rowAt(2) + 800 ? "opacity-100" : "opacity-0")}>
            <Ico name="lock" size={13} className="mt-[2px] shrink-0" />{s("search.keys")}
          </p>
          {t >= B.sent + 200 && <div className="dm-land mt-auto"><Banner title={s("banner.title")} sub={s("banner.sub")} tone="iris" /></div>}
        </div>
      </Panel>
    ) },
    { at: B.cal, key: "cal", app: "calendar", label: s("cal.tab"), node: (t) => (
      <Panel title={s("cal.title")} sub={s("cal.sub")}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <Rows t={t} rows={[{ key: "ev", at: B.cal + 300, lead: <IconBadge name="calendar" />, title: s("cal.event"), sub: s("cal.when"), right: <Chip tone="iris">{s("cal.new")}</Chip> }]} />
          {t >= B.cal + 1600 && <div className="dm-land mt-auto"><Banner title={s("cal.banner")} sub={s("cal.bannerSub")} /></div>}
        </div>
      </Panel>
    ) },
  ];

  return {
    id: "ask", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.search, s("steps.search.0")], [B.text1, tr("demos.ui.thinking")], [B.ask, tr("demos.ui.thinking")], [B.sent, s("steps.rem.0")]],
      steps: [],
      blocks: [
        { at: B.search, node: pills([step(s.raw("steps.search"), B.search, B.mem - 200)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.text1, text: s("text1"), wps: 18 },
        { at: B.cite, node: () => (
          <ResultCard icon={<IconBadge name="doc" />} title={s("cite.title")} sub={s("cite.sub")} right={<Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{s("search.verified")}</Chip>} />
        ) },
        { at: B.text2, text: s("text2"), wps: 18 },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Access" title={s("approval.title")} rows={[[s("approval.doc"), s("approval.docValue")], [s("approval.owner"), s("approval.ownerValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.msgLabel")}>{s("approval.msg")}</Quote>
          </ApprovalCard>
        ) },
        { at: B.sent, node: pills([step(s.raw("steps.rem"), B.rem, B.ans - 300)]) },
        { at: B.ans, text: s("answer"), wps: 18 },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
