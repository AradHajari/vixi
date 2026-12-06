/**
 * code.a, the main coding film (DEMO-COPY.md), in three takes on the same task ("Fix the login button
 * and open a PR"): Vixi driving Claude Code, Vixi driving Codex, and a Compare take where both ran on
 * the same prompt and you pick the fix that becomes the PR. Every take ends the same way: PR opened, Vixi offers to
 * merge when checks pass, you approve, merged into main.
 *
 * Localized (components/demos/i18n.ts): `codeCart(t)` builds every take for t's locale; the timings start from the
 * translated request's length. Copy: demos.scenarios.code.a (this film) and demos.code (shared coding-demo UI).
 * Terminal tool calls and their output stay in English, like the real CLIs; Vixi's prompts and the agent's
 * narration are translated.
 */
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { localized } from "../i18n";
import { AppTile } from "../icons";
import { ApprovalCard, DoneLine, StepPill, cx, pressState, sendAt, type ChatBlock, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { CodeTerm, ENGINE_NAME, PrMergeSheet, type CodeEngine, type CodeLine } from "../code-term";
import { scenarioMeta } from "./meta";
import { DiffSheet, PromptCard } from "./surfaces";
import type { ScenarioScene } from "./types";

function Pills({ steps, t }: { steps: ChatStep[]; t: number }) {
  const ui = useT("demos.code");
  return <ul className="flex flex-col items-start gap-0.5" aria-label={ui("steps")}>{steps.filter((s) => t >= s.at).map((s) => <StepPill key={s.label} s={s} t={t} />)}</ul>;
}

/** Steps rendered inside the thread (between the cards), so a long loop reads in order. */
export const pills = (steps: ChatStep[]) => Object.assign((t: number): ReactNode => <Pills steps={steps} t={t} />, { __steps: steps });

export function ReviewCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-[16px] border border-[color-mix(in_oklab,var(--d-warn)_40%,var(--d-line))] bg-(--d-cloud) p-2.5">
      <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-(--d-warn-text)">{title}</p>
      <p className="mt-1.5 text-[13px] leading-[19px]">{children}</p>
    </div>
  );
}

export type EngineResult = { files: number; add: number; del: number; tests: number; time: string; follow: number; note: string };
type End = { approve: number; allow: number; pr: number; prUrl: number; prCard: number; mergeAsk: number; mergeOk: number; checks: number; merged: number; reply: number; done: number };

/* ---------- the shared ending: PR → merge when checks pass → merged ---------- */

function ending(from: number): End {
  return {
    approve: from, allow: from + 2000, pr: from + 2200, prUrl: from + 2900, prCard: from + 3200,
    mergeAsk: from + 4300, mergeOk: from + 6300, checks: from + 7400, merged: from + 8200, reply: from + 8600, done: from + 10400,
  };
}

function prLines(e: End, engine: CodeEngine): CodeLine[] {
  return engine === "claude" ? [
    { at: e.pr, kind: "tool", tone: "ok", head: "Bash(gh pr create --fill)", out: [{ at: e.prUrl, text: "github.com/tavix/app/pull/214", tone: "link" }] },
    { at: e.mergeOk + 200, kind: "tool", tone: "ok", head: "Bash(gh pr merge 214 --squash --auto)", out: [{ at: e.mergeOk + 700, text: "Auto-merge on: merges when checks pass" }, { at: e.merged, text: "✓ Squashed and merged into main", tone: "ok" }] },
  ] : [
    { at: e.pr, kind: "tool", head: <><b>Ran</b> gh pr create --fill</>, out: [{ at: e.prUrl, text: "github.com/tavix/app/pull/214", tone: "link" }] },
    { at: e.mergeOk + 200, kind: "tool", head: <><b>Ran</b> gh pr merge 214 --squash --auto</>, out: [{ at: e.mergeOk + 700, text: "Auto-merge on: merges when checks pass" }, { at: e.merged, text: "✓ Squashed and merged into main", tone: "ok" }] },
  ];
}

/** The PR → merge blocks every take ends with. */
function endBlocks(ui: Translator, e: End, change: string, tests: number, reply: string, prLabel: string): ChatBlock[] {
  return [
    { at: e.approve, node: (t) => (
      <ApprovalCard t={t} at={e.approve} approveAt={e.allow} kind="Pull request" title={ui("openPr.title")}
        rows={[[ui("row.change"), change], [ui("row.tests"), ui("testsPassed", { count: tests })]]} allowLabel={ui("openPr.allow")} doneLabel={ui("openPr.done")} />
    ) },
    { at: e.pr, node: pills([{ running: ui("openingPr"), label: prLabel, at: e.pr, done: e.prCard }]) },
    { at: e.mergeAsk, node: (t) => (
      <ApprovalCard t={t} at={e.mergeAsk} approveAt={e.mergeOk} kind="Merge" title={ui("merge.title")}
        rows={[[ui("row.pr"), "#214 → main"]]} allowLabel={ui("merge.allow")} doneLabel={ui("merge.done")} />
    ) },
    { at: e.mergeOk + 200, node: (t) => (
      <div className="flex flex-col gap-1.5">
        {pills([{ running: ui("checks.running"), label: ui("checks.passed"), at: e.mergeOk + 200, done: e.checks }, { running: ui("merging"), label: ui("squashed"), at: e.checks, done: e.merged }])(t)}
        {t >= e.merged && <div className="dm-pop" data-merged><DoneLine>{ui("merged")}</DoneLine></div>}
      </div>
    ) },
    { at: e.reply, text: reply },
  ];
}

/** Every take of code.a for one locale: the two engine scenes, the Compare chat and its timings. */
export const codeCart = localized((tr: Translator) => {
  const s = tr.sub("demos.scenarios.code.a");
  const ui = tr.sub("demos.code");
  const CART_PROMPT = scenarioMeta("code.a", tr).prompt;
  const S = sendAt(CART_PROMPT);
  /** Where a take starts when you switch to it: the moment your request is sent (no retyping). */
  const CART_START = S - 420;

  /** The two results, as Compare reports them. */
  const RESULT: Record<CodeEngine, EngineResult> = {
    claude: { files: 2, add: 9, del: 2, tests: 49, time: s("result.claude.time"), follow: 1, note: s("result.claude.note") },
    codex: { files: 2, add: 21, del: 2, tests: 50, time: s("result.codex.time"), follow: 1, note: s("result.codex.note") },
  };
  const status = (k: string) => ui(`status.${k}`);
  const fromTuti = ui("followUpFrom");

  /* ---------- take 1: Claude Code ---------- */

  const A = { read: S + 600, prompt: S + 1500, promptCard: S + 1700, work: S + 2600, test: S + 4600, fail: S + 5600, review: S + 6000, diff: S + 6200, reviewCard: S + 7300, follow: S + 7600, followCard: S + 7700, fix: S + 8400, test2: S + 9400, pass: S + 10500, summary: S + 10700 };
  const AE = ending(S + 11400);
  const PROMPT_A = s("claude.prompt");
  const FOLLOW_A = s("claude.follow");

  const LINES_A: CodeLine[] = [
    { at: A.work, kind: "prompt", text: PROMPT_A },
    { at: A.work + 300, kind: "say", text: s("claude.say1") },
    { at: A.work + 700, kind: "tool", tone: "ok", head: "Read(src/LoginButton.tsx)", out: [{ at: A.work + 900, text: "Read 42 lines" }] },
    { at: A.work + 1100, kind: "tool", tone: "edit", head: "Bash(git checkout -b fix/login-button)" },
    { at: A.work + 1400, kind: "tool", tone: "edit", head: "Update(src/LoginButton.tsx)", out: [{ at: A.work + 1600, text: "Updated LoginButton.tsx with 1 addition" }] },
    { at: A.work + 1800, kind: "tool", tone: "edit", head: "Update(tests/login.test.ts)", out: [{ at: A.work + 1950, text: "Added test: enabled after autofill" }] },
    { at: A.work + 200, until: A.test, kind: "work", text: "Working…" },
    { at: A.test, kind: "tool", tone: "err", head: "Bash(pnpm test)", out: [{ at: A.fail, text: "✗ login › enabled after autofill", tone: "err" }, { at: A.fail + 150, text: "  expected enabled, got disabled" }, { at: A.fail + 300, text: <><span className="text-[#ff7a7f]">1 failed</span>, 47 passed</> }] },
    { at: A.test + 200, until: A.fail, kind: "work", text: "Running 48 tests…" },
    { at: A.fix, kind: "prompt", text: FOLLOW_A, from: fromTuti },
    { at: A.fix + 500, kind: "tool", tone: "edit", head: "Update(src/LoginButton.tsx)", out: [{ at: A.fix + 700, text: "Check both fields · 2 additions, 1 removal" }] },
    { at: A.fix + 200, until: A.test2, kind: "work", text: "Working…" },
    { at: A.test2, kind: "tool", tone: "ok", head: "Bash(pnpm test)", out: [{ at: A.pass, text: <><span className="text-[#5fe3b0]">✓ 49 passed</span> in 2.3s</> }] },
    { at: A.test2 + 200, until: A.pass, kind: "work", text: "Running 49 tests…" },
    { at: A.pass + 300, kind: "say", text: s("claude.say2") },
    ...prLines(AE, "claude"),
  ];

  const claude: ScenarioScene = {
    app: "claude",
    appLabel: "Claude Code",
    duration: AE.done + HOLD,
    moments: { done: AE.done, merged: AE.merged },
    Surface: ({ t }) => (
      <CodeTerm t={t} engine="claude" cwd="~/dev/app" lines={LINES_A}
        sheets={[
          { key: "diff", from: A.diff, to: A.fix, node: () => (
            <DiffSheet file="src/LoginButton.tsx" add={1} del={1} flag={2}
              lines={[[" ", "export function LoginButton({ form }: Props) {"], ["-", "  const disabled = !state.email || !state.password;"], ["+", "  const disabled = !form.email.value;"], [" ", "  return <button disabled={disabled}>Log in</button>;"]]}
              note={s.rich("claude.diffNote", { b: (c) => <b>{c}</b> })} />
          ) },
          { key: "pr", from: AE.prCard, node: (t) => <PrMergeSheet t={t} title={s("prTitle")} num={214} branch="fix/login-button" meta={ui("prMeta", { files: 2, add: 9, del: 2 })} checksAt={AE.checks} mergedAt={AE.merged} by="claude" /> },
        ]}
      />
    ),
    chat: {
      prompt: CART_PROMPT,
      status: [[A.read, status("readRepo")], [A.prompt, status("writePrompt")], [A.work, ui("working", { engine: ENGINE_NAME.claude })], [A.review, status("review")], [A.follow, status("askFix")], [A.test2, status("testsAgain")], [AE.approve, status("wait")], [AE.pr, ui("openingPr")], [AE.mergeAsk, status("wait")], [AE.mergeOk, ui("checks.running")], [AE.checks, ui("merging")]],
      steps: [],
      blocks: [
        { at: A.read, node: pills([
          { running: status("readRepo"), label: ui("step.readRepo"), at: A.read, done: A.prompt },
          { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.claude }), label: ui("step.promptSent"), at: A.prompt, done: A.work },
        ]) },
        { at: A.promptCard, only: "phone", node: () => <PromptCard engine="claude" text={PROMPT_A} /> },
        { at: A.work, node: pills([
          { running: ui("working", { engine: ENGINE_NAME.claude }), label: s("claude.steps.edited"), at: A.work, done: A.test },
          { running: ui("step.runningTests"), label: s("claude.steps.failing"), at: A.test, done: A.fail + 300 },
          { running: status("review"), label: s("claude.steps.review"), at: A.review, done: A.reviewCard },
        ]) },
        { at: A.reviewCard, only: "phone", node: () => <ReviewCard title={ui("reviewedDiff")}>{s("claude.review")}</ReviewCard> },
        { at: A.followCard, only: "phone", node: () => <PromptCard engine="claude" text={FOLLOW_A} /> },
        { at: A.follow, node: pills([
          { running: ui("step.sendingFollow"), label: ui("step.followSent"), at: A.follow, done: A.fix },
          { running: ui("fixing", { engine: ENGINE_NAME.claude }), label: s("claude.steps.fixed"), at: A.fix, done: A.test2 },
          { running: status("testsAgain"), label: ui("step.testsPassed", { count: 49 }), at: A.test2, done: A.pass },
          { running: ui("step.summarizing"), label: ui("step.summary"), at: A.summary, done: AE.approve },
        ]) },
        ...endBlocks(ui, AE, ui("prMeta", { files: 2, add: 9, del: 2 }), 49, s("claude.reply"), ui("prOpened")),
      ],
      doneAt: AE.done,
      doneLabel: ui("doneMerged"),
    },
  };

  /* ---------- take 2: Codex ---------- */

  const X = { read: S + 600, prompt: S + 1500, promptCard: S + 1700, work: S + 2600, test: S + 5000, pass1: S + 5900, review: S + 6200, diff: S + 6400, reviewCard: S + 7500, follow: S + 7800, followCard: S + 7900, fix: S + 8600, test2: S + 9600, pass: S + 10600, summary: S + 10800 };
  const XE = ending(S + 11500);
  const PROMPT_X = PROMPT_A;
  const FOLLOW_X = s("codex.follow");

  const LINES_X: CodeLine[] = [
    { at: X.work, kind: "prompt", text: PROMPT_X },
    { at: X.work + 300, kind: "say", text: s("codex.say1") },
    { at: X.work + 700, kind: "tool", head: <><b>Explored</b></>, out: [{ at: X.work + 850, text: "Read src/LoginButton.tsx, src/theme.ts, tests/login.test.ts" }] },
    { at: X.work + 1100, kind: "tool", head: <><b>Ran</b> git checkout -b fix/login-button</> },
    { at: X.work + 1400, kind: "tool", tone: "edit", head: <><b>Edited</b> src/LoginButton.tsx <span className="text-[#5fe3b0]">(+5</span> <span className="text-[#ff7a7f]">−2)</span></> },
    { at: X.work + 1700, kind: "tool", tone: "edit", head: <><b>Edited</b> src/theme.ts <span className="text-[#5fe3b0]">(+1</span> <span className="text-[#ff7a7f]">−1)</span></> },
    { at: X.work + 2000, kind: "tool", tone: "edit", head: <><b>Edited</b> tests/login.test.ts <span className="text-[#5fe3b0]">(+16)</span></>, out: [{ at: X.work + 2150, text: "2 tests: autofilled email, autofilled password" }] },
    { at: X.work + 200, until: X.test, kind: "work", text: "Working (14s)" },
    { at: X.test, kind: "tool", tone: "ok", head: <><b>Ran</b> pnpm test</>, out: [{ at: X.pass1, text: <><span className="text-[#5fe3b0]">✓ 50 passed</span> in 2.4s</> }] },
    { at: X.test + 200, until: X.pass1, kind: "work", text: "Running 50 tests" },
    { at: X.fix, kind: "prompt", text: FOLLOW_X, from: fromTuti },
    { at: X.fix + 500, kind: "tool", tone: "edit", head: <><b>Edited</b> src/theme.ts <span className="text-[#5fe3b0]">(+1</span> <span className="text-[#ff7a7f]">−1)</span></>, out: [{ at: X.fix + 700, text: "button color is blue again" }] },
    { at: X.fix + 200, until: X.test2, kind: "work", text: "Working (6s)" },
    { at: X.test2, kind: "tool", tone: "ok", head: <><b>Ran</b> pnpm test</>, out: [{ at: X.pass, text: <><span className="text-[#5fe3b0]">✓ 50 passed</span> in 2.4s</> }] },
    { at: X.test2 + 200, until: X.pass, kind: "work", text: "Running 50 tests" },
    { at: X.pass + 300, kind: "say", text: s("codex.say2") },
    ...prLines(XE, "codex"),
  ];

  const codex: ScenarioScene = {
    app: "codex",
    appLabel: "Codex",
    duration: XE.done + HOLD,
    moments: { done: XE.done, merged: XE.merged },
    Surface: ({ t }) => (
      <CodeTerm t={t} engine="codex" cwd="~/dev/app" lines={LINES_X}
        sheets={[
          { key: "diff", from: X.diff, to: X.fix, node: () => (
            <DiffSheet file="src/theme.ts" add={1} del={1} flag={2}
              lines={[[" ", "export const button = {"], ["-", "  background: \"#2563eb\","], ["+", "  background: \"#ef4444\","], [" ", "};"]]}
              note={s.rich("codex.diffNote", { b: (c) => <b>{c}</b> })} />
          ) },
          { key: "pr", from: XE.prCard, node: (t) => <PrMergeSheet t={t} title={s("prTitle")} num={214} branch="fix/login-button" meta={ui("prMeta", { files: 2, add: 21, del: 2 })} checksAt={XE.checks} mergedAt={XE.merged} by="codex" /> },
        ]}
      />
    ),
    chat: {
      prompt: CART_PROMPT,
      status: [[X.read, status("readRepo")], [X.prompt, status("writePrompt")], [X.work, ui("working", { engine: ENGINE_NAME.codex })], [X.review, status("review")], [X.follow, status("askFix")], [X.test2, status("testsAgain")], [XE.approve, status("wait")], [XE.pr, ui("openingPr")], [XE.mergeAsk, status("wait")], [XE.mergeOk, ui("checks.running")], [XE.checks, ui("merging")]],
      steps: [],
      blocks: [
        { at: X.read, node: pills([
          { running: status("readRepo"), label: ui("step.readRepo"), at: X.read, done: X.prompt },
          { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.codex }), label: ui("step.promptSent"), at: X.prompt, done: X.work },
        ]) },
        { at: X.promptCard, only: "phone", node: () => <PromptCard engine="codex" text={PROMPT_X} /> },
        { at: X.work, node: pills([
          { running: ui("working", { engine: ENGINE_NAME.codex }), label: s("codex.steps.edited"), at: X.work, done: X.test },
          { running: ui("step.runningTests"), label: ui("step.testsPassed", { count: 50 }), at: X.test, done: X.pass1 },
          { running: status("review"), label: s("codex.steps.review"), at: X.review, done: X.reviewCard },
        ]) },
        { at: X.reviewCard, only: "phone", node: () => <ReviewCard title={ui("reviewedDiff")}>{s("codex.review")}</ReviewCard> },
        { at: X.followCard, only: "phone", node: () => <PromptCard engine="codex" text={FOLLOW_X} /> },
        { at: X.follow, node: pills([
          { running: ui("step.sendingFollow"), label: ui("step.followSent"), at: X.follow, done: X.fix },
          { running: ui("fixing", { engine: ENGINE_NAME.codex }), label: s("codex.steps.fixed"), at: X.fix, done: X.test2 },
          { running: status("testsAgain"), label: ui("step.testsPassed", { count: 50 }), at: X.test2, done: X.pass },
          { running: ui("step.summarizing"), label: ui("step.summary"), at: X.summary, done: XE.approve },
        ]) },
        ...endBlocks(ui, XE, ui("prMeta", { files: 2, add: 21, del: 2 }), 50, s("codex.reply"), ui("prOpened")),
      ],
      doneAt: XE.done,
      doneLabel: ui("doneMerged"),
    },
  };

  /* ---------- take 3: Compare (both ran on the same prompt; you pick) ---------- */

  const K = { both: S + 600, runs: S + 1500, claudeDone: S + 5200, codexDone: S + 6600, summary: S + 7000, rec: S + 7400, choose: S + 8900, pickAt: S + 12400 };
  const KE = ending(K.pickAt + 200 - 2000); // the pick is the PR approval: the ending's "allow" lands just after it
  /** Compare-take moments the demo needs (for seeking when you pick). */
  const COMPARE = { ...K, pickAt: K.pickAt, prCard: KE.prCard, merged: KE.merged };

  /** What each engine's mini log shows while both run (Compare surface). */
  const COMPARE_LOG: Record<CodeEngine, Array<[number, string, "ok" | "err" | "dim"]>> = {
    claude: [[K.runs + 300, s("compare.log.claude.edited"), "dim"], [K.runs + 1600, s("compare.log.claude.failing"), "err"], [K.runs + 2300, fromTuti, "dim"], [K.claudeDone, ui("step.testsPassed", { count: 49 }), "ok"]],
    codex: [[K.runs + 500, s("compare.log.codex.edited"), "dim"], [K.runs + 2200, ui("step.testsPassed", { count: 50 }), "ok"], [K.runs + 3000, s("compare.log.codex.undo"), "dim"], [K.codexDone, ui("step.testsPassed", { count: 50 }), "ok"]],
  };

  const compareChat = (pick: CodeEngine, picked: boolean, onPick?: (e: CodeEngine) => void): ScenarioScene["chat"] => ({
    prompt: CART_PROMPT,
    status: [[K.both, s("compare.status.both")], [K.runs, s("compare.status.runs")], [K.summary, s("compare.status.summary")], [K.choose, s("compare.status.choose")], [KE.pr, ui("openingPr")], [KE.mergeAsk, status("wait")], [KE.mergeOk, ui("checks.running")], [KE.checks, ui("merging")]],
    steps: [],
    blocks: [
      { at: K.both, node: pills([
        { running: s("compare.status.both"), label: s("compare.steps.same"), at: K.both, done: K.runs },
        { running: ui("working", { engine: ENGINE_NAME.claude }), label: s("compare.steps.engineTests", { engine: ENGINE_NAME.claude, count: 49 }), at: K.runs, done: K.claudeDone },
        { running: ui("working", { engine: ENGINE_NAME.codex }), label: s("compare.steps.engineTests", { engine: ENGINE_NAME.codex, count: 50 }), at: K.runs, done: K.codexDone },
      ]) },
      { at: K.summary, only: "phone", node: () => <CompareTable result={RESULT} /> },
      { at: K.rec, text: s("compare.rec"), wps: 20 },
      { at: K.choose, node: (t) => <PickCard t={t} pick={pick} picked={picked} onPick={onPick} pressAt={K.pickAt} result={RESULT} /> },
      { at: KE.pr, node: pills([{ running: ui("openingPr"), label: s("compare.prOpened", { engine: ENGINE_NAME[pick] }), at: KE.pr, done: KE.prCard }]) },
      { at: KE.mergeAsk, node: (t) => (
        <ApprovalCard t={t} at={KE.mergeAsk} approveAt={KE.mergeOk} kind="Merge" title={ui("merge.title")}
          rows={[[ui("row.pr"), "#214 → main"], [ui("row.change"), ui("prMeta", { files: RESULT[pick].files, add: RESULT[pick].add, del: RESULT[pick].del })]]} allowLabel={ui("merge.allow")} doneLabel={ui("merge.done")} />
      ) },
      { at: KE.mergeOk + 200, node: (t) => (
        <div className="flex flex-col gap-1.5">
          {pills([{ running: ui("checks.running"), label: ui("checks.passed"), at: KE.mergeOk + 200, done: KE.checks }, { running: ui("merging"), label: ui("squashed"), at: KE.checks, done: KE.merged }])(t)}
          {t >= KE.merged && <div className="dm-pop" data-merged><DoneLine>{ui("merged")}</DoneLine></div>}
        </div>
      ) },
      { at: KE.reply, text: s("compare.reply", { engine: ENGINE_NAME[pick] }) },
    ],
    doneAt: KE.done,
    doneLabel: ui("doneMerged"),
  });

  return {
    CART_PROMPT, CART_START, RESULT, COMPARE, COMPARE_LOG, compareChat,
    COMPARE_END: KE,
    COMPARE_DURATION: KE.done + HOLD,
    CODE_TAKES: { claude, codex },
  };
});

export type CodeCart = ReturnType<typeof codeCart>;

/** The pick: two choices in the thread, each with its green button. Interactive when `onPick` is given; otherwise the scripted tap at `pressAt`. */
export function PickCard({ t, pick, picked, onPick, pressAt, result }: { t: number; pick: CodeEngine; picked: boolean; onPick?: (e: CodeEngine) => void; pressAt: number; result: Record<CodeEngine, EngineResult> }) {
  const ui = useT("demos.code");
  const done = picked || t >= pressAt;
  return (
    <div className="dm-card-in rounded-[18px] border border-[color-mix(in_oklab,var(--d-ink)_14%,var(--d-line))] bg-(--d-paper) p-3 shadow-[var(--d-raise)]" data-pick={done ? pick : ""}>
      <p className="text-[12.5px] leading-[17px]"><span className="font-semibold">{ui("kind.pr")}</span><span className="text-(--d-muted)"> · {ui("pick.question")}</span></p>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        {(["claude", "codex"] as const).map((e) => {
          const chosen = done && pick === e;
          const r = result[e];
          return (
            <div key={e} className={cx("flex flex-col gap-1.5 rounded-[14px] border p-2 dm-t", chosen ? "border-[color-mix(in_oklab,var(--d-go)_45%,var(--d-line))] bg-(--d-success-soft)" : "border-(--d-line) bg-(--d-cloud)", done && !chosen && "opacity-60")}>
              <p className="flex items-center gap-1.5 text-[12.5px] font-semibold"><AppTile app={e} size={16} />{ENGINE_NAME[e]}</p>
              <p className="text-[11.5px] tabular-nums text-(--d-muted)" dir="ltr">+{r.add} −{r.del} · {ui("pick.tests", { count: r.tests })}</p>
              <div className="dm-stack min-h-7">
                <button type="button" disabled={!onPick} onClick={onPick ? () => onPick(e) : undefined} aria-label={ui("pick.aria", { engine: ENGINE_NAME[e] })}
                  className={cx("dm-btn h-7 px-3 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--d-iris) enabled:cursor-pointer enabled:active:scale-[.97]",
                    done && !chosen ? "dm-btn-2 enabled:hover:bg-(--d-btn2-hover)" : "dm-btn-go enabled:hover:bg-(--d-go-hover)", !picked && pick === e && pressState(t, pressAt), chosen && "is-gone")}>
                  {done ? ui("pick.useThisOne") : ui("pick.useThisFix")}
                </button>
                <div className={cx("flex h-7 items-center", !chosen && "is-off")}><DoneLine>{ui("pick.picked")}</DoneLine></div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The side-by-side table for the phone thread (the window shows it on the surface instead). */
function CompareTable({ result }: { result: Record<CodeEngine, EngineResult> }) {
  const ui = useT("demos.code");
  const rows: Array<[string, (e: CodeEngine) => ReactNode]> = [
    [ui("stat.diff"), (e) => <span dir="ltr"><span className="text-(--d-success-text)">+{result[e].add}</span> <span className="text-(--d-danger-text)">−{result[e].del}</span></span>],
    [ui("stat.tests"), (e) => ui("testsPassed", { count: result[e].tests })],
    [ui("stat.time"), (e) => result[e].time],
  ];
  return (
    <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5 text-[12px]">
      <div className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1.5">
        <span />
        {(["claude", "codex"] as const).map((e) => <span key={e} className="flex items-center gap-1 font-semibold"><AppTile app={e} size={14} />{ENGINE_NAME[e]}</span>)}
        {rows.map(([k, v]) => (
          <span key={k} className="contents"><span className="text-(--d-muted)">{k}</span><span className="tabular-nums">{v("claude")}</span><span className="tabular-nums">{v("codex")}</span></span>
        ))}
      </div>
    </div>
  );
}

/** code.a for the registry (scenarios/index.ts, scenes/index.ts): the Claude Code take. */
export const codeA = localized((tr: Translator): ScenarioScene => codeCart(tr).CODE_TAKES.claude);
