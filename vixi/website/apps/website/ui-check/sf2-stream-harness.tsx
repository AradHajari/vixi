// sf2-stream harness: the assistant turn as the real AssistantTurn renders it (narration between tool groups, the live
// thinking row, a long markdown answer, a compaction block). Never shipped. Driver: sf2-stream.mjs.
import "../../shell/src/shell.css";
import { createRoot } from "react-dom/client";
import { useMemo } from "react";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { RouterProvider } from "@vixi/ui/platform/router";
import { WorkspaceProvider } from "@vixi/ui/components/app/workspace";
import { AssistantTurn, ContextDivider, UserMessage } from "@vixi/ui/components/app/chat/message";
import { fromHistory, withSteeredBubble, type UiMessage } from "@vixi/ui/lib/chat";
import type { ToolCall, HermesClient } from "@hermes/client";
import en from "../messages/app/en.json";
import { createTeamApp, TeamAppProvider } from "./team-app";

const q = new URLSearchParams(location.search);
const theme = q.get("theme") === "dark" ? "dark" : "light";
const html = document.documentElement;
html.dataset.theme = theme; html.classList.add("js"); html.style.colorScheme = theme;
document.body.style.background = "var(--bg)"; document.body.style.margin = "0";

const T0 = Date.now() - 120_000;
let k = 0;
const term = (cmd: string, off: number, status: ToolCall["status"] = "done", exit = 0): ToolCall => {
  const i = k++;
  return { id: `c${i}`, name: "terminal", args: { command: cmd }, preview: cmd, status, startedAt: T0 + i * 3000, endedAt: status === "running" ? null : T0 + i * 3000 + 900 + (i % 3) * 700, textOffset: off,
    result: status === "running" ? undefined : { text: "ok", json: { output: `$ ${cmd}\nok`, exit_code: exit } } };
};
const step = (name: string, args: Record<string, unknown>, off: number, status: ToolCall["status"] = "done"): ToolCall => {
  const i = k++;
  return { id: `s${i}`, name, args, preview: null, status, startedAt: T0 + i * 3000, endedAt: status === "running" ? null : T0 + i * 3000 + 1200, textOffset: off, result: status === "running" ? undefined : { text: "ok" } };
};

const N1 = "I'll check what's actually published for each platform and compare it with the latest Mac fixes.";
const N2 = "\n\nNow I'll check what's actually live on the download server right now.";
const N3 = "\n\n**No, not all the Mac fixes are on the other versions.** The web app and the phone's screens are current, but the Windows download is several days behind, and so is the Mac download.\n\nI checked the live download server today; I didn't install or test anything on another device.";
const narrated = (): UiMessage => {
  const o1 = N1.length, o2 = (N1 + N2).length;
  return { id: "a1", role: "assistant", status: "done", startedAt: T0, endedAt: T0 + 95_000, content: N1 + N2 + N3, tools: [
    step("read_file", { path: "apps/desktop/package.json" }, o1), term("git log --oneline -5", o1), term("ls dist/", o1), term("cat release.json", o1, "failed", 1), term("git tag --sort=-v:refname | head", o1),
    term("curl -sI https://dl.vixi.ai/mac/latest.json", o2), term("curl -s https://dl.vixi.ai/win/latest.yml", o2), term("curl -s https://dl.vixi.ai/mac/latest.json | jq .version", o2), term("date -u", o2), term("ssh hermes-worker-1 ls /srv/dl", o2), term("sha256sum /srv/dl/*.dmg", o2),
  ] };
};
const THINK = "**Analyzing user requirements**\n\nThe user wants AP permissions hidden instead of disabled. I should map every directive first.\n\n**Mapping the RBAC directives**\n\nThere are three places that disable buttons: the AP dashboard, the payables list and the user editor.";
const liveThinking = (): UiMessage => {
  const o1 = N1.length;
  return { id: "a2", role: "assistant", status: "streaming", startedAt: T0, content: N1, thinking: THINK, thinkingLive: true, tools: [
    term("rg -n 'disabled' src/app/ap", o1), term("rg -n 'hasPermission' src/app", o1), step("read_file", { path: "src/app/ap/dashboard.component.html" }, o1),
  ] };
};
const liveCommand = (): UiMessage => {
  const o1 = N1.length;
  return { id: "a3", role: "assistant", status: "streaming", startedAt: T0, content: N1, tools: [
    term("pnpm install", o1), term("pnpm build", o1), term("pnpm test --filter admin", o1, "running"),
  ] };
};
const MD = `Got it — let's drop the jargon and go through **your 5 slides one by one**, explaining every chart, number and decision in plain English.

---

## Slide 7 — Decision Tree ("Deep trees memorise. LDA rescues them.")

### What a Decision Tree actually does

Think of the game **20 Questions**. At every step, the tree picks **one feature** (one number out of 500 or 768) and asks a yes/no question like *"is feature #12 ≤ 0.4?"*.

- It keeps splitting the data into smaller groups until the groups are mostly one class.
- We wrote this **from scratch in NumPy** (no \`scikit-learn\`).
- To pick the best question at each step, it measures **Gini impurity** (how mixed the classes are in a group) and picks the cut that makes the two groups as pure as possible.

### What's on your chart (left side)

- **Blue line (Training):** how well the tree scores on data it already studied.
- **Red line (Validation):** how well it scores on new data it hasn't seen.
- **Bottom axis (\`1\` to \`9\`):** those are the tree's maximum depths.

The gap between the two lines is the whole story: past depth 6 the tree memorises the training data and gets *worse* on new data.

1. Say what the tree does in one sentence.
2. Point at the gap.
3. Say how LDA closes it.`;
const answer = (): UiMessage => ({ id: "a4", role: "assistant", status: "done", startedAt: T0, endedAt: T0 + 22_000, content: MD, tools: [] });
const SUMMARY = "## Goal\nRun the AP admin locally on ap-handoff-reworked.\n\n## Completed\n- Cloned the 7 repos and wrote the workspace file.\n- Started the API on port 3000.\n\n## Active state\n- `sam local start-api` is running on the Mac.";
const compactingTurn = (): UiMessage => ({ id: "a5", role: "assistant", status: "streaming", startedAt: T0, content: "", tools: [term("git status", 0), term("git diff --stat", 0)], compacting: true });
const compactedTurn = (): UiMessage => ({ id: "a6", role: "assistant", status: "streaming", startedAt: T0, content: "", tools: [term("git status", 0)], compactedLive: true, thinking: THINK, thinkingLive: true });

// A steer while the turn runs: the live view (split at the steer) and the stored transcript after a reload.
const S_ASK = "Check the AP admin logs.", S_A = "Checking the admin logs first.", S_STEER = "also check prod", S_B = "Prod is fine too: no errors in the last hour.";
const S0 = T0, S1 = T0 + 20_000, S2 = T0 + 30_000;
const steerLive = (): UiMessage[] => {
  const cur: UiMessage = { id: "a7", role: "assistant", status: "streaming", startedAt: S0, content: S_A, tools: [
    { id: "k1", callId: "k1", name: "terminal", args: { command: "tail -n 50 logs/admin.log" }, preview: null, status: "done", startedAt: S0 + 2000, endedAt: S0 + 3000, textOffset: S_A.length, result: { text: "ok", json: { output: "ok", exit_code: 0 } } },
  ] };
  const split = withSteeredBubble([{ id: "u7", role: "user", content: S_ASK, tools: [], status: "done" }, cur], { runId: "run_7", text: S_STEER }, [], S1);
  return split.map((m) => (m.id === "a7" ? { ...m, content: S_B, status: "done" as const, endedAt: S2 } : m));
};
const iso = (ms: number) => ms / 1000;
const steerReload = (): UiMessage[] => fromHistory([
  { id: 1, role: "user", content: S_ASK, timestamp: iso(S0) },
  { id: 2, role: "assistant", content: S_A, timestamp: iso(S0 + 2000), tool_calls: [{ id: "k1", function: { name: "terminal", arguments: JSON.stringify({ command: "tail -n 50 logs/admin.log" }) } }] },
  { id: 3, role: "tool", tool_call_id: "k1", content: JSON.stringify({ output: "ok", exit_code: 0 }), timestamp: iso(S0 + 3000) },
  { id: 4, role: "user", content: S_STEER, display_kind: "steer", timestamp: iso(S1) },
  { id: 5, role: "assistant", content: S_B, timestamp: iso(S2) },
] as never);

const app = createTeamApp(new Proxy({ signedIn: true } as unknown as HermesClient, { get: (t, key) => (key in t ? (t as never)[key] : () => Promise.resolve(null)) }));
const noop = () => undefined;
const user = (content: string): UiMessage => ({ id: `u${content.length}`, role: "user", content, tools: [], status: "done" });

function Page() {
  const fx = q.get("fx") ?? "narrated";
  const items = useMemo(() => {
    switch (fx) {
      case "live": return [user("Hide AP items the user has no access to, instead of disabling them."), liveThinking()];
      case "livecmd": return [user("Build and test the admin."), liveCommand()];
      case "md": return [user("explain the slides I have to present in full detail"), answer()];
      case "compact": return [user("Run AP admin locally"), "divider", user("now fix the login test"), compactingTurn()];
      case "steerlive": return steerLive();
      case "steerreload": return steerReload();
      case "compacted": return [user("Run AP admin locally"), "divider", user("now fix the login test"), compactedTurn()];
      default: return [user("Are all the Mac fixes on the other versions too?"), narrated()];
    }
  }, [fx]);
  const state = useMemo(() => ({ pathname: "/app/chat", searchParams: new URLSearchParams(), params: {} }), []);
  const actions = useMemo(() => ({ push: noop, replace: noop, back: noop, forward: noop, refresh: noop, prefetch: noop }), []);
  return (
    <RouterProvider state={state} actions={actions}>
      <TeamAppProvider value={app.value}>
        <WorkspaceProvider>
          <div className="ct" style={{ maxWidth: 768, margin: "0 auto", padding: "24px 16px" }}>
            <ol className="ct-thread" data-testid="page" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {items.map((m, i) => m === "divider" ? <ContextDivider key={i} mark={{ summary: SUMMARY }} />
                : (m as UiMessage).role === "user" ? <UserMessage key={i} m={m as UiMessage} />
                : <AssistantTurn key={i} m={m as UiMessage} onAnswer={noop} onRetry={noop} canRetry={false} />)}
            </ol>
          </div>
        </WorkspaceProvider>
      </TeamAppProvider>
    </RouterProvider>
  );
}
createRoot(document.getElementById("root")!).render(<I18nProvider locale="en" messages={en as unknown as Messages}><Page /></I18nProvider>);
