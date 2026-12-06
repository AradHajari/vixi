import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("delegation");
const P = "delegation" as const;
const c = (s: string) => <code key={s}>{s}</code>;

export default function Delegation() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="tree">
        <p>The main chat can start helpers with <code>delegate_task</code>. Each helper has its own context, task and result. It also gets a short summary of your request, the shared board, and details about its device if it has one.</p>
        <Diagram id="tree-svg" title="A helper tree" h={338}
          desc="The main chat starts three helpers. One helper starts two helpers of its own. Every helper can use a shared board and mailboxes.">
          <Box x={235} y={16} w={210} h={64} t="Main chat" s={["Your request"]} tone="m" />
          <Arrow d="M340 82V104H110V125" /><Arrow d="M340 82V125" /><Arrow d="M340 82V104H570V125" />
          <Box x={20} y={128} w={180} h={64} t="Helper A" s={["Research"]} />
          <Box x={250} y={128} w={180} h={64} t="Helper B" s={["Code on your laptop"]} tone="k" />
          <Box x={480} y={128} w={180} h={64} t="Helper C" s={["Write the summary"]} />
          <Arrow d="M340 194V214H235V235" /><Arrow d="M340 194V214H445V235" />
          <Box x={145} y={238} w={180} h={64} t="Helper B1" s={["Run the tests"]} />
          <Box x={355} y={238} w={180} h={64} t="Helper B2" s={["Check the docs"]} />
          <Label x={340} y={328} mid>All helpers share one board and can message each other.</Label>
        </Diagram>
        <p>On Vixi Cloud, the free plan allows one level of helpers. Paid plans allow two, so a helper can start its own helpers. Self-hosted servers also allow two. One call can run up to 10 helpers at the same time. Each helper records which chat and helper started it.</p>
      </Sec>
      <Sec page={P} id="when-to-delegate">
        <p>The agent decides how to run each piece of work. These are the usual choices:</p>
        <Table label="Choosing how to run work" head={["Choice", "Best for", "What happens"]} rows={[
          ["In the chat", "A short task, or one where each step depends on the last", "The main agent does the work in the current turn."],
          ["Background command", "One long command, such as a build or test run", "The command keeps running while the agent does other work. A foreground terminal command moves to the background after 75 seconds."],
          ["Helpers", "Separate tasks that need their own context, device or model tier", "Each helper runs its own agent loop and returns a result."],
        ]} min={600} />
      </Sec>
      <Sec page={P} id="tiers">
        <p>A helper uses the main chat&apos;s model unless its task asks for another tier. The agent chooses a tier by name and never sees model IDs. The available tiers depend on the plan and the server&apos;s settings.</p>
        <ul>
          <li><strong>Best</strong> (<code>smart</code>) uses high thinking.</li>
          <li><strong>Default</strong> uses medium thinking. The chat uses it when no tier is chosen.</li>
          <li><strong>Fast</strong> (<code>fast</code>) uses low thinking.</li>
        </ul>
        <p>In a chat set to Fast, all helpers also use Fast, even if a task asks for a stronger tier.</p>
      </Sec>
      <Sec page={P} id="coordination">
        <p>Helpers use a shared board to divide the work. An item can be <code>todo</code>, <code>claimed</code>, <code>doing</code>, <code>blocked</code>, <code>done</code> or <code>failed</code>. Each item has a version number, which stops an old update from replacing a newer one. Helpers can also message each other or the main chat.</p>
        <Table label="Coordination tools" head={["Tool", "Use"]} rows={[
          [c("board_read"), "Read the board, the team and unread messages"],
          [c("board_post"), "Add items or update one"],
          [c("claim"), "Take an open item whose dependencies are done"],
          [c("handoff"), "Give an item to another helper or the main chat"],
          [c("send_to"), "Send a message. Only the main chat can steer a helper."],
          [c("wait_for_message"), "Wait for a message or a board change"],
          [c("ask_user"), "Let a helper ask you a question in the main chat"],
          [c("sessions_list"), "List your chats"],
          [c("session_send"), "Send a message to another of your chats"],
          [c("session_watch"), "Get a message when another chat finishes its turn"],
          [c("run_save_workflow"), "Save a run as a workflow, with an optional schedule"],
        ]} />
      </Sec>
      <Sec page={P} id="delivery">
        <p>The main chat starts its helpers in the background. They keep working after the main chat replies. If one of those helpers starts its own helpers, it waits for them to finish.</p>
        <Diagram id="time-svg" title="When a background result arrives" h={262}
          desc="The main chat starts a helper and keeps working. When the helper finishes, its result is delivered once, at the start of a turn, after a tool result or at the end of a turn.">
          <Label x={20} y={58}>Main chat</Label>
          <Box x={110} y={24} w={130} h={56} t="Start helper" tone="m" />
          <Box x={258} y={24} w={130} h={56} t="Other work" />
          <Box x={406} y={24} w={120} h={56} t="Tool result" />
          <Box x={544} y={24} w={116} h={56} t="Continue" tone="m" />
          <Label x={20} y={160}>Helper</Label>
          <Arrow d="M175 82V123" />
          <Box x={110} y={126} w={356} h={56} t="Work in its own context" tone="k" />
          <Arrow d="M468 154H535V83" />
          <Label x={545} y={130}>Result, once</Label>
          <Label x={340} y={232} mid>Safe points: the start of a turn, after a tool result, or the end of a turn.</Label>
        </Diagram>
        <p>Before adding a result, Vixi checks that the chat doesn&apos;t already have it. This keeps a restart from delivering it twice. Results are added at the end of the chat, so earlier messages stay the same.</p>
      </Sec>
      <Sec page={P} id="control">
        <ul>
          <li><strong>Steer</strong> a helper by sending it new instructions while it works. If they arrive too late to use, the result says so.</li>
          <li><strong>Stop</strong> one helper, or select <strong>Stop all</strong> in the chat&apos;s helper list. The agent can also stop a helper itself (<code>action=&quot;stop&quot;</code>).</li>
          <li><strong>Wait without blocking</strong>: the main chat uses <code>wake_me</code> and ends its turn while background helpers run, whereas helpers coordinate with <code>wait_for_message</code>.</li>
          <li><strong>Limit</strong> a task with a spending limit or time limit. Without a time limit, a helper that does nothing for 30 minutes times out.</li>
          <li><strong>Approve</strong> a helper&apos;s action in the main chat. The card names the helper, and one answer applies on every device.</li>
        </ul>
        <p>A helper&apos;s <Link href="/docs/connections#answer-timer">answer timer</Link> counts down only while its card is visible on one of your screens.</p>
      </Sec>
      <Sec page={P} id="checking">
        <p>By default, a helper returns its status, a summary, findings, files, next steps and questions. The status is <code>done</code>, <code>partial</code>, <code>failed</code> or <code>blocked</code>. Results over 16 KB are saved to a file, and the main chat gets a summary and the file&apos;s location.</p>
        <p>The main agent is told to check values that a helper was unsure about or gave without a source. It isn&apos;t told to repeat all the work.</p>
        <Note title="Helpers can be wrong"><p>These are instructions to the model, and they don&apos;t prove that a result is correct. Check important results yourself.</p></Note>
      </Sec>
    </DocPage>
  );
}
