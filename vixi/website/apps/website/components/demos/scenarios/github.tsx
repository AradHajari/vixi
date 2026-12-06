import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ActButton, AppWindow, ApprovalCard, Chip, HUES, Person, ResultCard, cx, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { Rows } from "./surfaces";
import type { ScenarioScene } from "./types";

/* ---------- github.b: release notes from merged PRs ---------- */

const TONE = { Feature: "iris", Fix: "warn", Docs: "plain" } as const;

export const githubB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.github.b");
  const pB = scenarioMeta("github.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { read: SB + 700, group: SB + 2300, draft: SB + 3300, approve: SB + 4600, allow: SB + 6600, published: SB + 6800, reply: SB + 7000, done: SB + 8400 };
  const prs = tr.raw<string[]>("demos.scenarios.github.b.prs");
  const PRS: Array<[number, string, "Feature" | "Fix" | "Docs"]> = [
    [301, prs[0], "Feature"], [305, prs[1], "Feature"], [307, prs[2], "Fix"],
    [309, prs[3], "Fix"], [311, prs[4], "Docs"], [314, prs[5], "Feature"],
  ];
  return {
    app: "github",
    appLabel: "GitHub",
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <div className="relative h-full">
        <AppWindow app="github" title={<>acme/shop <span className="font-normal text-(--d-muted)">{s("surface.since")}</span></>} right={<span className="text-[11.5px] tabular-nums text-(--d-muted)">{s("surface.count")}</span>}>
          <div className="p-2.5 @3xl:p-3">
            <Rows t={t} rows={PRS.map(([n, title, kind], i) => ({
              key: String(n), litAt: [B.read + i * 260, B.read + (i + 1) * 260],
              lead: <Ico name="pr" size={16} className="shrink-0 text-(--d-iris)" />, title, sub: s("surface.merged", { n }),
              right: <span className={cx("dm-t", t >= B.group + i * 120 ? "opacity-100" : "opacity-0")}><Chip tone={TONE[kind]}>{s(`kinds.${kind}`)}</Chip></span>,
            }))} />
            <p className="mt-2 px-1 text-[11.5px] text-(--d-muted)">{s("surface.more")}</p>
          </div>
        </AppWindow>
        {t >= B.draft && (
          <div className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
            <p className="flex items-center gap-2 text-[12px]"><b>{s("notes.title")}</b><span className="text-(--d-muted)">{s("notes.by")}</span><span className="dm-stack ms-auto">
              <ActButton t={t} at={B.allow} className={cx("h-7 px-3 text-[12px]", t >= B.published && "is-gone")}>{s("notes.publish")}</ActButton>
              <span className={cx("self-center justify-self-end", t < B.published && "is-off")}><Chip tone="success">{s("notes.published")}</Chip></span>
            </span></p>
            <div className="mt-1.5 grid gap-x-4 text-[12px] leading-[18px] @3xl:grid-cols-3">
              <p>{s.rich("notes.new", { b: (c) => <b>{c}</b> })}</p>
              <p>{s.rich("notes.fixed", { b: (c) => <b>{c}</b> })}</p>
              <p>{s.rich("notes.docs", { b: (c) => <b>{c}</b> })}</p>
            </div>
          </div>
        )}
      </div>
    ),
    chat: {
      prompt: pB,
      status: [[B.read, s("status.read")], [B.group, s("status.group")], [B.draft, s("status.draft")], [B.approve, s("status.wait")], [B.allow, s("status.publish")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.read, done: B.group },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.group, done: B.draft },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: B.draft, done: B.approve },
      ],
      blocks: [
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Release" title={s("approval.title")} rows={[[s("approval.tagLabel"), s("approval.tag")], [s("approval.notesLabel"), s("approval.notes")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- github.c: why is CI failing ---------- */

const JOBS: Array<["install" | "lint" | "build" | "test" | "preview", "ok" | "fail" | "skip"]> = [["install", "ok"], ["lint", "ok"], ["build", "fail"], ["test", "skip"], ["preview", "skip"]];

export const githubC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.github.c");
  const pC = scenarioMeta("github.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { read: SC + 700, log: SC + 1500, cause: SC + 2800, card: SC + 3300, approve: SC + 4300, allow: SC + 6300, posted: SC + 6500, reply: SC + 6700, done: SC + 8100 };
  const rosa = s("rosa");
  return {
    app: "github",
    appLabel: "GitHub",
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <div className="relative h-full">
        <AppWindow app="github" title={<>acme/app <span className="font-normal text-(--d-muted)">{s("surface.run")}</span></>} right={<Chip tone="danger">{s("surface.failing")}</Chip>}>
          <div className="grid h-full grid-rows-[auto_minmax(0,1fr)] gap-2.5 p-2.5 @3xl:p-3">
            <ul className="flex flex-wrap gap-1.5">
              {JOBS.map(([j, st]) => (
                <li key={j} className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium dm-t", st === "fail" && t >= C.read ? "border-transparent bg-(--d-danger-soft) text-(--d-danger-text)" : "border-(--d-line) text-(--d-muted)")}>
                  <Ico name={st === "ok" ? "check" : st === "fail" ? "x" : "clock"} size={12} stroke={2.4} className={st === "ok" ? "text-(--d-success-text)" : undefined} />{s(`jobs.${j}`)}
                </li>
              ))}
            </ul>
            <div data-ltr className="dm-term min-h-0 overflow-hidden rounded-[12px] px-3 py-2 font-mono text-[11px] leading-[18px] @3xl:text-[11.5px]">
              <p className="text-white/50">build · pnpm build</p>
              {t >= C.log && <p className="dm-fade text-white/70">node v22.11.0</p>}
              {t >= C.log + 200 && <p className="dm-fade text-[#ff7a7f]">error: sharp doesn’t support node 22</p>}
              {t >= C.log + 400 && <p className="dm-fade text-white/50">  at install (node_modules/sharp/install.js:41)</p>}
              {t >= C.cause && <p className="dm-fade mt-1 text-[#ffb38a]">{s("log.first")}</p>}
              {t >= C.cause + 200 && <p className="dm-fade text-white/50">{s("log.green")}</p>}
            </div>
          </div>
        </AppWindow>
        {t >= C.posted && (
          <div className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
            <p className="flex items-center gap-2 text-[12px]"><AppTile app="slack" size={18} /><b># eng</b><span className="flex items-center gap-1 text-(--d-muted)">Vixi</span><span className="ms-auto text-[11px] text-(--d-muted)">{s("post.time")}</span></p>
            <p className="mt-1.5 text-[12.5px] leading-[18px]">{s.rich("post.text", { tag: (c) => <span className="rounded bg-(--d-iris-soft) px-0.5 text-(--d-iris-text)">{c}</span> })}</p>
          </div>
        )}
      </div>
    ),
    chat: {
      prompt: pC,
      status: [[C.read, s("status.read")], [C.cause, s("status.cause")], [C.approve, s("status.wait")], [C.allow, s("status.post")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.read, done: C.cause },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.cause, done: C.card },
      ],
      blocks: [
        { at: C.card, node: () => <ResultCard icon={<Person name={rosa} hue={HUES.rose} size={30} />} title={s("card.title")} sub={s("card.sub")} /> },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Post" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
