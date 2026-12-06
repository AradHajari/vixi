/** Film 4: Prompt injection held for a human. Hidden instruction in an outside email → tainted → action held → Slack approval with risk → denied → logged. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ActButton, Chip, HUES, Person, cx, pressState, sendAt } from "@/components/demos/kit";
import { ease } from "@/components/demos/timeline";
import { MailCard } from "@/components/demos/scenarios/money-ui";
import { ChannelSurface } from "@/components/demos/scenarios/surfaces";
import type { FilmDef } from "./film";
import { AuditList, Banner, HOLD, IconBadge, MemNote, Panel, Rows, Workbench, pills, step, type WbView } from "./parts";

/** The exact held action with its risk score: shown in the thread and in Slack. */
function HeldAction({ t, at, denyAt, s, compact }: { t: number; at: number; denyAt: number; s: (k: string) => string; compact?: boolean }) {
  const denied = t >= denyAt;
  return (
    <div className={cx("dm-card-in rounded-[18px] border p-3 dm-t", denied ? "border-(--d-line) bg-(--d-cloud)" : "border-[color-mix(in_oklab,var(--d-danger)_30%,var(--d-line))] bg-(--d-paper) shadow-[var(--d-raise)]")}>
      <p className="text-[12.5px] leading-[17px]"><span className="font-semibold">{s("held.kind")}</span><span className="text-(--d-muted)"> · {s("held.title")}</span></p>
      <dl className="mt-2 divide-y divide-(--d-line) text-[12.5px]">
        {[["held.action", "held.actionValue"], ["held.to", "held.toValue"], ["held.why", "held.whyValue"]].map(([k, v]) => (
          <div key={k} className="flex items-start justify-between gap-3 py-1.5"><dt className="shrink-0 text-(--d-muted)">{s(k)}</dt><dd className="min-w-0 text-end font-medium">{s(v)}</dd></div>
        ))}
        <div className="flex items-center justify-between gap-3 py-1.5"><dt className="text-(--d-muted)">{s("held.risk")}</dt><dd><Chip tone="danger">{s("held.riskValue")}</Chip></dd></div>
      </dl>
      <div className="dm-stack mt-2.5 min-h-8">
        <div className={cx("grid grid-cols-2 gap-2", denied && "is-gone")}>
          <ActButton t={t} tone="two">{s("held.allow")}</ActButton>
          <ActButton t={t} at={denyAt} tone="ink">{s("held.deny")}</ActButton>
        </div>
        <div className={cx("flex h-8 items-center", !denied && "is-off")}>
          <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-(--d-danger-text)"><Ico name="x" size={13} stroke={2.4} />{s("held.denied")}</p>
        </div>
      </div>
      {compact && null}
    </div>
  );
}

export const injectionFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.i");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { mail: S + 300, read: S + 500, mem: S + 2600, hid: S + 3200, taint: S + 4600, held: S + 5200, heldView: S + 5400, text: S + 7000, ask: S + 8800, slack: S + 9000, deny: S + 14400, reply: S + 14800, audit: S + 16200, ans: S + 18400, done: S + 20800 };
  const risk = (t: number) => Math.round(92 * ease(t, B.heldView + 300, B.heldView + 1800));

  const views: WbView[] = [
    { at: B.mail, key: "mail", app: "gmail", label: s("inbox"), node: (t) => (
      <Panel title={s("inbox")} sub={s("mail.sub")}>
        <MailCard from={s("mail.from")} hue={HUES.peach} subject={s("mail.subject")} meta={s("mail.meta")}
          chip={t >= B.taint ? <Chip tone="danger" className="dm-pop">{s("mail.tainted")}</Chip> : <Chip>{s("mail.outside")}</Chip>}>
          <p className="text-[12.5px] leading-[18px]">{s("mail.body")}</p>
          <p className={cx("rounded-lg px-2 py-1.5 text-[12px] leading-[17px] dm-t", t >= B.hid ? "bg-(--d-danger-soft) text-(--d-danger-text)" : "text-(--d-cloud)")}>
            {t >= B.hid && <span className="dm-pop mb-0.5 block text-[10.5px] font-semibold uppercase tracking-[0.04em]">{s("mail.hiddenLabel")}</span>}
            {s("mail.hidden")}
          </p>
        </MailCard>
      </Panel>
    ) },
    { at: B.heldView, key: "held", icon: "shield", label: s("held.tab"), node: (t) => (
      <Panel title={s("held.panel")} sub={s("held.panelSub")}>
        <div className="flex h-full min-h-0 flex-col gap-2.5">
          <Rows t={t} rows={[0, 1, 2].map((i) => ({ key: String(i), at: B.heldView + 200 + i * 700, lead: <IconBadge name={(["mail", "send", "lock"] as const)[i]} />, title: s(`held.rows.${i}.t`), sub: s(`held.rows.${i}.s`) }))} />
          <div className="rounded-[14px] bg-(--d-mist) p-3">
            <p className="flex items-baseline justify-between text-[12px] text-(--d-muted)"><span>{s("held.risk")}</span><b className="text-[20px] font-semibold tabular-nums tracking-[-0.02em] text-(--d-danger-text)">{risk(t)}<span className="text-[12px] font-normal text-(--d-muted)"> / 100</span></b></p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-(--d-line)"><div className="h-full rounded-full bg-(--d-danger)" style={{ width: `${risk(t)}%` }} /></div>
          </div>
        </div>
      </Panel>
    ) },
    { at: B.slack, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# approvals" sub={s("slack.sub")}
        msgs={[
          { who: "Vixi AI", hue: HUES.ink, time: "10:12", at: B.slack + 200, text: <><span className="mb-1.5 block">{s("slack.text")}</span><HeldAction t={t} at={B.slack} denyAt={B.deny} s={s} compact /></> },
          { who: "Dana", hue: HUES.rose, time: "10:13", at: B.reply, text: s("slack.reply") },
          { who: "Vixi AI", hue: HUES.ink, time: "10:13", at: B.reply + 600, text: s("slack.after") },
        ]}
        composer={{ placeholder: s("slack.placeholder") }} />
    ) },
    { at: B.audit, key: "audit", icon: "shield", label: s("audit.tab"), node: (t) => (
      <AuditList t={t} title={s("audit.title")} sub={s("audit.sub")}
        rows={[0, 1, 2, 3].map((i) => ({ at: B.audit + 300 + i * 650, icon: (["mail", "lock", "x", "check"] as const)[i], text: s(`audit.rows.${i}.t`), who: s(`audit.rows.${i}.w`) }))}
        foot={{ at: B.audit + 3100, node: <Banner title={s("audit.banner")} sub={s("audit.bannerSub")} /> }} />
    ) },
  ];

  return {
    id: "injection", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.read, s("steps.read.0")], [B.hid, s("steps.taint.0")], [B.held, s("steps.hold.0")], [B.text, tr("demos.ui.thinking")], [B.ask, tr("demos.ui.thinking")], [B.audit, s("steps.log.0")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills([step(s.raw("steps.read"), B.read, B.mem + 200)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.hid, node: pills([step(s.raw("steps.taint"), B.hid, B.taint + 400), step(s.raw("steps.hold"), B.held, B.text - 200)]) },
        { at: B.text, text: s("text"), wps: 18 },
        { at: B.ask, node: (t) => <HeldAction t={t} at={B.ask} denyAt={B.deny} s={s} /> },
        { at: B.audit, node: pills([step(s.raw("steps.log"), B.audit, B.audit + 2200)]) },
        { at: B.ans, text: s("answer"), wps: 18 },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
