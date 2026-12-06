/**
 * Round 6: code.b and code.c, rebuilt as full chained jobs with a visible surface for every stage.
 *
 * code.b  Ticket on GitHub -> Codex builds it -> Vixi reviews the diff and sends it back -> PR -> asks Sam on Slack.
 * code.c  Priya asks in Slack -> Claude Code reviews her PR -> comments posted on GitHub -> Priya told in the thread.
 *
 * The earlier versions (dark mode ticket, the shorter review) stay in code.tsx as codeB / codeC (unused keys
 * demos.scenarios.code.b / .c remain in the messages). Copy: demos.scenarios.code.b2 / .c2, shared demos.code.*.
 */
import { localized } from "../i18n";
import { AppTile } from "../icons";
import { ApprovalCard, Chip, HUES, Person, ResultCard, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { CodeTerm, ENGINE_NAME, type CodeLine } from "../code-term";
import { pills, ReviewCard } from "./code-cart";
import { PrLink, PrReviewPanel, Staged, ThreadSurface, TicketPanel, type ReviewComment, type StageLayer } from "./code-stages";
import { scenarioMeta } from "./meta";
import { RCard, RDone, RRows } from "./reel-kit";
import { ChannelSurface, DiffSheet, PrSheet, PromptCard } from "./surfaces";
import type { ScenarioScene } from "./types";

const GREEN = "text-[#5fe3b0]";
const RED = "text-[#ff7a7f]";

/* ---------- code.b: build a ticket with Codex, review it, open the PR, ask Sam ---------- */

export const codeB2 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.code.b2");
  const ui = tr.sub("demos.code");
  const pB = scenarioMeta("code.b", tr).prompt;
  const S = sendAt(pB);
  const B = {
    read: S + 600, mem: S + 2000, prompt: S + 2800, promptCard: S + 3100, work: S + 3800, test: S + 6000, pass1: S + 6900,
    review: S + 7200, diff: S + 7400, reviewCard: S + 8600, follow: S + 8900, fix: S + 9500, test2: S + 10400, pass: S + 11300,
    approve: S + 11800, allow: S + 13800, pr: S + 14000, prUrl: S + 14600, prCard: S + 14900,
    slack: S + 16700, type: S + 17300, sent: S + 19700, sam: S + 21500, reply: S + 21900, card: S + 23500, done: S + 25200,
  };
  const PROMPT = s("prompt");
  const FOLLOW = s("follow");
  const ask = s("slack.ask");
  const ticket = tr.raw<string[]>("demos.scenarios.code.b2.ticket.body");
  const meta = ui("prMeta", { files: 3, add: 48, del: 3 });

  const LINES: CodeLine[] = [
    { at: B.work, kind: "prompt", text: PROMPT },
    { at: B.work + 300, kind: "say", text: s("say1") },
    { at: B.work + 700, kind: "tool", head: <b>Explored</b>, out: [{ at: B.work + 850, text: "Read src/OrdersPage.tsx, tests/orders.test.ts" }] },
    { at: B.work + 1100, kind: "tool", head: <><b>Ran</b> git checkout -b feat/orders-csv</> },
    { at: B.work + 1400, kind: "tool", tone: "edit", head: <><b>Created</b> src/orders/export.ts <span className={GREEN}>(+17)</span></> },
    { at: B.work + 1700, kind: "tool", tone: "edit", head: <><b>Edited</b> src/OrdersPage.tsx <span className={GREEN}>(+6</span> <span className={RED}>−1)</span></> },
    { at: B.work + 2000, kind: "tool", tone: "edit", head: <><b>Created</b> tests/export.test.ts <span className={GREEN}>(+25)</span></>, out: [{ at: B.work + 2150, text: s("term.testNote") }] },
    { at: B.work + 200, until: B.test, kind: "work", text: "Working (22s)" },
    { at: B.test, kind: "tool", tone: "ok", head: <><b>Ran</b> pnpm test</>, out: [{ at: B.pass1, text: <><span className={GREEN}>✓ 24 passed</span> in 2.1s</> }] },
    { at: B.test + 200, until: B.pass1, kind: "work", text: "Running 24 tests" },
    { at: B.fix, kind: "prompt", text: FOLLOW, from: ui("followUpFrom") },
    { at: B.fix + 500, kind: "tool", tone: "edit", head: <><b>Edited</b> src/orders/export.ts <span className={GREEN}>(+5</span> <span className={RED}>−2)</span></>, out: [{ at: B.fix + 700, text: s("term.quoted") }] },
    { at: B.fix + 800, kind: "tool", tone: "edit", head: <><b>Edited</b> tests/export.test.ts <span className={GREEN}>(+9)</span></> },
    { at: B.fix + 200, until: B.test2, kind: "work", text: "Working (9s)" },
    { at: B.test2, kind: "tool", tone: "ok", head: <><b>Ran</b> pnpm test</>, out: [{ at: B.pass, text: <><span className={GREEN}>✓ 25 passed</span> in 2.2s</> }] },
    { at: B.test2 + 200, until: B.pass, kind: "work", text: "Running 25 tests" },
    { at: B.pass + 300, kind: "say", text: s("say2") },
    { at: B.pr, kind: "tool", head: <><b>Ran</b> gh pr create --fill --reviewer sam</>, out: [{ at: B.prUrl, text: "github.com/tavix/app/pull/58", tone: "link" }] },
  ];

  const layers: StageLayer[] = [
    { key: "ticket", from: S + 200, to: B.work - 100, node: (t) => (
      <TicketPanel t={t} at={B.read} copy={{ repo: "tavix/app", tab: s("ticket.tab"), title: s("ticket.title"), num: 41, labels: [s("ticket.label")], by: s("ticket.by"), open: s("ticket.open"), body: ticket }} />
    ) },
    { key: "slack", from: B.slack, node: (t) => (
      <ChannelSurface t={t} title={s("slack.title")} sub={s("slack.sub")}
        msgs={[
          { who: "Sam", hue: HUES.sky, time: "8:50", text: s("slack.m0"), dim: true },
          { who: s("slack.you"), hue: HUES.violet, time: s("slack.now"), tuti: true, at: B.sent + 100, text: <>{ask}<PrLink title={s("prTitle")} num={58} state={s("readyForReview")} /></> },
          { who: "Sam", hue: HUES.sky, time: s("slack.now"), at: B.sam, text: s("slack.sam"), react: { at: B.sam + 1200, text: s("slack.thumb") } },
        ]}
        composer={{ placeholder: s("slack.placeholder"), text: ask, typeAt: B.type, until: B.sent }} />
    ) },
  ];

  const STEPS_1: ChatStep[] = [
    { running: s("steps.readRunning"), label: s("steps.read"), at: B.read, done: B.mem },
    { running: s("steps.mem"), label: s("steps.mem"), at: B.mem, done: B.prompt },
    { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.codex }), label: s("steps.promptSent"), at: B.prompt, done: B.work },
  ];
  const STEPS_2: ChatStep[] = [
    { running: ui("working", { engine: ENGINE_NAME.codex }), label: s("steps.added"), at: B.work, done: B.test },
    { running: ui("step.runningTests"), label: ui("step.testsPassed", { count: 24 }), at: B.test, done: B.pass1 },
    { running: ui("status.review"), label: s("steps.review"), at: B.review, done: B.reviewCard },
  ];
  const STEPS_3: ChatStep[] = [
    { running: ui("step.sendingFollow"), label: s("steps.followSent"), at: B.follow, done: B.fix },
    { running: ui("fixing", { engine: ENGINE_NAME.codex }), label: s("steps.updated"), at: B.fix, done: B.test2 },
    { running: ui("status.testsAgain"), label: ui("step.testsPassed", { count: 25 }), at: B.test2, done: B.pass },
  ];
  const STEPS_4: ChatStep[] = [
    { running: ui("openingPr"), label: s("steps.prOpened"), at: B.pr, done: B.prCard },
    { running: s("steps.askRunning"), label: s("steps.asked"), at: B.slack, done: B.sam },
  ];

  return {
    app: "codex",
    appLabel: "Codex",
    duration: B.done + HOLD,
    moments: { done: B.done },
    Surface: ({ t }) => (
      <Staged t={t} layers={layers}>
        <CodeTerm t={t} engine="codex" cwd="~/dev/app" lines={LINES}
          sheets={[
            { key: "diff", from: B.diff, to: B.fix, node: () => (
              <DiffSheet file="src/orders/export.ts" add={17} del={0} flag={2}
                lines={[[" ", "export function toCsv(rows: Order[]) {"], ["+", "  const head = \"date,customer,total\";"], ["+", "  const body = rows.map((r) => [r.date, r.customer, r.total].join(\",\"));"], ["+", "  return [head, ...body].join(\"\\n\");"]]}
                note={s.rich("diffNote", { b: (c) => <b>{c}</b> })} />
            ) },
            { key: "pr", from: B.prCard, node: (t) => (
              <PrSheet t={t} title={s("prTitle")} num={58} branch="feat/orders-csv" meta={meta} checksAt={B.prCard + 1200} chips={<Chip tone="iris">{s("readyForReview")}</Chip>} reviewer="Sam" />
            ) },
          ]} />
      </Staged>
    ),
    chat: {
      prompt: pB,
      status: [[B.read, s("status.read")], [B.prompt, ui("status.writePrompt")], [B.work, ui("working", { engine: ENGINE_NAME.codex })], [B.review, ui("status.review")], [B.follow, ui("status.askFix")], [B.approve, ui("status.wait")], [B.pr, ui("openingPr")], [B.slack, s("status.ask")]],
      steps: [],
      blocks: [
        { at: B.read, node: pills(STEPS_1) },
        { at: B.read + 1100, only: "phone", node: () => <ResultCard icon={<AppTile app="github" size={30} />} title={s("ticket.cardTitle")} sub={s("ticket.title")} /> },
        { at: B.promptCard, only: "phone", node: () => <PromptCard engine="codex" text={PROMPT} /> },
        { at: B.work, node: pills(STEPS_2) },
        { at: B.reviewCard, node: () => <ReviewCard title={s("reviewTitle")}>{s("review")}</ReviewCard> },
        { at: B.follow, node: pills(STEPS_3) },
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Pull request" title={s("approval.title")}
            rows={[[s("approval.branch"), "feat/orders-csv → main"], [ui("row.tests"), ui("testsPassed", { count: 25 })], [s("approval.ticket"), s("approval.ticketVal")], [ui("row.slack"), s("approval.slackVal")]]}
            allowLabel={ui("openPr.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.pr, node: pills(STEPS_4) },
        { at: B.reply, text: s("reply") },
        { at: B.card, node: () => <ResultCard icon={<Person name="Sam" hue={HUES.sky} size={30} />} title={s("done.title")} sub={s("done.sub")} /> },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "codex", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="github" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RRows rows={[[ENGINE_NAME.codex, ui("step.testsPassed", { count: 25 })], [s("reel.reviewer"), s("reel.reviewerVal")]]} />
          <RDone dt={dt}>{s("reel.done")}</RDone>
        </RCard>
      ),
    },
  };
});

/* ---------- code.c: review Priya's PR with Claude Code, post the comments, tell her on Slack ---------- */

export const codeC2 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.code.c2");
  const ui = tr.sub("demos.code");
  const sl = tr.sub("demos.code.slack");
  const pC = scenarioMeta("code.c", tr).prompt;
  const S = sendAt(pC);
  const C = {
    read: S + 600, found: S + 2000, mem: S + 3000, ask: S + 3700, promptCard: S + 4000, run: S + 4500, got: S + 8300, diff: S + 8500, card: S + 10100,
    approve: S + 11100, allow: S + 13100, post: S + 13300, verdict: S + 16100, slack: S + 17200, replyAt: S + 18700, reply: S + 17700, done: S + 21800,
  };
  const PROMPT = s("prompt");
  const FIND: Array<["bug" | "nit", string, string]> = [
    ["bug", "login.ts:42", s("findings.0")],
    ["bug", "login.ts:57", s("findings.1")],
    ["nit", "tests/login.test.ts", s("findings.2")],
  ];
  const kindLabel = (k: "bug" | "nit") => s(`kind.${k}`);
  const comments: ReviewComment[] = FIND.map(([kind, where, text], i) => ({ at: C.post + 400 + i * 800, where, text, kind, label: kindLabel(kind) }));
  const parent = { who: "Priya", hue: HUES.rose, time: "10:05", text: sl("priya"), attach: <PrLink title={s("prTitle")} num={87} state={s("open")} /> };

  const LINES: CodeLine[] = [
    { at: C.run, kind: "prompt", text: PROMPT },
    { at: C.run + 300, kind: "say", text: s("say1") },
    { at: C.run + 700, kind: "tool", tone: "ok", head: "Bash(gh pr checkout 87)", out: [{ at: C.run + 900, text: "Switched to branch 'priya/remember-me'" }] },
    { at: C.run + 1100, kind: "tool", tone: "ok", head: "Read(src/login.ts)", out: [{ at: C.run + 1250, text: "Read 96 lines" }] },
    { at: C.run + 1500, kind: "tool", tone: "ok", head: "Read(tests/login.test.ts)", out: [{ at: C.run + 1650, text: "Read 41 lines" }] },
    { at: C.run + 1800, kind: "tool", tone: "ok", head: "Bash(pnpm test)", out: [{ at: C.run + 2600, text: <><span className={GREEN}>✓ 48 passed</span>, no test for Remember me</> }] },
    { at: C.run + 1900, until: C.got, kind: "work", text: "Reviewing 6 files…" },
    ...FIND.map(([k, where, what], i): CodeLine => ({
      at: C.got + i * 300, kind: "tool", tone: k === "bug" ? "err" : "dim",
      head: <><span className={k === "bug" ? RED : "text-white/60"}>{where}</span> <span className="text-white/75">{what}</span></>,
    })),
    { at: C.got + 1000, kind: "say", text: s("say2") },
  ];

  const layers: StageLayer[] = [
    { key: "slack-in", from: S + 200, to: C.run - 100, node: (t) => (
      <ChannelSurface t={t} title={sl("devChannel")} sub={sl("sub")}
        msgs={[
          { who: "Dana", hue: HUES.peach, time: "9:58", text: sl("dev0"), dim: true },
          { who: "Sam", hue: HUES.sky, time: "10:01", text: sl("dev1"), dim: true },
          { who: "Priya", hue: HUES.rose, time: "10:05", lit: [C.read, C.read + 3000], react: { at: C.read + 1700, text: sl("seen") },
            text: <>{sl("priya")}<PrLink title={s("prTitle")} num={87} state={s("open")} /></> },
        ]}
        composer={{ placeholder: sl("devPlaceholder") }} />
    ) },
    { key: "review", from: C.post, to: C.slack - 100, node: (t) => (
      <PrReviewPanel t={t} repo="tavix/app" title={s("prTitle")} num={87} status={s("open")} by={s("by")} comments={comments} verdict={s("verdict")} verdictAt={C.verdict - 600} />
    ) },
    { key: "slack-out", from: C.slack, node: (t) => (
      <ThreadSurface t={t} channel={sl("devChannel")} parent={parent} replyAt={C.replyAt}
        reply={s("slackReply")} card={<PrLink title={s("prTitle")} num={87} state={s("verdict")} tone="warn" />}
        react={{ at: C.replyAt + 1500, text: sl("thumbPriya") }} />
    ) },
  ];

  return {
    app: "claude",
    appLabel: "Claude Code",
    duration: C.done + HOLD,
    moments: { done: C.done },
    Surface: ({ t }) => (
      <Staged t={t} layers={layers}>
        <CodeTerm t={t} engine="claude" cwd="~/dev/app" lines={LINES}
          sheets={[{ key: "diff", from: C.diff, to: C.post, node: () => (
            <DiffSheet file="src/login.ts" add={9} del={1} flag={1}
              lines={[[" ", "if (remember) {"], ["+", "  localStorage.setItem(\"password\", password);"], ["+", "  localStorage.setItem(\"email\", email);"], [" ", "}"]]}
              note={s.rich("diffNote", { b: (c) => <b>{c}</b> })} />
          ) }]} />
      </Staged>
    ),
    chat: {
      prompt: pC,
      status: [[C.read, s("status.read")], [C.ask, s("status.ask")], [C.got, s("status.check")], [C.approve, ui("status.wait")], [C.post, s("status.post")], [C.slack, s("status.slack")]],
      steps: [],
      blocks: [
        { at: C.read, node: pills([
          { running: s("steps.readRunning"), label: s("steps.read"), at: C.read, done: C.found },
          { running: s("steps.foundRunning"), label: s("steps.found"), at: C.found, done: C.mem },
          { running: s("steps.mem"), label: s("steps.mem"), at: C.mem, done: C.ask },
          { running: ui("step.writingPromptFor", { engine: ENGINE_NAME.claude }), label: s("steps.asked"), at: C.ask, done: C.run },
        ]) },
        { at: C.read + 1100, only: "phone", node: () => <ResultCard icon={<Person name="Priya" hue={HUES.rose} size={30} />} title={sl("devCardTitle")} sub={sl("priya")} /> },
        { at: C.promptCard, only: "phone", node: () => <PromptCard engine="claude" text={PROMPT} /> },
        { at: C.run, node: pills([{ running: s("checkRunning"), label: s("steps.found3"), at: C.got, done: C.card }]) },
        { at: C.card, node: () => (
          <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <p className="text-[11.5px] text-(--d-muted)">{s("comments")}</p>
            <ul className="mt-1.5 flex flex-col gap-1.5 text-[12.5px] leading-[17px]">
              {FIND.map(([k, where, what]) => <li key={where} className="flex gap-1.5"><Chip tone={k === "bug" ? "danger" : "plain"} className="shrink-0">{kindLabel(k)}</Chip><span>{what}</span></li>)}
            </ul>
          </div>
        ) },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Review" title={s("approval.title")}
            rows={[[s("approval.review"), s("approval.reviewVal")], [s("approval.comments"), s("approval.commentsVal")], [ui("row.slack"), s("approval.slackVal")]]}
            allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: C.post, node: pills([
          { running: s("steps.postRunning"), label: s("steps.posted"), at: C.post, done: C.verdict },
          { running: s("steps.slackRunning"), label: s("steps.slackDone"), at: C.slack, done: C.replyAt },
        ]) },
        { at: C.reply, text: s("reply") },
        { at: C.replyAt + 600, node: () => <ResultCard icon={<AppTile app="github" size={30} />} title={s("result.title")} sub={s("result.sub")} /> },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
