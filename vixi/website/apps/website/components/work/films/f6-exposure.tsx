/** Film 6: Fix an over-shared file in one click. Scan → 2 exposed files, owners and impact → approval → fixed → owners told → audit. */
import { localized } from "@/components/demos/i18n";
import { Ico } from "@/components/demos/icons";
import { ApprovalCard, Chip, HUES, cx, sendAt } from "@/components/demos/kit";
import { countUp } from "@/components/demos/timeline";
import { ChannelSurface } from "@/components/demos/scenarios/surfaces";
import type { FilmDef } from "./film";
import { AuditList, Banner, HOLD, IconBadge, MemNote, Panel, Rows, Tile, Workbench, pills, step, type WbView } from "./parts";

export const exposureFilm = localized((tr): FilmDef => {
  const s = tr.sub("work.films.x");
  const prompt = s("prompt");
  const S = sendAt(prompt);
  const B = { scan: S + 300, count: S + 600, r0: S + 3200, r1: S + 4400, mem: S + 4000, text: S + 5000, impact: S + 7000, ask: S + 10200, allow: S + 14400, fix: S + 14600, dm: S + 16400, audit: S + 19000, ans: S + 21400, done: S + 23800 };
  const files = [0, 1].map((i) => ({ n: s(`files.${i}.n`), s: s(`files.${i}.s`), c: s(`files.${i}.c`) }));
  const rowAt = [B.r0, B.r1];

  const scanView = (t: number) => {
    const n = countUp(t, B.count, B.r1 + 500, 1200);
    const fixed = (i: number) => t >= B.fix + i * 700;
    return (
      <Panel title={s("scan.title")} sub={s("scan.sub")} right={<span className="text-[12px] tabular-nums text-(--d-muted)">{s("scan.count", { count: n })}</span>}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <Rows t={t} rows={files.map((f, i) => ({
            key: f.n, at: rowAt[i], lead: <IconBadge name={i === 0 ? "drive" : "hash"} />,
            title: <span className={cx(fixed(i) && "wk-fixed")}>{f.n}</span>, sub: f.s,
            right: fixed(i) ? <Chip tone="success" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{s("scan.fixed")}</Chip> : <Chip tone="danger">{f.c}</Chip>,
          }))} />
          {t >= B.fix + 1500 && <div className="dm-land mt-auto"><Banner title={s("scan.banner")} sub={s("scan.bannerSub")} /></div>}
        </div>
      </Panel>
    );
  };

  const views: WbView[] = [
    { at: B.scan, key: "scan", icon: "eye", label: s("scan.tab"), node: scanView },
    { at: B.impact, key: "impact", icon: "user", label: s("impact.tab"), node: (t) => (
      <Panel title={s("impact.title")} sub={s("impact.sub")}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          {[0, 1].map((i) => (
            <div key={i} className={cx("rounded-[14px] border border-(--d-line) p-3 dm-t", t >= B.impact + 200 + i * 1400 ? "opacity-100" : "translate-y-1 opacity-0")}>
              <p className="flex items-center gap-2 text-[13px] font-semibold"><IconBadge name={i === 0 ? "drive" : "hash"} /><span className="min-w-0 truncate">{files[i].n}</span></p>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                <Tile label={s("impact.sees")} value={s(`impact.${i}.sees`)} tone="danger" />
                <Tile label={s("impact.owner")} value={s(`impact.${i}.owner`)} />
                <Tile label={s("impact.has")} value={s(`impact.${i}.has`)} tone="warn" />
              </div>
            </div>
          ))}
        </div>
      </Panel>
    ) },
    { at: B.fix, key: "scan", icon: "eye", label: s("scan.tab"), node: scanView },
    { at: B.dm, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title={s("dm.title")} sub={s("dm.sub")}
        msgs={[0, 1].map((i) => ({ who: "Vixi AI", hue: HUES.ink, time: "11:20", at: B.dm + 300 + i * 1200, text: s(`dm.${i}`) }))}
        composer={{ placeholder: s("dm.placeholder") }} />
    ) },
    { at: B.audit, key: "audit", icon: "shield", label: s("audit.tab"), node: (t) => (
      <AuditList t={t} title={s("audit.title")} sub={s("audit.sub")}
        rows={[0, 1, 2].map((i) => ({ at: B.audit + 300 + i * 650, icon: (["lock", "hash", "bell"] as const)[i], text: s(`audit.rows.${i}.t`), who: s(`audit.rows.${i}.w`) }))} />
    ) },
  ];

  return {
    id: "exposure", tab: s("tab"), title: s("title"), prompt, appLabel: s("appLabel"), duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.scan, s("steps.scan.0")], [B.text, tr("demos.ui.thinking")], [B.impact, s("steps.owners.0")], [B.ask, tr("demos.ui.thinking")], [B.fix, s("steps.fix.0")], [B.dm, s("steps.tell.0")], [B.audit, s("steps.log.0")]],
      steps: [],
      blocks: [
        { at: B.scan, node: pills([step(s.raw("steps.scan"), B.scan, B.mem + 800)]) },
        { at: B.mem, node: () => <MemNote label={s("mem.label")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.text, text: s("text"), wps: 18 },
        { at: B.impact, node: pills([step(s.raw("steps.owners"), B.impact, B.ask - 300)]) },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Change" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}
            rows={[[files[0].n, s("approval.r0")], [files[1].n, s("approval.r1")], [s("approval.notify"), s("approval.notifyValue")]]} />
        ) },
        { at: B.fix, node: pills([step(s.raw("steps.fix"), B.fix, B.dm - 200), step(s.raw("steps.tell"), B.dm, B.audit - 200), step(s.raw("steps.log"), B.audit, B.audit + 2200)]) },
        { at: B.ans, text: s("answer"), wps: 18 },
      ],
      doneAt: B.done, doneLabel: s("doneLabel"),
    },
  };
});
