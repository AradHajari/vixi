/** Film 7: Approve a payment from Slack, signed on your device. Invoice → risk → Slack approval → phone Face ID → paid → receipt in #finance. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { Chip, HUES, ResultCard, cx, sendAt } from "@/components/demos/kit";
import { ease } from "@/components/demos/timeline";
import { ApprovalSheet, LineItems, MailCard, MoneyStage, SheetBehind, ThreadPanel, type Panel as StagePanel, type SheetSpec } from "@/components/demos/scenarios/money-ui";
import type { FilmDef } from "./film";
import { HOLD, IconBadge, MemNote, Rows, pills, step } from "./parts";

export const paymentFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.p");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { inv: S + 300, read: S + 500, mem: S + 2600, risk: S + 3200, text: S + 5200, slack: S + 7000, card: S + 7400, sheet: S + 9800, post: S + 18000, ans: S + 20000, done: S + 22600 };
  const T = { sheet: B.sheet, press: B.sheet + 3800, scan: B.sheet + 4100, signed: B.sheet + 5400, receipt: B.sheet + 6400, until: B.sheet + 8000 };
  const score = (t: number) => Math.round(88 * ease(t, B.risk + 300, B.risk + 1800));
  const lines = s.raw<Array<[string, string]>>("sheet.lines");
  const spec: SheetSpec = {
    app: "card", question: s("sheet.question"), sub: s("sheet.sub"), lines, card: "Visa •• 4242", confirm: s("sheet.confirm"), cardLabel: pay("card"), notNow: pay("notNow"),
    faceLabel: pay("faceId"), signedLabel: pay("signed"), approveLabel: s("sheet.confirm"),
    limit: { label: s("sheet.limit"), before: 400, amount: 1200, max: 5000, note: s("sheet.limitNote"), usedFmt: (used, max) => pay("used", { used, max }) },
    receipt: { label: s("sheet.paid"), amount: "$1,200", rows: s.raw<Array<[string, string]>>("sheet.receiptRows"), foot: s("sheet.foot") },
  };
  const slackCard = (
    <span className="mt-1 block rounded-xl border border-(--d-line) bg-(--d-cloud) p-2.5 text-[12px] leading-[17px]">
      <b className="block text-[12.5px]">{s("slack.cardTitle")}</b>
      <span className="mt-1 block text-(--d-muted)">{s("slack.cardBody")}</span>
      <span className="mt-1.5 flex flex-wrap gap-1.5"><Chip tone="danger">{s("slack.risk")}</Chip><Chip>{s("slack.signed")}</Chip></span>
    </span>
  );

  const panels: StagePanel[] = [
    { key: "inv", at: B.inv, app: "gmail", title: s("inv.title"), sub: s("inv.sub"), node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-2.5 @3xl:p-4">
        <MailCard from={s("inv.from")} hue={HUES.peach} subject={s("inv.subject")} meta={s("inv.meta")} chip={<Chip tone="warn">{s("inv.due")}</Chip>}>
          <LineItems t={t} at={B.inv + 400} rows={s.raw<Array<[string, string]>>("inv.rows")} total={[s("inv.total"), "$1,200"]} />
        </MailCard>
      </div>
    ) },
    { key: "risk", at: B.risk, app: "card", title: s("risk.title"), sub: s("risk.sub"), node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden p-2.5 @3xl:p-4">
        <div className="rounded-[14px] bg-(--d-mist) p-3">
          <p className="flex items-baseline justify-between text-[12px] text-(--d-muted)"><span>{s("risk.score")}</span><b className="text-[20px] font-semibold tabular-nums tracking-[-0.02em] text-(--d-danger-text)">{score(t)}<span className="text-[12px] font-normal text-(--d-muted)"> / 100 · {s("risk.high")}</span></b></p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-(--d-line)"><div className="h-full rounded-full bg-(--d-danger)" style={{ width: `${score(t)}%` }} /></div>
        </div>
        <Rows t={t} rows={[0, 1, 2].map((i) => ({ key: String(i), at: B.risk + 500 + i * 700, lead: <IconBadge name={(["card", "lock", "brain"] as const)[i]} />, title: s(`risk.rows.${i}.t`), sub: s(`risk.rows.${i}.s`) }))} />
      </div>
    ) },
    { key: "slack", at: B.slack, app: "slack", title: "# finance", sub: s("slack.sub"), node: (t) => (
      <ThreadPanel t={t} msgs={[
        { who: "Sam", hue: HUES.sky, time: "2:10", at: B.slack + 200, text: s("slack.ask") },
        { who: "Vixi AI", hue: HUES.ink, time: "2:10", at: B.slack + 1400, text: <>{s("slack.bot")}{slackCard}</> },
      ]} />
    ) },
    { key: "slack2", at: B.post, app: "slack", title: "# finance", sub: s("slack.sub"), node: (t) => (
      <ThreadPanel t={t} msgs={[
        { who: "Sam", hue: HUES.sky, time: "2:10", at: 0, text: s("slack.ask") },
        { who: "Vixi AI", hue: HUES.ink, time: "2:11", at: 0, text: s("slack.bot") },
        { who: "Vixi AI", hue: HUES.ink, time: "2:12", at: B.post + 300, text: <>{s("slack.receipt")}<span className="mt-1 flex flex-wrap gap-1.5"><Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{s("slack.paid")}</Chip><Chip>{s("slack.signedBy")}</Chip></span></> },
      ]} />
    ) },
  ];

  return {
    id: "payment", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => (
      <MoneyStage t={t} panels={panels}
        phone={{ at: T.sheet, until: T.until, behind: <SheetBehind title={s("sheet.behind")} rows={s.raw<Array<[string, string]>>("sheet.behindRows")} due={[s("sheet.dueLabel"), s("sheet.due")]} />, node: (tt, compact) => <ApprovalSheet t={tt} T={T} spec={spec} compact={compact} /> }} />
    ),
    chat: {
      prompt,
      status: [[B.read, s("steps.read.0")], [B.risk, s("steps.risk.0")], [B.text, tr("demos.ui.thinking")], [B.card, s("steps.ask.0")], [T.press, s("steps.pay.0")], [B.post, s("steps.post.0")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills([step(s.raw("steps.read"), B.read, B.mem)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.risk, node: pills([step(s.raw("steps.risk"), B.risk, B.text - 200)]) },
        { at: B.text, text: s("text"), wps: 18 },
        { at: B.card, node: (t) => (
          <ResultCard icon={<IconBadge name="card" />} title={s("card.title")} sub={s("card.sub")} right={t >= T.receipt ? <Chip tone="success">{s("slack.paid")}</Chip> : <Chip tone="warn">{s("card.wait")}</Chip>} />
        ) },
        { at: B.card + 400, node: pills([step(s.raw("steps.ask"), B.card + 400, T.press), step(s.raw("steps.pay"), T.press, B.post), step(s.raw("steps.post"), B.post, B.ans - 200)]) },
        { at: B.ans, text: s("answer"), wps: 18 },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
