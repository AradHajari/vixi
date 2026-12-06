import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("compaction");
const P = "compaction" as const;

export default function Compaction() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="context-window">
        <p>A model can read a limited number of tokens at once. This limit is its context window. The context meter shows how much is used, the size of the window and when Vixi will summarize. It also estimates three parts of the total:</p>
        <Diagram id="ctx-svg" title="Parts of the context" h={176}
          caption="Example only. The parts are not drawn to scale and change with each chat."
          desc="A bar is split into system and tools, messages, images and free space. A marker shows where Vixi starts to summarize.">
          <Box x={20} y={52} w={150} h={60} t="System, tools" tone="m" />
          <Box x={172} y={52} w={250} h={60} t="Messages" tone="k" />
          <Box x={424} y={52} w={80} h={60} t="Images" />
          <Box x={506} y={52} w={154} h={60} t="Free" tone="" />
          <Arrow d="M580 34V50" />
          <Label x={580} y={26} mid>Summary starts here</Label>
          <Label x={20} y={146}>Files and tool results count when they are part of the messages sent to the model.</Label>
        </Diagram>
      </Sec>
      <Sec page={P} id="limit">
        <p>By default, Vixi summarizes a chat at <strong>250K tokens</strong>. You can choose 150K, 250K, 400K, 500K or 750K, or set a custom limit between 100K and 800K. You can also set a limit for one chat. If the model&apos;s window is smaller than your limit, Vixi summarizes earlier.</p>
        <p>Once a chat reaches 120K tokens, Vixi can also shorten old tool results. It considers results over 8,000 characters, and only does this if it can free at least 10K tokens.</p>
      </Sec>
      <Sec page={P} id="process">
        <Diagram id="life-svg" title="How Vixi summarizes a chat" h={304}
          desc="As the chat grows, a summary is prepared in the background. At the limit, Vixi replaces older messages with the summary and keeps recent messages. The chat continues, and the older messages stay visible to the person.">
          <Box x={20} y={30} w={180} h={76} t="1. Chat grows" s={["New messages and tools"]} />
          <Arrow d="M202 68H247" />
          <Box x={250} y={30} w={180} h={76} t="2. Prepare" s={["Summary in background"]} tone="k" />
          <Arrow d="M432 68H477" />
          <Box x={480} y={30} w={180} h={76} t="3. Reach the limit" s={["Switch to the summary"]} tone="k" />
          <Arrow d="M570 108V173" />
          <Box x={480} y={176} w={180} h={76} t="4. New context" s={["Summary, recent turns"]} tone="m" />
          <Arrow d="M478 214H433" />
          <Box x={250} y={176} w={180} h={76} t="5. Continue" s={["Same chat"]} />
          <Arrow d="M248 214H110V109" />
          <Label x={340} y={284} mid>You can still scroll up to see the older messages.</Label>
        </Diagram>
        <p>Preparing the summary in the background can shorten the wait at the limit. If it isn&apos;t ready in time, the app shows that Vixi is compacting the chat.</p>
      </Sec>
      <Sec page={P} id="kept">
        <ul>
          <li><strong>Recent messages</strong> stay as they were written. At least the latest 12 are protected.</li>
          <li><strong>Active checklists and live work</strong> (<code>todo_list</code> and running background helpers) are pinned verbatim across compaction.</li>
          <li><strong>Important quotes and anchors</strong> (commits, file paths, URLs, IDs) carry over from one summary to the next.</li>
          <li><strong>Canonical tool output</strong> is restored in full (without re-inlining images) when Vixi writes the summary, and omitted details can be looked up later with <code>session_search</code>.</li>
          <li><strong>Your chat history</strong> stays above a divider in the app.</li>
        </ul>
        <Note title="Some detail can be lost"><p>A summary is shorter than the chat it replaces. The model may miss something that was only in older messages. For important work, keep the source file or ask Vixi to check the original.</p></Note>
      </Sec>
      <Sec page={P} id="prompt-cache">
        <p>Many model providers charge less, or respond faster, when the beginning of a request hasn&apos;t changed. This is called prompt caching. Vixi helps in these ways:</p>
        <Diagram id="cache-svg" title="What stays the same for prompt caching" h={214}
          desc="Before and after a summary, the system prompt stays the same unless its inputs or tools change. The older messages are replaced by a summary, and new messages are added at the end.">
          <Label x={20} y={30}>Before</Label>
          <Box x={90} y={10} w={180} h={64} t="System prompt" tone="m" />
          <Box x={274} y={10} w={230} h={64} t="Older messages" />
          <Box x={508} y={10} w={152} h={64} t="Recent" />
          <Arrow d="M180 78V129" /><Label x={192} y={108}>Same text</Label>
          <Arrow d="M389 78V129" /><Label x={401} y={108}>Summarized</Label>
          <Arrow d="M584 78V129" /><Label x={596} y={108}>Kept</Label>
          <Label x={20} y={152}>After</Label>
          <Box x={90} y={132} w={180} h={64} t="System prompt" tone="m" />
          <Box x={274} y={132} w={230} h={64} t="Summary" tone="k" />
          <Box x={508} y={132} w={152} h={64} t="Recent" />
        </Diagram>
        <ul>
          <li>After a summary, the system prompt stays exactly the same unless its content or the tools changed.</li>
          <li>A helper&apos;s result is added at the end of the chat and doesn&apos;t change later.</li>
          <li>For Anthropic models that support cache markers, the fixed beginning can be cached for 1 hour and recent messages for 5 minutes.</li>
          <li>Current Gemini models use the provider&apos;s automatic caching, so Vixi doesn&apos;t set these times. It keeps Gemini&apos;s thought signatures when it sends tool calls back.</li>
        </ul>
        <p>Summarizing still changes the message history, so later parts of the request may need to be cached again. The provider decides what it caches. We don&apos;t publish a cache hit rate because we don&apos;t have a verified figure for the current setup.</p>
      </Sec>
      <Sec page={P} id="costs">
        <Table label="Values in the context meter" head={["Value", "Meaning"]} rows={[
          ["Used", "Tokens in the current context. The meter says whether this is exact or an estimate."],
          ["Window", "The model's context window"],
          ["Summary limit", "When Vixi will summarize the chat"],
          ["Last call", "New, cache-read, cache-write and output tokens, plus the cost"],
          ["Totals", "Usage and cost for the chat, and how many times it was summarized"],
          ["Helpers", "Helper spending, shown separately. Helper tokens don't fill the main chat's window."],
        ]} />
      </Sec>
    </DocPage>
  );
}
