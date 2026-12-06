import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, ResultCard, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { pills, ReviewCard } from "./code-cart";
import { scenarioMeta } from "./meta";
import { RCard, RDone, RRows } from "./reel-kit";
import { ENGINE_NAME } from "../code-term";
import { DiffSheet, PrSheet, PromptCard, TermSurface, type TermLine } from "./surfaces";
import type { ScenarioScene } from "./types";

/* ---------- code.a: the main loop, in three takes (Claude Code, Codex, Compare): see code-cart.tsx ---------- */

export { codeA } from "./code-cart";

/* ---------- code.b: the same loop with Codex, a new feature ---------- */

export const codeB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.code.b");
  const ui = tr.sub("demos.code");
  const pB = scenarioMeta("code.b", tr).prompt;
  const SB = sendAt(pB);
  const B = {
    prompt: SB + 600, promptCard: SB + 1300, work: SB + 2300, test: SB + 4500, pass1: SB + 5500, review: SB + 5800, diff: SB + 6000, reviewCard: SB + 7000,
    follow: SB + 7300, fix: SB + 8000, test2: SB + 9100, pass: SB + 10100, approve: SB + 10600, allow: SB + 12600, pr: SB + 12800, prUrl: SB + 13400, prCard: SB + 13700, reply: SB + 14000, done: SB + 15400,
  };
  const PROMPT_B = s("prompt");
  const FOLLOW_B = s("follow");
  const STEPS_B: ChatStep[] = [{ running: ui("step.writingPromptFor", { engine: "Codex" }), label: s("steps.promptSent"), at: B.prompt, done: B.work }];
  const STEPS_B2: ChatStep[] = [
    { running: ui("working", { engine: "Codex" }), label: s("steps.added"), at: B.work, done: B.test },
    { running: ui("step.runningTests"), label: ui("step.testsPassed", { count: 31 }), at: B.test, done: B.pass1 },
    { running: ui("status.review"), label: s("steps.review"), at: B.review, done: B.reviewCard },
  ];
  const STEPS_B3: ChatStep[] = [
    { running: ui("step.sendingFollow"), label: s("steps.followSent"), at: B.follow, done: B.fix },
    { running: ui("fixing", { engine: "Codex" }), label: s("steps.updated"), at: B.fix, done: B.test2 },
    { running: ui("status.testsAgain"), label: ui("step.testsPassed", { count: 32 }), at: B.test2, done: B.pass },
  ];
  const STEPS_B4: ChatStep[] = [{ running: ui("openingPr"), label: s("steps.prOpened"), at: B.pr, done: B.prCard }];
  return {
    app: "codex",
    appLabel: "Codex",
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <TermSurface t={t} engine="codex" cwd="~/dev/app"
        intro={["~/dev/app $ git pull", "Already up to date."]}
        lines={[
          { at: B.work, prompt: PROMPT_B },
          { at: B.work + 300, cmd: "git checkout -b feat/dark-mode" },
          { at: B.work + 900, text: "● Creating src/theme.ts", tone: "warn" },
          { at: B.work + 1300, text: "● Editing src/SettingsPage.tsx", tone: "warn" },
          { at: B.work + 1700, text: "● Creating tests/theme.test.ts", tone: "warn" },
          { at: B.test, cmd: "pnpm test" },
          { at: B.test + 300, until: B.pass1, text: "running 31 tests…", tone: "run" },
          { at: B.pass1, text: "✓ 31 passed in 1.8s", tone: "ok" },
          { at: B.fix, prompt: FOLLOW_B, from: ui("followUpFrom") },
          { at: B.fix + 500, text: "● Editing src/theme.ts", tone: "warn" },
          { at: B.fix + 800, text: "● Editing tests/theme.test.ts", tone: "warn" },
          { at: B.test2, cmd: "pnpm test" },
          { at: B.test2 + 300, until: B.pass, text: "running 32 tests…", tone: "run" },
          { at: B.pass, text: "✓ 32 passed in 1.9s", tone: "ok" },
          { at: B.pr, cmd: "gh pr create --fill" },
          { at: B.prUrl, text: "github.com/vixi/app/pull/58", tone: "link" },
        ]}
        sheets={[
          { key: "diff", from: B.diff, to: B.fix, node: () => (
            <DiffSheet file="src/theme.ts" add={6} del={0} flag={2}
              lines={[["+", "export function toggleTheme() {"], ["+", "  const dark = current() === \"dark\";"], ["+", "  document.body.dataset.theme = dark ? \"light\" : \"dark\";"], ["+", "}"]]}
              note={s.rich("diffNote", { b: (c) => <b>{c}</b> })} />
          ) },
          { key: "pr", from: B.prCard, node: (t) => (
            <PrSheet t={t} title={s("prTitle")} num={58} branch="feat/dark-mode" meta={ui("prMeta", { files: 3, add: 118, del: 4 })} checksAt={B.prCard + 900} chips={<Chip tone="iris">{s("readyForReview")}</Chip>} reviewer="Sam" />
          ) },
        ]}
      />
    ),
    chat: {
      prompt: pB,
      earlier: { day: s("earlier.day"), you: s("earlier.you"), tuti: s("earlier.tuti") },
      status: [[B.prompt, ui("status.writePrompt")], [B.work, ui("working", { engine: "Codex" })], [B.review, ui("status.review")], [B.follow, ui("status.askFix")], [B.approve, ui("status.wait")], [B.pr, ui("openingPr")]],
      steps: [],
      blocks: [
        { at: B.prompt, node: pills(STEPS_B) },
        { at: B.promptCard, node: () => <PromptCard engine="codex" text={PROMPT_B} /> },
        { at: B.work, node: pills(STEPS_B2) },
        { at: B.reviewCard, node: () => <ReviewCard title={s("reviewTitle")}>{s("review")}</ReviewCard> },
        { at: B.follow, node: pills(STEPS_B3) },
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Pull request" title={s("approval.title")}
            rows={[[s("approval.branch"), "feat/dark-mode → main"], [ui("row.tests"), ui("testsPassed", { count: 32 })]]} allowLabel={ui("openPr.allow")} doneLabel={ui("openPr.done")} />
        ) },
        { at: B.pr, node: pills(STEPS_B4) },
        { at: B.reply, text: s("reply") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "codex", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="github" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RRows rows={[[ENGINE_NAME.claude, ui("step.testsPassed", { count: 49 })], [ENGINE_NAME.codex, ui("step.testsPassed", { count: 50 })]]} />
          <RDone dt={dt}>{s("reel.done")}</RDone>
        </RCard>
      ),
    },
  };
});

/* ---------- code.c: review a teammate's PR with your coding agent ---------- */

export const codeC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.code.c");
  const ui = tr.sub("demos.code");
  const pC = scenarioMeta("code.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { read: SC + 700, ask: SC + 1700, promptCard: SC + 1900, run: SC + 2700, found: SC + 5600, card: SC + 5900, approve: SC + 7000, allow: SC + 9000, post: SC + 9100, posted: SC + 9900, reply: SC + 10100, done: SC + 11600 };
  const PROMPT_C = s("prompt");
  /** [kind, where, what]: the kind is a key (bug | nit); the label and text are translated. */
  const FINDINGS: Array<["bug" | "nit", string, string]> = [
    ["bug", "login.ts:42", s("findings.0")],
    ["bug", "login.ts:57", s("findings.1")],
    ["nit", "login.ts:31", s("findings.2")],
  ];
  const kindLabel = (k: "bug" | "nit") => s(`kind.${k}`);
  return {
    app: "claude",
    appLabel: "Claude Code",
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <TermSurface t={t} engine="claude" cwd="~/dev/app"
        intro={["~/dev/app $ gh pr list --search review-requested:@me", "#87  Add a Remember me checkbox  priya-s"]}
        lines={[
          { at: C.run, prompt: PROMPT_C },
          { at: C.run + 300, cmd: "gh pr checkout 87" },
          { at: C.run + 900, text: "Switched to branch 'priya/remember-me'", tone: "dim" },
          { at: C.run + 1200, text: "● Reading src/login.ts", tone: "warn" },
          { at: C.run + 1600, text: "● Reading tests/login.test.ts", tone: "warn" },
          { at: C.run + 2000, until: C.found, text: "reviewing 6 files…", tone: "run" },
          ...FINDINGS.map(([k, where, what], i): TermLine => ({ at: C.found + i * 200, text: <><span className={k === "bug" ? "text-[#ff7a7f]" : "text-white/55"}>{k === "bug" ? "✗" : "·"} {where}</span><span className="text-white/70"> {what}</span></> })),
        ]}
        sheets={[{ key: "rv", from: C.posted, node: () => (
          <div className="p-3">
            <p className="flex items-center gap-2 text-[12px]"><AppTile app="github" size={18} /><b>{s("sheet.title")}</b><Chip tone="warn" className="ms-auto">{s("sheet.changes")}</Chip></p>
            <ul className="mt-2 flex flex-col gap-1 text-[12px] leading-[17px]">
              {FINDINGS.map(([, where, what]) => <li key={where} className="flex gap-1.5"><span className="shrink-0 font-mono text-(--d-muted)" dir="ltr">{where}</span><span className="truncate">{what}</span></li>)}
            </ul>
          </div>
        ) }]}
      />
    ),
    chat: {
      prompt: pC,
      earlier: { day: s("earlier.day"), you: s("earlier.you"), tuti: s("earlier.tuti") },
      status: [[C.read, s("status.read")], [C.ask, s("status.ask")], [C.found, s("status.check")], [C.approve, ui("status.wait")], [C.post, s("status.post")]],
      steps: [
        { running: s("status.read"), label: s("steps.0"), at: C.read, done: C.ask },
        { running: s("status.ask"), label: s("steps.1"), at: C.ask, done: C.found },
        { running: s("checkRunning"), label: s("steps.2"), at: C.found, done: C.card },
      ],
      blocks: [
        { at: C.promptCard, only: "phone", node: () => <PromptCard engine="claude" text={PROMPT_C} /> },
        { at: C.card, node: () => (
          <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <p className="text-[11.5px] text-(--d-muted)">{s("comments")}</p>
            <ul className="mt-1.5 flex flex-col gap-1.5 text-[12.5px] leading-[17px]">
              {FINDINGS.map(([k, where, what]) => <li key={where} className="flex gap-1.5"><Chip tone={k === "bug" ? "danger" : "plain"} className="shrink-0">{kindLabel(k)}</Chip><span>{what}</span></li>)}
            </ul>
          </div>
        ) },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Review" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: C.reply, node: () => <ResultCard icon={<AppTile app="github" size={30} />} title={s("result.title")} sub={s("result.sub")} /> },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
