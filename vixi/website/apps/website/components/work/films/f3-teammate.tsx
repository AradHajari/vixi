/** Film 3: A new AI teammate in shadow mode. Penny proposes, nothing runs; accept → it executes; promote to supervised; scorecard. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ApprovalCard, Chip, HUES, Person, cx, sendAt } from "@/components/demos/kit";
import { Status } from "@/components/demos/scenarios/r6-kit";
import type { FilmDef } from "./film";
import { Banner, HOLD, IconBadge, MailBody, MemNote, Panel, Quote, Rows, Tile, Workbench, pills, step, type WbView } from "./parts";

export const teammateFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.t");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { team: S + 300, find: S + 600, mem: S + 2600, props: S + 3200, text1: S + 5600, ready: S + 7200, ask: S + 8400, allow: S + 13400, ran0: S + 13600, more: S + 13800, ran1: S + 14500, ran2: S + 15300, promote: S + 16500, okp: S + 20300, score: S + 20500, ans: S + 22600, done: S + 25000 };
  const rowAt = (i: number) => B.props + 300 + i * 650;
  const ranAt = [B.ran0, B.ran1, B.ran2];
  const inv = s.raw<Array<[string, string]>>("props.rows");

  const views: WbView[] = [
    { at: B.team, key: "team", icon: "user", label: s("team.tab"), node: (t) => (
      <Panel title={s("team.title")} sub={s("team.sub")}>
        <div className="flex h-full min-h-0 flex-col gap-2.5">
          <div className="dm-rise flex items-center gap-3 rounded-[16px] border border-(--d-line) p-3">
            <Person name="Penny" hue={HUES.mint} size={40} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="flex items-center gap-1.5 text-[14px] font-semibold">Penny<Chip tone="iris">{s("team.agent")}</Chip></p>
              <p className="mt-0.5 truncate text-[12px] text-(--d-muted)">{s("team.role")}</p>
            </div>
            <Status t={t} steps={[[0, s("team.shadow"), "warn"], [B.okp, s("team.supervised"), "success"]]} />
          </div>
          <ul className="grid grid-cols-1 gap-1.5 text-[12px] @3xl:grid-cols-2">
            {[["mail", s("team.mailbox")], ["hash", s("team.slack")], ["lock", s("team.allow")], ["brain", s("team.memory")]].map(([ic, tx], i) => (
              <li key={i} className="dm-rise flex items-center gap-2 rounded-xl bg-(--d-mist) px-2.5 py-1.5" style={{ animationDelay: `${i * 120}ms` }}><Ico name={ic} size={13} className="shrink-0 text-(--d-muted)" /><span className="truncate">{tx}</span></li>
            ))}
          </ul>
        </div>
      </Panel>
    ) },
    { at: B.props, key: "props", icon: "bolt", label: s("props.tab"), node: (t) => {
      const ran = ranAt.filter((x) => t >= x).length;
      return (
        <Panel title={s("props.title")} sub={s("props.sub")} right={ran === 0 ? <Chip tone="warn">{s("props.nothing")}</Chip> : <Chip tone="success">{s("props.ran", { count: ran })}</Chip>}>
          <Rows t={t} rows={inv.map(([a, b], i) => ({
            key: a, at: rowAt(i), lead: <IconBadge name="mail" />, title: a, sub: b, pickAt: t >= ranAt[i] ? ranAt[i] : undefined,
            right: t >= ranAt[i] ? <Chip tone="success" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{s("props.sent")}</Chip> : <Chip>{s("props.proposed")}</Chip>,
          }))} />
        </Panel>
      );
    } },
    { at: B.score, key: "score", icon: "check", label: s("score.tab"), node: (t) => (
      <Panel title={s("score.title")} sub={s("score.sub")}>
        <div className="flex h-full min-h-0 flex-col gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            <Tile label={s("score.accepted")} value="3 / 3" tone="success" />
            <Tile label={s("score.rejected")} value="0" />
            <Tile label={s("score.stage")} value={s("team.supervised")} />
          </div>
          <Rows t={t} rows={inv.map(([a, b], i) => ({ key: a, at: B.score + 300 + i * 450, lead: <IconBadge name="mail" />, title: a, sub: b, right: <Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{s("score.acceptedChip")}</Chip> }))} />
          <div className="dm-land mt-auto"><Banner title={s("score.banner")} sub={s("score.bannerSub")} tone="iris" /></div>
        </div>
      </Panel>
    ) },
  ];

  return {
    id: "teammate", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.find, s("steps.find.0")], [B.text1, tr("demos.ui.thinking")], [B.ready, s("steps.ready.0")], [B.ask, tr("demos.ui.thinking")], [B.more, s("steps.more.0")], [B.promote, tr("demos.ui.thinking")]],
      steps: [],
      blocks: [
        { at: B.find, node: pills([step(s.raw("steps.find"), B.find, B.props)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.text1, text: s("text1"), wps: 18 },
        { at: B.ready, node: pills([step(s.raw("steps.ready"), B.ready, B.ask - 200)]) },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Send" title={s("approval.title")} rows={[[s("approval.from"), "Penny"], [s("approval.to"), s("approval.toValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <MailBody to={s("approval.toValue")} subject={s("approval.subject")} lines={s.raw<string[]>("approval.lines")} toLabel={tr("demos.r6.ui.to")} subjectLabel={tr("demos.r6.ui.subject")} />
          </ApprovalCard>
        ) },
        { at: B.more, node: pills([step(s.raw("steps.more"), B.more, B.promote - 300)]) },
        { at: B.promote, node: (t) => (
          <ApprovalCard t={t} at={B.promote} approveAt={B.okp} kind="Review" title={s("promote.title")} rows={[[s("promote.now"), s("team.shadow")], [s("promote.next"), s("team.supervised")], [s("promote.still"), s("promote.stillValue")]]} allowLabel={s("promote.allow")} doneLabel={s("promote.done")} />
        ) },
        { at: B.ans, text: s("answer"), wps: 18 },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
