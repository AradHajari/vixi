// Round 13 harness page: chat turns as the real AssistantTurn renders them. Never shipped.
import "../../shell/src/shell.css";
import { createRoot } from "react-dom/client";
import { useMemo, useState } from "react";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@vixi/ui/lib/i18n/config";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { RouterProvider } from "@vixi/ui/platform/router";
import { WorkspaceProvider } from "@vixi/ui/components/app/workspace";
import { AssistantTurn } from "@vixi/ui/components/app/chat/message";
import type { UiApproval, UiMessage } from "@vixi/ui/lib/chat";
import type { ToolCall } from "@hermes/client";
import type { HermesClient } from "@hermes/client";
import en from "../messages/app/en.json";
import { createTeamApp, TeamAppProvider } from "./team-app";

const q = new URLSearchParams(location.search);
const theme = q.get("theme") === "dark" ? "dark" : "light";
const html = document.documentElement;
html.dataset.theme = theme; html.classList.add("js"); html.style.colorScheme = theme;
document.body.style.background = "var(--bg)"; document.body.style.margin = "0";

const T0 = 1_800_000_000_000;
const term = (i: number, status: ToolCall["status"], command: string, over: Partial<ToolCall> = {}): ToolCall => ({
  id: `t${i}`, name: "terminal", args: { command }, preview: command, status, startedAt: T0 + i * 4000, endedAt: status === "running" ? null : T0 + i * 4000 + (i % 3 === 0 ? 5200 : 300),
  textOffset: 0,
  result: status === "running" ? undefined : { text: "ok", json: { output: `output of ${command}\nline 2\nline 3\nline 4\nline 5`, exit_code: status === "failed" ? 1 : 0 } },
  ...over,
});
const search = (i: number, name: string, args: Record<string, unknown>): ToolCall => ({ id: `s${i}`, name, args, preview: null, status: "done", startedAt: T0 + i * 1000, endedAt: T0 + i * 1000 + 800, textOffset: 0, result: { text: "ok" } });
const CMDS = ["pnpm install", "pnpm test --filter ui", "git status", "cat > test_is_odd.py <<EOF\nimport pytest\ndef test_odd():\n    assert True\nEOF", "ls -la", "node scripts/build.mjs", "pytest -q", "git diff --stat"];
const cmds = (n: number, failedAt: number[] = []) => Array.from({ length: n }, (_, i) => term(i, failedAt.includes(i) ? "failed" : "done", i === 3 ? CMDS[3]! : `${CMDS[i % CMDS.length]!.split("\n")[0]} ${i >= CMDS.length ? i : ""}`.trim()));
const turn = (over: Partial<UiMessage>): UiMessage => ({ id: "a1", role: "assistant", content: "All done. The tests pass.", tools: [], status: "done", startedAt: T0, endedAt: T0 + 30000, ...over });
const appr = (over: Partial<UiApproval>): UiApproval => ({ runId: "r1", requestId: "q1", command: "git commit -am 'fix'", description: "commit", choices: ["once", "session", "deny"], state: "pending", ...over } as UiApproval);

const FX: Record<string, UiMessage> = {
  c1: turn({ tools: cmds(1) }),
  c2: turn({ tools: cmds(2, [1]) }),
  c5: turn({ tools: cmds(5, [2]) }),
  c20: turn({ tools: cmds(20, [4, 9]) }),
  live: turn({ status: "streaming", content: "", endedAt: undefined, tools: [...cmds(3), term(3, "running", "pnpm test --watch=false", { endedAt: null, progress: { percent: null, message: "12 passed" } })] }),
  research: turn({ tools: [search(1, "web_search", { query: "best flights to lisbon" }), search(2, "web_extract", { urls: ["https://example.com/flights"] }), search(3, "web_search", { query: "lisbon hotels" })] }),
  pending: turn({ status: "streaming", content: "", endedAt: undefined, tools: [term(0, "running", "git commit -am 'fix login test'", { endedAt: null })], approvals: [appr({ state: "pending", command: "git commit -am 'fix login test'", after: { text: 0, tools: 1 } })] }),
  allowed: turn({ tools: [term(0, "done", "git commit -am 'fix login test'")], approvals: [appr({ state: "auto", after: { text: 0, tools: 1 } })] }),
  denied: turn({ tools: [term(0, "failed", "rm -rf build", { result: { text: "", json: { output: "", exit_code: -1, error: "denied" } } })], approvals: [appr({ state: "denied", command: "rm -rf build", after: { text: 0, tools: 1 } })] }),
};

const app = createTeamApp(new Proxy({ signedIn: true } as unknown as HermesClient, { get: (t, k) => (k in t ? (t as never)[k] : () => Promise.resolve(null)) }));
const noop = () => undefined;
function Page() {
  const [m] = useState(() => FX[q.get("fx") ?? "c5"] ?? FX.c5!);
  const state = useMemo(() => ({ pathname: "/app/chat", searchParams: new URLSearchParams(), params: {} }), []);
  const actions = useMemo(() => ({ push: noop, replace: noop, back: noop, forward: noop, refresh: noop, prefetch: noop }), []);
  return (
    <RouterProvider state={state} actions={actions}>
      <TeamAppProvider value={app.value}>
        <WorkspaceProvider>
          <ol style={{ maxWidth: 720, margin: "0 auto", padding: 16, listStyle: "none" }} data-testid="page" className="ct">
            <AssistantTurn m={m} onAnswer={noop} onRetry={noop} canRetry={false} />
          </ol>
        </WorkspaceProvider>
      </TeamAppProvider>
    </RouterProvider>
  );
}
/** The sidebar's Date / Device / Workspace segment row at a given sidebar width, in a given language (clipping check). */
function Seg({ messages, width, on }: { messages: Record<string, unknown>; width: number; on: number }) {
  const a = ((messages.app as Record<string, any>).chat) as Record<string, any>;   // eslint-disable-line @typescript-eslint/no-explicit-any
  const labels = [a.devices.sidebar.date, a.devices.sidebar.device, (messages.app as Record<string, any>).workspaces?.groupBy ?? "Workspace"];   // eslint-disable-line @typescript-eslint/no-explicit-any
  return (
    <aside className="side" style={{ width, padding: 12, boxSizing: "border-box" }} data-testid="seg-host">
      <div className="seg side-seg" role="group" style={{ ["--n" as string]: 3, ["--i" as string]: on }}>
        <span aria-hidden className="seg-thumb" />
        {labels.map((l, i) => <button key={i} type="button" className="seg-opt" aria-pressed={i === on}>{l}</button>)}
      </div>
    </aside>
  );
}
const rawLang = q.get("lang");
const lang: Locale = isLocale(rawLang) ? rawLang : DEFAULT_LOCALE;
void (async () => {
  const msgs = (lang === "en" ? en : { ...(en as object), ...((await import(`../messages/app/${lang}.json`)).default as object) }) as unknown as Messages;
  const fx = q.get("fx") ?? "";
  createRoot(document.getElementById("root")!).render(<I18nProvider locale={lang} messages={msgs}>{fx === "seg" ? <Seg messages={msgs as never} width={Number(q.get("sw") ?? 280)} on={Number(q.get("on") ?? 2)} /> : <Page />}</I18nProvider>);
})();
