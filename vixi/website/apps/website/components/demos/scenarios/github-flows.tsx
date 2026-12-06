/**
 * Round 6: the three GitHub films, rebuilt as full chained jobs where every stage has its own surface.
 *
 * github.a  PR list with status chips -> Claude Code reviews the urgent one -> review posted -> reminder at 3.
 * github.b  Merged PRs -> release notes in your style -> Claude Code tests, tags, deploys (after your OK) -> post in #team.
 * github.c  Red build -> the cause -> Claude Code fixes it, tests pass -> PR with live checks -> told in #eng.
 *
 * The earlier films stay in github.tsx (githubB / githubC) and scenes/github.tsx (the old github.a); their keys
 * (demos.scenarios.github.b/.c, demos.scenes.github) remain in the messages. Copy: demos.scenarios.github.a2 / b2 / c2.
 */
import type { ReactNode } from "react";
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, AppWindow, Chip, HUES, Person, ResultCard, Spinner, cx, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { CodeTerm, ENGINE_NAME, type CodeLine } from "../code-term";
import { pills } from "./code-cart";
import { PrLink, PrReviewPanel, ReminderCard, Staged, type ReviewComment, type StageLayer } from "./code-stages";
import { scenarioMeta } from "./meta";
import { ChannelSurface, DiffSheet, Rows, PromptCard } from "./surfaces";
import type { ScenarioScene } from "./types";

const GREEN = "text-[#5fe3b0]";
const RED = "text-[#ff7a7f]";

/* ---------- github.a: which PRs need me today, review the urgent one, post, remind me ---------- */

type Status = "needs" | "urgent" | "waiting" | "approved";
const TONE: Record<Status, "warn" | "danger" | "plain" | "success"> = { needs: "warn", urgent: "danger", waiting: "plain", approved: "success" };

export const githubA2 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.github.a2");
  const ui = tr.sub("demos.code");
  const p = scenarioMeta("github.a", tr).prompt;
  const S = sendAt(p);
  const T = {
    read: S + 500, chips: S + 1500, found: S + 4000, pick: S + 4900, mem: S + 5000, ask: S + 5700, promptCard: S + 5900, run: S + 6400, got: S + 9400, diff: S + 9600, card: S + 10800,
    approve: S + 11700, allow: S + 13700, post: S + 13900, verdict: S + 16100, remind: S + 16900, reply: S + 16700, done: S + 19400,
  };
  const PROMPT = s("prompt");
  const PRS: Array<[number, string, string, Status[], string]> = [
    [231, s("prs.0"), "Lena", ["needs"], HUES.violet],
    [232, s("prs.1"), "Omar", ["waiting"], HUES.mint],
    [233, s("prs.2"), "Omar", ["urgent", "needs"], HUES.mint],
    [234, s("prs.3"), "Jules", ["approved"], HUES.peach],
    [235, s("prs.4"), "Sam", ["waiting"], HUES.sky],
    [236, s("prs.5"), "Sam", ["needs"], HUES.sky],
  ];
  const at = (i: number) => T.chips + i * 420;
  const need = PRS.filter(([, , , st]) => st.includes("needs")).length;
  const comments: ReviewComment[] = [
    { at: T.post + 400, where: "src/upload.ts:28", text: s("comments.0"), kind: "bug", label: s("kind.bug") },
    { at: T.post + 1300, where: "tests/upload.test.ts", text: s("comments.1"), kind: "nit", label: s("kind.nit") },
  ];

  const LINES: CodeLine[] = [
    { at: T.run, kind: "prompt", text: PROMPT },
    { at: T.run + 300, kind: "say", text: s("say1") },
    { at: T.run + 700, kind: "tool", tone: "ok", head: "Bash(gh pr checkout 233)", out: [{ at: T.run + 900, text: "Switched to branch 'omar/photo-crash'" }] },
    { at: T.run + 1100, kind: "tool", tone: "ok", head: "Read(src/upload.ts)", out: [{ at: T.run + 1250, text: "Read 74 lines" }] },
    { at: T.run + 1500, kind: "tool", tone: "ok", head: "Bash(pnpm test)", out: [{ at: T.run + 2300, text: <><span className={GREEN}>✓ 31 passed</span>, none for an empty upload</> }] },
    { at: T.run + 1600, until: T.got, kind: "work", text: "Reviewing 2 files…" },
    { at: T.got, kind: "tool", tone: "err", head: <><span className={RED}>upload.ts:28</span> <span className="text-white/75">{s("findings.0")}</span></> },
    { at: T.got + 300, kind: "tool", tone: "dim", head: <><span className="text-white/60">upload.test.ts</span> <span className="text-white/75">{s("findings.1")}</span></> },
    { at: T.got + 900, kind: "say", text: s("say2") },
  ];

  const layers: StageLayer[] = [
    { key: "review", from: T.run - 200, to: T.post, node: (t) => (
      <CodeTerm t={t} engine="claude" cwd="~/dev/app" lines={LINES}
        sheets={[{ key: "diff", from: T.diff, to: T.post, node: () => (
          <DiffSheet file="src/upload.ts" add={1} del={1} flag={3}
            lines={[[" ", "export async function upload(file?: File) {"], ["-", "  const size = file.size;"], ["+", "  const size = file?.size ?? 0;"], [" ", "  return send(file);"]]}
            note={s.rich("diffNote", { b: (c) => <b>{c}</b> })} />
        ) }]} />
    ) },
    { key: "posted", from: T.post, node: (t) => (
      <div className="relative h-full">
        <PrReviewPanel t={t} repo="vixi/app" title={s("prs.2")} num={233} status={s("open")} by={s("by")} comments={comments} verdict={s("verdict")} verdictAt={T.verdict - 700} />
        <ReminderCard t={t} at={T.remind} time="3:00 pm" text={s("reminder.title")} sub={s("reminder.sub")} />
      </div>
    ) },
  ];

  const list = (t: number) => (
    <AppWindow app="github" title={<>vixi/app <span className="font-normal text-(--d-muted)">· {s("tab")}</span></>}
      right={<span className="text-[11.5px] tabular-nums text-(--d-muted)">{s("needYou", { count: t >= T.found ? need : 0 })}</span>}>
      <div className="h-full overflow-hidden p-2.5 @3xl:p-3">
        <Rows t={t} rows={PRS.map(([n, title, who, st, hue], i) => ({
          key: String(n), litAt: [at(i) - 420, at(i)], pickAt: n === 233 ? T.pick : undefined, dimAt: n !== 233 ? T.pick : undefined,
          lead: <Ico name="pr" size={16} className="shrink-0 text-(--d-success-text)" />, title, sub: s("by2", { n, who }),
          right: (
            <span className="flex shrink-0 items-center gap-1">
              {st.map((k, j) => <span key={k} className={cx("dm-t", t >= at(i) ? "opacity-100" : "opacity-0")} style={{ transitionDelay: `${j * 90}ms` }}><Chip tone={TONE[k]}>{s(`status.${k}`)}</Chip></span>)}
              <span className={cx("dm-t ms-1", t >= at(i) ? "scale-100 opacity-100" : "scale-75 opacity-0")}><Person name={who} hue={hue} size={22} /></span>
            </span>
          ),
        }))} />
      </div>
    </AppWindow>
  );

  const steps1: ChatStep[] = [
    { running: s("steps.readRunning"), label: s("steps.read"), at: T.read, done: T.found },
    { running: s("steps.foundRunning"), label: s("steps.found"), at: T.found, done: T.mem },
    { running: s("steps.mem"), label: s("steps.mem"), at: T.mem, done: T.ask },
    { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.claude }), label: s("steps.asked"), at: T.ask, done: T.run },
  ];

  return {
    app: "github",
    appLabel: "GitHub",
    duration: T.done + HOLD,
    moments: { done: T.done },
    Surface: ({ t }) => <Staged t={t} layers={layers}>{list(t)}</Staged>,
    chat: {
      prompt: p,
      status: [[T.read, s("status.read")], [T.ask, s("status.ask")], [T.got, s("status.check")], [T.approve, ui("status.wait")], [T.post, s("status.post")]],
      steps: [],
      blocks: [
        { at: T.read, node: pills(steps1) },
        { at: T.found + 300, only: "phone", node: () => (
          <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <ul className="flex flex-col gap-1.5 text-[12.5px] leading-[17px]">
              {PRS.filter(([, , , st]) => st.includes("needs")).map(([n, title, , st]) => (
                <li key={n} className="flex items-center gap-1.5"><Chip tone={TONE[st[0]]} className="shrink-0">{s(`status.${st[0]}`)}</Chip><span className="truncate">{title}</span></li>
              ))}
            </ul>
          </div>
        ) },
        { at: T.promptCard, only: "phone", node: () => <PromptCard engine="claude" text={PROMPT} /> },
        { at: T.run, node: pills([{ running: s("checkRunning"), label: s("steps.found2"), at: T.got, done: T.card }]) },
        { at: T.card, node: () => (
          <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <p className="text-[11.5px] text-(--d-muted)">{s("comments.title")}</p>
            <ul className="mt-1.5 flex flex-col gap-1.5 text-[12.5px] leading-[17px]">
              <li className="flex gap-1.5"><Chip tone="danger" className="shrink-0">{s("kind.bug")}</Chip><span>{s("comments.0")}</span></li>
              <li className="flex gap-1.5"><Chip className="shrink-0">{s("kind.nit")}</Chip><span>{s("comments.1")}</span></li>
            </ul>
          </div>
        ) },
        { at: T.approve, node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Review" title={s("approval.title")}
            rows={[[s("approval.review"), s("approval.reviewVal")], [s("approval.comments"), s("approval.commentsVal")], [s("approval.reminder"), s("approval.reminderVal")]]}
            allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: T.post, node: pills([
          { running: s("steps.postRunning"), label: s("steps.posted"), at: T.post, done: T.verdict },
          { running: s("steps.remindRunning"), label: s("steps.reminded"), at: T.verdict, done: T.remind },
        ]) },
        { at: T.reply, text: s("reply") },
        { at: T.remind + 400, node: () => <ResultCard icon={<AppTile app="calendar" size={30} />} title={s("card.title")} sub={s("card.sub")} /> },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- github.b: ship this week's release ---------- */

const KIND_TONE = { Feature: "iris", Fix: "warn", Docs: "plain" } as const;

export const githubB2 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.github.b2");
  const old = tr.sub("demos.scenarios.github.b");
  const ui = tr.sub("demos.code");
  const p = scenarioMeta("github.b", tr).prompt;
  const S = sendAt(p);
  const B = {
    read: S + 500, group: S + 2300, mem: S + 2500, draft: S + 3300, ask: S + 5000, run: S + 5400, test: S + 6000, pass: S + 7300, build: S + 7600, built: S + 8700, ready: S + 9000,
    approve: S + 9700, allow: S + 11700, tag: S + 11900, deploy: S + 13000, live: S + 14500, slack: S + 15000, type: S + 15600, sent: S + 17900, react: S + 19000, reply: S + 18200, done: S + 20800,
  };
  const prs = tr.raw<string[]>("demos.scenarios.github.b.prs");
  const PRS: Array<[number, string, "Feature" | "Fix" | "Docs"]> = [
    [301, prs[0], "Feature"], [305, prs[1], "Feature"], [307, prs[2], "Fix"], [309, prs[3], "Fix"], [311, prs[4], "Docs"], [314, prs[5], "Feature"],
  ];
  const PROMPT = s("prompt");
  const post = s("slack.text");

  const LINES: CodeLine[] = [
    { at: B.run, kind: "prompt", text: PROMPT },
    { at: B.run + 300, kind: "say", text: s("say1") },
    { at: B.run + 600, kind: "tool", tone: "ok", head: "Bash(git pull)", out: [{ at: B.run + 750, text: "Already up to date. 14 PRs since v2.3" }] },
    { at: B.test, kind: "tool", tone: "ok", head: "Bash(pnpm test)", out: [{ at: B.pass, text: <><span className={GREEN}>✓ 312 passed</span> in 9.8s</> }] },
    { at: B.test + 200, until: B.pass, kind: "work", text: "Running 312 tests…" },
    { at: B.build, kind: "tool", tone: "ok", head: "Bash(pnpm build)", out: [{ at: B.built, text: <span className={GREEN}>✓ Built in 41s</span> }] },
    { at: B.build + 200, until: B.built, kind: "work", text: "Building…" },
    { at: B.ready, kind: "say", text: s("say2") },
    { at: B.tag, kind: "prompt", text: s("tagPrompt"), from: ui("followUpFrom") },
    { at: B.tag + 500, kind: "tool", tone: "ok", head: "Bash(git tag v2.4 && git push --tags)", out: [{ at: B.tag + 900, text: "* [new tag] v2.4 → v2.4" }] },
    { at: B.deploy, kind: "tool", tone: "ok", head: "Bash(pnpm deploy --prod)", out: [{ at: B.live, text: <span className={GREEN}>✓ v2.4 is live on vixi.app</span> }] },
    { at: B.deploy + 200, until: B.live, kind: "work", text: "Deploying…" },
  ];

  const layers: StageLayer[] = [
    { key: "term", from: B.run - 200, to: B.slack - 100, node: (t) => <CodeTerm t={t} engine="claude" cwd="~/dev/shop" lines={LINES} /> },
    { key: "slack", from: B.slack, node: (t) => (
      <ChannelSurface t={t} title={s("slack.channel")} sub={s("slack.sub")}
        msgs={[
          { who: "Dana", hue: HUES.peach, time: "9:30", text: s("slack.m0"), dim: true },
          { who: s("slack.you"), hue: HUES.violet, time: s("slack.now"), tuti: true, at: B.sent + 100, text: post, react: { at: B.react, text: s("slack.react") } },
        ]}
        composer={{ placeholder: s("slack.placeholder"), text: post, typeAt: B.type, until: B.sent }} />
    ) },
  ];

  const notes = (t: number) => t >= B.draft && (
    <div className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
      <p className="flex items-center gap-2 text-[12px]"><b>{old("notes.title")}</b><span className="text-(--d-muted)">{old("notes.by")}</span></p>
      <div className="mt-1.5 grid gap-x-4 text-[12px] leading-[18px] @3xl:grid-cols-3">
        <p>{old.rich("notes.new", { b: (c) => <b>{c}</b> })}</p>
        <p>{old.rich("notes.fixed", { b: (c) => <b>{c}</b> })}</p>
        <p>{old.rich("notes.docs", { b: (c) => <b>{c}</b> })}</p>
      </div>
    </div>
  );

  const base = (t: number) => (
    <div className="relative h-full">
      <AppWindow app="github" title={<>vixi/shop <span className="font-normal text-(--d-muted)">{old("surface.since")}</span></>} right={<span className="text-[11.5px] tabular-nums text-(--d-muted)">{old("surface.count")}</span>}>
        <div className="p-2.5 @3xl:p-3">
          <Rows t={t} rows={PRS.map(([n, title, kind], i) => ({
            key: String(n), litAt: [B.read + i * 260, B.read + (i + 1) * 260],
            lead: <Ico name="pr" size={16} className="shrink-0 text-(--d-iris)" />, title, sub: old("surface.merged", { n }),
            right: <span className={cx("dm-t", t >= B.group + i * 120 ? "opacity-100" : "opacity-0")}><Chip tone={KIND_TONE[kind]}>{old(`kinds.${kind}`)}</Chip></span>,
          }))} />
          <p className="mt-2 px-1 text-[11.5px] text-(--d-muted)">{old("surface.more")}</p>
        </div>
      </AppWindow>
      {notes(t)}
    </div>
  );

  const steps1: ChatStep[] = [
    { running: old("steps.0.running"), label: old("steps.0.label"), at: B.read, done: B.mem },
    { running: s("steps.mem"), label: s("steps.mem"), at: B.mem, done: B.draft },
    { running: s("steps.draftRunning"), label: s("steps.draft"), at: B.draft, done: B.ask },
    { running: ui("working", { engine: ENGINE_NAME.claude }), label: s("steps.checked"), at: B.ask, done: B.ready },
  ];

  return {
    app: "github",
    appLabel: "GitHub",
    duration: B.done + HOLD,
    moments: { done: B.done },
    Surface: ({ t }) => <Staged t={t} layers={layers}>{base(t)}</Staged>,
    chat: {
      prompt: p,
      status: [[B.read, old("status.read")], [B.group, old("status.group")], [B.ask, s("status.test")], [B.approve, old("status.wait")], [B.tag, s("status.ship")], [B.slack, s("status.post")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills(steps1) },
        { at: B.draft + 400, only: "phone", node: () => (
          <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5 text-[12.5px] leading-[18px]">
            <p className="text-[11.5px] text-(--d-muted)">{old("notes.title")} {old("notes.by")}</p>
            <p className="mt-1">{old.rich("notes.new", { b: (c) => <b>{c}</b> })}</p>
            <p>{old.rich("notes.fixed", { b: (c) => <b>{c}</b> })}</p>
          </div>
        ) },
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Release" title={s("approval.title")}
            rows={[[old("approval.tagLabel"), old("approval.tag")], [s("approval.deploy"), s("approval.deployVal")], [old("approval.notesLabel"), s("approval.notesVal")], [s("approval.post"), s("approval.postVal")]]}
            allowLabel={old("approval.allow")} doneLabel={old("approval.done")} />
        ) },
        { at: B.tag, node: pills([
          { running: s("steps.tagRunning"), label: s("steps.tagged"), at: B.tag, done: B.deploy },
          { running: s("steps.deployRunning"), label: s("steps.deployed"), at: B.deploy, done: B.live },
          { running: s("steps.postRunning"), label: s("steps.posted"), at: B.slack, done: B.sent + 300 },
        ]) },
        { at: B.reply, text: s("reply") },
        { at: B.react + 300, node: () => <ResultCard icon={<AppTile app="slack" size={30} />} title={s("card.title")} sub={s("card.sub")} /> },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- github.c: why is the build failing, fix it, PR, tell #eng ---------- */

const JOBS: Array<["install" | "lint" | "build" | "test" | "preview", "ok" | "fail" | "skip"]> = [["install", "ok"], ["lint", "ok"], ["build", "fail"], ["test", "skip"], ["preview", "skip"]];

function ChecksPanel({ t, title, num, branch, at, ends, labels }: { t: number; title: string; num: number; branch: string; at: number; ends: number[]; labels: { tab: string; open: string; all: string; names: string[]; mergeable: string } }) {
  const allDone = t >= ends[ends.length - 1];
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)" data-checks={allDone ? "passed" : "running"}>
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="github" size={22} />
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold"><span dir="ltr">vixi/app</span> <span className="font-normal text-(--d-muted)">· {labels.tab}</span></p>
        <Chip tone="success"><Ico name="pr" size={11} />{labels.open}</Chip>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden p-3.5 @3xl:p-4">
        <p className="text-[15px] font-semibold leading-[20px]">{title} <span className="font-normal text-(--d-muted)">#{num}</span></p>
        <p className="mt-0.5 text-[11.5px] text-(--d-muted)"><span dir="ltr">{branch} → main</span></p>
        <ul className="mt-3 divide-y divide-(--d-line) rounded-[14px] border border-(--d-line)">
          {labels.names.map((name, i) => {
            const start = at + i * 250;
            const done = t >= ends[i];
            const shown = t >= start;
            return (
              <li key={name} className={cx("flex items-center gap-2.5 px-3 py-2 text-[12.5px] dm-t", shown ? "opacity-100" : "opacity-30")}>
                {done ? <span className="inline-flex size-5 items-center justify-center rounded-full bg-(--d-success-soft) text-(--d-success-text)"><Ico name="check" size={12} stroke={2.6} /></span> : shown ? <span className="inline-flex size-5 items-center justify-center"><Spinner size={13} /></span> : <span className="inline-flex size-5 items-center justify-center text-(--d-muted)"><Ico name="clock" size={13} /></span>}
                <span className="flex-1 font-medium">{name}</span>
              </li>
            );
          })}
        </ul>
        {allDone && <p className="dm-pop mt-3 flex items-center gap-2 rounded-[12px] bg-(--d-success-soft) px-2.5 py-2 text-[12.5px] font-medium text-(--d-success-text)"><Ico name="check" size={14} stroke={2.6} />{labels.all}<span className="ms-auto font-normal">{labels.mergeable}</span></p>}
      </div>
    </div>
  );
}

export const githubC2 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.github.c2");
  const old = tr.sub("demos.scenarios.github.c");
  const ui = tr.sub("demos.code");
  const p = scenarioMeta("github.c", tr).prompt;
  const S = sendAt(p);
  const C = {
    read: S + 500, log: S + 1400, cause: S + 3000, card: S + 3300, mem: S + 3900, ask: S + 4500, promptCard: S + 4700, run: S + 5000, diff: S + 6200, test: S + 8000, pass: S + 9000, build: S + 9200, built: S + 10000,
    approve: S + 10700, allow: S + 12700, pr: S + 12900, prUrl: S + 13500, checks: S + 14100,
    slack: S + 17300, type: S + 17900, sent: S + 19900, alex: S + 21400, reply: S + 20500, done: S + 23000,
  };
  const ENDS = [C.checks + 700, C.checks + 1300, C.checks + 2300, C.checks + 3200, C.checks + 4000];
  const PROMPT = s("prompt");
  const alex = old("rosa");
  const post = s("slack.text");
  const names = [old("jobs.install"), old("jobs.lint"), old("jobs.build"), old("jobs.test"), old("jobs.preview")];

  const LINES: CodeLine[] = [
    { at: C.run, kind: "prompt", text: PROMPT },
    { at: C.run + 300, kind: "say", text: s("say1") },
    { at: C.run + 700, kind: "tool", tone: "ok", head: "Bash(git checkout -b fix/sharp-node-22)" },
    { at: C.run + 1000, kind: "tool", tone: "ok", head: "Read(package.json)", out: [{ at: C.run + 1150, text: "sharp ^0.32.6 needs node ≤ 20" }] },
    { at: C.run + 1400, kind: "tool", tone: "edit", head: "Update(package.json)", out: [{ at: C.run + 1550, text: "Updated sharp to ^0.33.5" }] },
    { at: C.run + 1800, kind: "tool", tone: "ok", head: "Bash(pnpm install)", out: [{ at: C.run + 2000, text: "Lockfile updated" }] },
    { at: C.test, kind: "tool", tone: "ok", head: "Bash(pnpm test)", out: [{ at: C.pass, text: <><span className={GREEN}>✓ 52 passed</span> in 3.1s</> }] },
    { at: C.test + 200, until: C.pass, kind: "work", text: "Running 52 tests…" },
    { at: C.build, kind: "tool", tone: "ok", head: "Bash(pnpm build)", out: [{ at: C.built, text: <span className={GREEN}>✓ Built in 38s</span> }] },
    { at: C.build + 200, until: C.built, kind: "work", text: "Building…" },
    { at: C.built + 300, kind: "say", text: s("say2") },
    { at: C.pr, kind: "tool", tone: "ok", head: "Bash(gh pr create --fill)", out: [{ at: C.prUrl, text: "github.com/vixi/app/pull/302", tone: "link" }] },
  ];

  const layers: StageLayer[] = [
    { key: "fix", from: C.run - 200, to: C.checks - 100, node: (t) => (
      <CodeTerm t={t} engine="claude" cwd="~/dev/app" lines={LINES}
        sheets={[{ key: "diff", from: C.diff, to: C.test, node: () => (
          <DiffSheet file="package.json" add={1} del={1} flag={undefined}
            lines={[[" ", "\"dependencies\": {"], ["-", "  \"sharp\": \"^0.32.6\","], ["+", "  \"sharp\": \"^0.33.5\","], [" ", "}"]]}
            note={s.rich("diffNote", { b: (c) => <b>{c}</b> })} />
        ) }]} />
    ) },
    { key: "checks", from: C.checks - 100, to: C.slack - 100, node: (t) => (
      <ChecksPanel t={t} title={s("prTitle")} num={302} branch="fix/sharp-node-22" at={C.checks} ends={ENDS}
        labels={{ tab: s("pr"), open: s("open"), all: s("allPassed"), names, mergeable: s("mergeable") }} />
    ) },
    { key: "slack", from: C.slack, node: (t) => (
      <ChannelSurface t={t} title="# eng" sub={s("slack.sub")}
        msgs={[
          { who: alex, hue: HUES.rose, time: "8:55", text: s("slack.m0"), dim: true },
          { who: s("slack.you"), hue: HUES.violet, time: s("slack.now"), tuti: true, at: C.sent + 100, text: <>{post}<PrLink title={s("prTitle")} num={302} state={s("checksPassed")} /></> },
          { who: alex, hue: HUES.rose, time: s("slack.now"), at: C.alex, text: s("slack.alex"), react: { at: C.alex + 1200, text: s("slack.thumb") } },
        ]}
        composer={{ placeholder: s("slack.placeholder"), text: post, typeAt: C.type, until: C.sent }} />
    ) },
  ];

  const ci = (t: number): ReactNode => (
    <AppWindow app="github" title={<>vixi/app <span className="font-normal text-(--d-muted)">{old("surface.run")}</span></>} right={<Chip tone="danger">{old("surface.failing")}</Chip>}>
      <div className="grid h-full grid-rows-[auto_minmax(0,1fr)] gap-2.5 p-2.5 @3xl:p-3">
        <ul className="flex flex-wrap gap-1.5">
          {JOBS.map(([j, st]) => (
            <li key={j} className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium dm-t", st === "fail" && t >= C.read ? "border-transparent bg-(--d-danger-soft) text-(--d-danger-text)" : "border-(--d-line) text-(--d-muted)")}>
              <Ico name={st === "ok" ? "check" : st === "fail" ? "x" : "clock"} size={12} stroke={2.4} className={st === "ok" ? "text-(--d-success-text)" : undefined} />{old(`jobs.${j}`)}
            </li>
          ))}
        </ul>
        <div data-ltr className="dm-term min-h-0 overflow-hidden rounded-[12px] px-3 py-2 font-mono text-[11px] leading-[18px] @3xl:text-[11.5px]">
          <p className="text-white/50">build · pnpm build</p>
          {t >= C.log && <p className="dm-fade text-white/70">node v22.11.0</p>}
          {t >= C.log + 300 && <p className="dm-fade text-[#ff7a7f]">error: sharp doesn’t support node 22</p>}
          {t >= C.log + 600 && <p className="dm-fade text-white/50">  at install (node_modules/sharp/install.js:41)</p>}
          {t >= C.cause && <p className="dm-fade mt-1 text-[#ffb38a]">{old("log.first")}</p>}
          {t >= C.cause + 300 && <p className="dm-fade text-white/50">{s("log.last")}</p>}
        </div>
      </div>
    </AppWindow>
  );

  const steps1: ChatStep[] = [
    { running: old("steps.0.running"), label: s("steps.read"), at: C.read, done: C.cause },
    { running: s("steps.causeRunning"), label: old("steps.0.label"), at: C.cause, done: C.mem },
    { running: s("steps.mem"), label: old("steps.1.label"), at: C.mem, done: C.ask },
    { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.claude }), label: s("steps.asked"), at: C.ask, done: C.run },
  ];

  return {
    app: "github",
    appLabel: "GitHub",
    duration: C.done + HOLD,
    moments: { done: C.done },
    Surface: ({ t }) => <Staged t={t} layers={layers}>{ci(t)}</Staged>,
    chat: {
      prompt: p,
      status: [[C.read, old("status.read")], [C.ask, old("status.cause")], [C.approve, old("status.wait")], [C.pr, old("status.post")], [C.slack, s("status.slack")]],
      steps: [],
      blocks: [
        { at: C.read, node: pills(steps1) },
        { at: C.card, node: () => <ResultCard icon={<Person name={alex} hue={HUES.rose} size={30} />} title={old("card.title")} sub={old("card.sub")} /> },
        { at: C.promptCard, only: "phone", node: () => <PromptCard engine="claude" text={PROMPT} /> },
        { at: C.run, node: pills([
          { running: ui("working", { engine: ENGINE_NAME.claude }), label: s("steps.fixed"), at: C.run, done: C.test },
          { running: ui("step.runningTests"), label: ui("step.testsPassed", { count: 52 }), at: C.test, done: C.build },
          { running: s("steps.buildRunning"), label: s("steps.built"), at: C.build, done: C.approve },
        ]) },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Pull request" title={old("approval.title")}
            rows={[[s("approval.fix"), s("approval.fixVal")], [ui("row.tests"), ui("testsPassed", { count: 52 })], [s("approval.post"), s("approval.postVal")]]}
            allowLabel={old("approval.allow")} doneLabel={old("approval.done")} />
        ) },
        { at: C.pr, node: pills([
          { running: ui("openingPr"), label: s("steps.prOpened"), at: C.pr, done: C.checks },
          { running: s("steps.checksRunning"), label: s("steps.checksPassed"), at: C.checks, done: ENDS[ENDS.length - 1] },
          { running: s("steps.slackRunning"), label: s("steps.slackDone"), at: C.slack, done: C.sent + 300 },
        ]) },
        { at: C.reply, text: s("reply") },
        { at: C.alex + 300, node: () => <ResultCard icon={<AppTile app="slack" size={30} />} title={s("card.title")} sub={s("card.sub")} /> },
      ],
      doneAt: C.done,
      doneLabel: old("doneLabel"),
    },
  };
});
