/** Film 5: Offboarding without losing the knowledge. Directory removes Sam (SCIM) → sessions revoked → handoff memory → the team asks and gets the answer. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ApprovalCard, Chip, HUES, Person, ResultCard, cx, sendAt } from "@/components/demos/kit";
import type { FilmDef } from "./film";
import { AuditList, Banner, HOLD, IconBadge, MemNote, Panel, Quote, Rows, Src, Workbench, pills, step, type WbView } from "./parts";

export const offboardingFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.o");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { dir: S + 300, scim: S + 1800, read: S + 500, sess: S + 3200, rev: S + 3500, mem: S + 6000, memNote: S + 6200, ask: S + 8200, allow: S + 12600, audit: S + 13000, q: S + 15400, askView: S + 15600, find: S + 16000, ans: S + 17800, cite: S + 20200, done: S + 22800 };
  const notes = s.raw<string[]>("memory.notes");
  const noteAt = (i: number) => B.mem + 400 + i * 600;
  const people = [["Dana", HUES.rose], ["Priya", HUES.sky], ["Sam", HUES.sand]] as const;
  const sessions = s.raw<string[]>("sess.rows");

  const views: WbView[] = [
    { at: B.dir, key: "dir", icon: "user", label: s("dir.tab"), node: (t) => (
      <Panel title={s("dir.title")} sub={s("dir.sub")} right={<Chip tone="iris">SCIM</Chip>}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <Rows t={t} rows={people.map(([n, h], i) => {
            const gone = n === "Sam" && t >= B.scim;
            return { key: n, at: B.dir + 200 + i * 300, lead: <Person name={n} hue={h} size={32} />, title: n, sub: s(`dir.roles.${i}`), dimAt: gone ? B.scim : undefined,
              right: gone ? <Chip tone="danger" className="dm-pop">{s("dir.removed")}</Chip> : <Chip tone="success">{s("dir.active")}</Chip> };
          })} />
          {t >= B.scim + 400 && <div className="dm-land mt-auto"><Banner title={s("dir.banner")} sub={s("dir.bannerSub")} tone="iris" /></div>}
        </div>
      </Panel>
    ) },
    { at: B.sess, key: "sess", icon: "lock", label: s("sess.tab"), node: (t) => (
      <Panel title={s("sess.title")} sub="Sam">
        <Rows t={t} rows={sessions.map((x, i) => ({ key: x, at: B.sess + 200 + i * 400, lead: <IconBadge name={(["laptop", "phone", "globe"] as const)[i]} />, title: x, sub: s("sess.sub"),
          right: t >= B.rev + i * 700 ? <Chip tone="success" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{s("sess.revoked")}</Chip> : <Chip tone="warn">{s("sess.active")}</Chip> }))} />
      </Panel>
    ) },
    { at: B.mem, key: "mem", app: "memory", label: s("memory.tab"), node: (t) => (
      <Panel title={s("memory.title")} sub={s("memory.sub")} right={t >= B.allow ? <Chip tone="success" className="dm-pop">{s("memory.saved")}</Chip> : <Chip tone="warn">{s("memory.draft")}</Chip>}>
        <Rows t={t} rows={notes.map((n, i) => ({ key: n, at: noteAt(i), lead: <IconBadge name="bookmark" />, title: n }))} />
      </Panel>
    ) },
    { at: B.audit, key: "audit", icon: "shield", label: s("audit.tab"), node: (t) => (
      <AuditList t={t} title={s("audit.title")} sub={s("audit.sub")}
        rows={[0, 1, 2].map((i) => ({ at: B.audit + 300 + i * 650, icon: (["user", "lock", "bookmark"] as const)[i], text: s(`audit.rows.${i}.t`), who: s(`audit.rows.${i}.w`) }))} />
    ) },
    { at: B.askView, key: "ask", icon: "search", label: s("ask.tab"), node: (t) => (
      <Panel title={s("ask.title")} sub="Priya">
        <div className="flex h-full min-h-0 flex-col gap-2.5">
          <p className="dm-rise ms-auto max-w-[88%] rounded-[16px] rounded-ee-[5px] bg-(--d-ink) px-3 py-1.5 text-[12.5px] leading-[17px] text-(--d-on-ink)">{s("q")}</p>
          {t >= B.find + 1500 && (
            <div className="dm-rise rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3 text-[12.5px] leading-[18px]">
              <p>{s("ask.answer")}</p>
              <p className="mt-2"><Src>{s("ask.src")}</Src></p>
            </div>
          )}
        </div>
      </Panel>
    ) },
  ];

  return {
    id: "offboarding", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.read, s("steps.dir.0")], [B.rev, s("steps.sess.0")], [B.mem, s("steps.mem.0")], [B.ask, tr("demos.ui.thinking")], [B.find, s("steps.find.0")], [B.ans, tr("demos.ui.thinking")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills([step(s.raw("steps.dir"), B.read, B.sess), step(s.raw("steps.sess"), B.rev, B.mem - 300)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.mem + 300, node: pills([step(s.raw("steps.mem"), B.mem + 300, B.ask - 300)]) },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Memory" title={s("approval.title")} rows={[[s("approval.notes"), s("approval.notesValue")], [s("approval.shared"), s("approval.sharedValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.label")}>{s("approval.text")}</Quote>
          </ApprovalCard>
        ) },
        { at: B.q, node: () => (
          <div className="flex flex-col items-end gap-1">
            <p className="max-w-[86%] rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14px] leading-[20px] text-(--d-on-ink)">{s("q")}</p>
            <span className="pe-1 text-[11px] text-(--d-muted)">{s("qBy")}</span>
          </div>
        ) },
        { at: B.find, node: pills([step(s.raw("steps.find"), B.find, B.ans - 300)]) },
        { at: B.ans, text: s("answer"), wps: 18 },
        { at: B.cite, node: () => <ResultCard icon={<IconBadge name="bookmark" />} title={s("cite.title")} sub={s("cite.sub")} right={<Chip tone="iris">{s("cite.chip")}</Chip>} /> },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
