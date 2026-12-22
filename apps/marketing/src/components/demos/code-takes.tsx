/**
 * The coding demo's script: the same request sent to Claude Code and to Codex, watched one at a
 * time or side by side. Tool calls stay in English, like the agents' own output.
 */
import type { ReactNode } from "react";

import type { Translator } from "../../ui/i18n/format";
import {
  ApprovalCard,
  type ChatBlock,
  type ChatScript,
  type ChatStep,
  Chip,
  HOLD,
  sendAt,
} from "./kit";
import { DiffCount, type DiffLine } from "./surfaces";

export type Engine = "claude" | "codex";
export const ENGINES = ["claude", "codex"] as const;
export const ENGINE_NAME: Record<Engine, string> = { claude: "Claude Code", codex: "Codex" };

export const RESULTS = {
  claude: { files: 2, add: 9, del: 2, tests: 49, time: "2m 10s" },
  codex: { files: 4, add: 38, del: 11, tests: 50, time: "3m 05s" },
} as const satisfies Record<Engine, object>;

export const PULL_REQUEST = { number: 219, branch: "fix/double-charge" } as const;

export interface LogLine {
  at: number;
  kind: "say" | "run" | "file" | "ok" | "error";
  text: ReactNode;
  out?: string;
}

export const DIFFS: Record<Engine, { file: string; add: number; del: number; lines: DiffLine[] }> =
  {
    claude: {
      file: "src/checkout/PayButton.tsx",
      add: 3,
      del: 1,
      lines: [
        [" ", "export function PayButton({ cart }: Props) {"],
        ["-", "  const onClick = () => pay(cart);"],
        ["+", "  const onClick = () => pay(cart, { key: cart.id });"],
        [" ", "  return <button onClick={onClick}>Pay</button>;"],
      ],
    },
    codex: {
      file: "src/server/pay.ts",
      add: 14,
      del: 6,
      lines: [
        [" ", "export async function pay(cart: Cart) {"],
        ["+", "  const paid = await orders.findByCart(cart.id);"],
        ["+", "  if (paid) return paid;"],
        [" ", "  return charge(cart.total);"],
      ],
    },
  };

export interface Take {
  chat: ChatScript;
  log: LogLine[];
  diff: (typeof DIFFS)[Engine] & { from: number; to: number };
  pullRequestAt: number;
  checksAt: number;
  mergedAt: number;
  duration: number;
}

/** Opening the pull request, then merging it once its checks pass: how every take ends. */
function ending(t: Translator, from: number, engine: Engine) {
  const at = {
    ask: from,
    allowed: from + 2000,
    opened: from + 3000,
    askMerge: from + 3800,
    mergeAllowed: from + 5800,
    checks: from + 7200,
    merged: from + 8200,
    reply: from + 8500,
    done: from + 10_200,
  };
  const result = RESULTS[engine];
  const merge: ChatBlock[] = [
    {
      at: at.allowed + 200,
      steps: [
        {
          app: "github",
          running: t("steps.opening"),
          label: t("steps.opened", { number: PULL_REQUEST.number }),
          at: at.allowed + 200,
          done: at.opened,
        },
      ],
    },
    {
      at: at.askMerge,
      node: (now) => (
        <ApprovalCard
          t={now}
          approveAt={at.mergeAllowed}
          copy={{
            kind: t("merge.kind"),
            title: t("merge.title"),
            rows: [
              [t("merge.pullRequest"), `#${PULL_REQUEST.number} → main`],
              [t("merge.change"), <DiffCount key="diff" add={result.add} del={result.del} />],
            ],
            allow: t("merge.allow"),
            done: t("merge.done"),
          }}
        />
      ),
    },
    {
      at: at.mergeAllowed + 200,
      steps: [
        {
          app: "github",
          running: t("steps.checking"),
          label: t("steps.checked"),
          at: at.mergeAllowed + 200,
          done: at.checks,
        },
        {
          app: "github",
          running: t("steps.merging"),
          label: t("steps.merged"),
          at: at.checks,
          done: at.merged,
        },
      ],
    },
    { at: at.reply, text: t("reply", { tests: result.tests, number: PULL_REQUEST.number }) },
  ];
  const log: LogLine[] = [
    {
      at: at.allowed + 200,
      kind: "run",
      text: "gh pr create --fill",
      out: `github.com/acme/shop/pull/${PULL_REQUEST.number}`,
    },
    {
      at: at.mergeAllowed + 200,
      kind: "run",
      text: `gh pr merge ${PULL_REQUEST.number} --squash --auto`,
    },
    { at: at.merged, kind: "ok", text: "Squashed and merged into main" },
  ];
  return { at, merge, log };
}

export interface Comparison {
  /** Script time when each agent finishes, when you can pick, and when the script picks for you. */
  at: { run: number; claude: number; codex: number; choose: number; pick: number };
  log: Record<Engine, Array<[number, string, "ok" | "error" | "plain"]>>;
  duration: number;
  chat: (engine: Engine) => ChatScript;
  opened: number;
  merged: number;
}

/** `t` is scoped to `demos.code`. */
export function codeTakes(t: Translator) {
  const prompt = t("prompt");
  const start = sendAt(prompt);
  const status = (key: string) => t(`status.${key}`);

  const solo = (engine: Engine): Take => {
    const name = ENGINE_NAME[engine];
    const result = RESULTS[engine];
    const own = t.sub(engine);
    const at = {
      read: start + 500,
      recall: start + 1500,
      work: start + 2500,
      test: start + 4900,
      failed: start + 5900,
      fix: start + 7000,
      retest: start + 8500,
      passed: start + 9600,
    };
    const end = ending(t, start + 10_600, engine);
    const steps: ChatStep[] = [
      {
        app: "github",
        running: t("steps.reading"),
        label: t("steps.read"),
        at: at.read,
        done: at.recall,
      },
      {
        app: "memory",
        running: t("steps.recalling"),
        label: t("steps.recalled"),
        at: at.recall,
        done: at.work,
      },
      {
        app: "files",
        running: t("steps.working", { engine: name }),
        label: own("edited"),
        at: at.work,
        done: at.test,
      },
      {
        app: "terminal",
        running: t("steps.testing"),
        label: own("firstRun"),
        at: at.test,
        done: at.failed + 300,
        failed: true,
      },
      {
        app: "files",
        running: t("steps.fixing"),
        label: own("fixed"),
        at: at.fix,
        done: at.retest,
      },
      {
        app: "terminal",
        running: t("steps.testing"),
        label: t("passed", { count: result.tests }),
        at: at.retest,
        done: at.passed,
      },
    ];
    const [first, second] = own.raw<[string, string]>("files");
    return {
      duration: end.at.done + HOLD,
      diff: { ...DIFFS[engine], from: at.failed + 600, to: end.at.opened },
      pullRequestAt: end.at.opened,
      checksAt: end.at.checks,
      mergedAt: end.at.merged,
      log: [
        { at: at.read, kind: "run", text: "gh issue view 218", out: t("issue") },
        { at: at.work, kind: "say", text: own("plan") },
        {
          at: at.work + 500,
          kind: "file",
          text: `Read ${first}`,
          out: engine === "claude" ? "42 lines" : "118 lines",
        },
        { at: at.work + 1100, kind: "file", text: `Edit ${first}` },
        { at: at.work + 1700, kind: "file", text: `Edit ${second}` },
        { at: at.test, kind: "run", text: "pnpm test" },
        {
          at: at.failed,
          kind: "error",
          text: engine === "claude" ? "1 failed, 48 passed" : "2 failed, 48 passed",
        },
        { at: at.fix, kind: "say", text: own("retry") },
        { at: at.fix + 700, kind: "file", text: `Edit ${first}` },
        { at: at.retest, kind: "run", text: "pnpm test" },
        { at: at.passed, kind: "ok", text: `${result.tests} passed` },
        ...end.log,
      ],
      chat: {
        prompt,
        agent: { app: engine, name },
        status: [
          [at.read, status("read")],
          [at.work, t("steps.working", { engine: name })],
          [at.test, status("test")],
          [at.fix, status("fix")],
          [end.at.ask, status("ask")],
          [end.at.allowed, status("open")],
          [end.at.askMerge, status("ask")],
          [end.at.mergeAllowed, status("merge")],
        ],
        blocks: [
          { at: at.read, steps },
          {
            at: end.at.ask,
            node: (now) => (
              <ApprovalCard
                t={now}
                approveAt={end.at.allowed}
                copy={{
                  kind: t("open.kind"),
                  title: t("open.title"),
                  rows: [
                    [t("open.change"), <DiffCount key="diff" add={result.add} del={result.del} />],
                    [t("open.tests"), t("passed", { count: result.tests })],
                  ],
                  allow: t("open.allow"),
                  done: t("open.done"),
                }}
              />
            ),
          },
          ...end.merge,
        ],
        doneAt: end.at.done,
        doneLabel: t("done"),
      },
    };
  };

  const at = {
    run: start + 1500,
    claude: start + 5200,
    codex: start + 6600,
    choose: start + 8000,
    pick: start + 11_400,
  };
  const passed = (engine: Engine) => t("passed", { count: RESULTS[engine].tests });
  // The pick doubles as the pull request's approval, so the ending starts just before it.
  const compareEnd = ending(t, at.pick - 2000, "claude").at;
  const comparison: Comparison = {
    at,
    duration: compareEnd.done + HOLD,
    opened: compareEnd.opened,
    merged: compareEnd.merged,
    log: {
      claude: [
        [at.run + 300, t("claude.edited"), "plain"],
        [at.run + 1600, t("claude.firstRun"), "error"],
        [at.run + 2400, t("claude.fixed"), "plain"],
        [at.claude, passed("claude"), "ok"],
      ],
      codex: [
        [at.run + 500, t("codex.edited"), "plain"],
        [at.run + 2300, t("codex.firstRun"), "error"],
        [at.run + 3300, t("codex.fixed"), "plain"],
        [at.codex, passed("codex"), "ok"],
      ],
    },
    chat: (engine) => ({
      prompt,
      agent: { app: "claude", name: t("compare.agents") },
      status: [
        [start, t("compare.sending")],
        [at.run, t("compare.running")],
        [at.choose, t("compare.choosing")],
        [compareEnd.allowed, status("open")],
        [compareEnd.askMerge, status("ask")],
        [compareEnd.mergeAllowed, status("merge")],
      ],
      blocks: [
        {
          at: start + 500,
          steps: [
            {
              app: "github",
              running: t("compare.sending"),
              label: t("compare.sent"),
              at: start + 500,
              done: at.run,
            },
            {
              app: "claude",
              running: t("steps.working", { engine: "Claude Code" }),
              label: t("compare.result", { engine: "Claude Code", count: RESULTS.claude.tests }),
              at: at.run,
              done: at.claude,
            },
            {
              app: "codex",
              running: t("steps.working", { engine: "Codex" }),
              label: t("compare.result", { engine: "Codex", count: RESULTS.codex.tests }),
              at: at.run,
              done: at.codex,
            },
          ],
        },
        { at: at.codex + 500, text: t("compare.summary") },
        {
          at: at.choose,
          node: () => (
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="iris">{t("compare.hint")}</Chip>
            </div>
          ),
        },
        ...ending(t, at.pick - 2000, engine).merge,
      ],
      doneAt: compareEnd.done,
      doneLabel: t("done"),
    }),
  };

  return { prompt, start, takes: { claude: solo("claude"), codex: solo("codex") }, comparison };
}
