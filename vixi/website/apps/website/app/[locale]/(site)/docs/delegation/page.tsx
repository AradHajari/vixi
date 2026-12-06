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
        <p>The main chat can start subagents with <code>delegate_task</code>. Each one is a separate agent with a fresh context, the same tools as the main chat and its own terminal. It knows only the goal and context the main chat gives it, plus the project&apos;s instruction files, and only its final summary comes back.</p>
        <Diagram id="tree-svg" title="A subagent tree" h={338}
          desc="The main chat starts three subagents. With nesting turned on, one of them starts two of its own. Each subagent reports back only to the agent that started it.">
          <Box x={235} y={16} w={210} h={64} t="Main chat" s={["Your request"]} tone="m" />
          <Arrow d="M340 82V104H110V125" /><Arrow d="M340 82V125" /><Arrow d="M340 82V104H570V125" />
          <Box x={20} y={128} w={180} h={64} t="Subagent A" s={["Research"]} />
          <Box x={250} y={128} w={180} h={64} t="Subagent B" s={["Fix the build"]} tone="k" />
          <Box x={480} y={128} w={180} h={64} t="Subagent C" s={["Write the summary"]} />
          <Arrow d="M340 194V214H235V235" /><Arrow d="M340 194V214H445V235" />
          <Box x={145} y={238} w={180} h={64} t="Subagent B1" s={["Run the tests"]} />
          <Box x={355} y={238} w={180} h={64} t="Subagent B2" s={["Check the docs"]} />
          <Label x={340} y={328} mid>Each subagent reports back only to the agent that started it.</Label>
        </Diagram>
        <p>By default, delegation is flat: subagents can&apos;t start their own. Set <code>delegation.max_spawn_depth</code> to 2 to let them, as in the picture. One call can run up to 10 subagents at the same time by default (<code>delegation.max_concurrent_children</code>). Every extra level multiplies the cost.</p>
      </Sec>
      <Sec page={P} id="when-to-delegate">
        <p>The agent decides how to run each piece of work. These are the usual choices:</p>
        <Table label="Choosing how to run work" head={["Choice", "Best for", "What happens"]} rows={[
          ["In the chat", "A short task, or one where each step depends on the last", "The main agent does the work in the current turn."],
          ["Background command", "One long command, such as a build or test run", "The command keeps running while the agent does other work, and the agent is told when it ends."],
          ["Subagents", "Separate tasks that need their own context, or that would flood the main chat", "Each subagent runs its own agent loop and returns a summary."],
        ]} min={600} />
      </Sec>
      <Sec page={P} id="tiers">
        <p>A subagent uses the main chat&apos;s model and credentials unless you give subagents their own. Set <code>delegation.model</code> and <code>delegation.provider</code>, or use the subagent settings in the desktop app, to run them on a cheaper model.</p>
        <ul>
          <li><strong>Inherit</strong> (the default) uses the main chat&apos;s model.</li>
          <li><strong>Custom model</strong> uses another model with the same credentials.</li>
          <li><strong>Another provider</strong> sends subagents to a different provider or endpoint.</li>
        </ul>
        <p>On Vixi Cloud, you can choose between the models in your plan. A change applies to subagents started after it, never to one already running.</p>
      </Sec>
      <Sec page={P} id="coordination">
        <p>Subagents don&apos;t share a board or message each other. The main chat splits the work, gives each subagent everything it needs and combines what comes back. While they run, it can follow and steer them with these actions and options of <code>delegate_task</code>:</p>
        <Table label="Ways to work with subagents" head={["Action or option", "Use"]} rows={[
          [c("list"), "List this chat's running subagents and their status"],
          [c("steer"), "Send a running subagent a course correction without stopping it"],
          [c("stop"), "Stop one subagent"],
          [c("continue"), "Give a finished subagent a follow-up, with its history"],
          [c("output_schema"), "Ask for the answer in a fixed JSON shape, checked when it returns"],
          [c("images"), "Pass up to 8 images the subagent needs to see"],
          [c("/agents"), "Open the live list of subagents in the terminal app"],
          [c("/review"), "Start a subagent that reviews recent work"],
        ]} />
      </Sec>
      <Sec page={P} id="delivery">
        <p>Subagents the main chat starts run in the background. Vixi gets a handle right away and keeps talking to you, and the result arrives later as a new message. A subagent that starts its own workers waits for them, so it can combine their results.</p>
        <Diagram id="time-svg" title="When a background result arrives" h={262}
          desc="The main chat starts a subagent and keeps working. When the subagent finishes, its result arrives as a new message between turns.">
          <Label x={20} y={58}>Main chat</Label>
          <Box x={110} y={24} w={130} h={56} t="Start subagent" tone="m" />
          <Box x={258} y={24} w={130} h={56} t="Other work" />
          <Box x={406} y={24} w={120} h={56} t="Turn ends" />
          <Box x={544} y={24} w={116} h={56} t="Continue" tone="m" />
          <Label x={20} y={160}>Subagent</Label>
          <Arrow d="M175 82V123" />
          <Box x={110} y={126} w={356} h={56} t="Work in its own context" tone="k" />
          <Arrow d="M468 154H535V83" />
          <Label x={545} y={130}>Result</Label>
          <Label x={340} y={232} mid>Results arrive between turns, as a new message.</Label>
        </Diagram>
        <p>A finished result is saved before it is delivered, so a restart doesn&apos;t lose it. A batch of subagents returns one combined message by default, once all of them have finished. Results are added at the end of the chat, so earlier messages stay the same.</p>
      </Sec>
      <Sec page={P} id="control">
        <ul>
          <li><strong>Steer</strong> a subagent with new instructions while it works. If it finishes before it reads them, the result says so.</li>
          <li><strong>Stop</strong> one subagent from the Subagents panel in the desktop app, or all of a chat&apos;s subagents with <code>/stop</code>. The Stop button for the turn doesn&apos;t stop subagents running in the background.</li>
          <li><strong>Watch</strong> live progress above the message box in the desktop app: each subagent&apos;s task, time and latest activity.</li>
          <li><strong>Limit</strong> a subagent by turns (<code>delegation.max_iterations</code>) or with an optional inactivity timeout. There is no time limit by default, but a subagent that makes no progress for a long time is stopped.</li>
          <li><strong>Approve</strong> a subagent&apos;s risky command in the chat that started it, like any other approval.</li>
        </ul>
        <p>Subagents can&apos;t ask you questions, save memory, send messages or schedule jobs; only the main chat can. See <Link href="/docs/user-guide/features/delegation">Subagent delegation</Link> for every setting.</p>
      </Sec>
      <Sec page={P} id="checking">
        <p>A subagent&apos;s final answer is a summary of what it did, what it found, the files it changed and any problems. Each result has a status, such as completed, failed or interrupted. With an output schema, the answer is checked against it, and the subagent gets one chance to fix it.</p>
        <p>The main agent sees only that summary, not all of the subagent&apos;s work. Each subagent also writes a live transcript you can read if you need to check.</p>
        <Note title="Subagents can be wrong"><p>A summary is the subagent&apos;s own account, and it doesn&apos;t prove that the work is correct. Check important results yourself.</p></Note>
      </Sec>
    </DocPage>
  );
}
