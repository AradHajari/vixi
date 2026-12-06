import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("compaction");
const P = "compaction" as const;

export default function Compaction() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="context-window">
        <p>A model can read a limited number of tokens at once. This limit is its context window. The context meter shows how full the window is. Click it, or type <code>/context</code>, to see what fills it: the system prompt, tool definitions, skills, memory and the conversation itself.</p>
        <Diagram id="ctx-svg" title="Parts of the context" h={176}
          caption="Example only. The parts are not drawn to scale and change with each chat."
          desc="A bar is split into system and tools, messages, images and free space. A marker shows where Vixi starts to summarize, at half the window by default.">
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
        <p>By default, Vixi summarizes a chat when it reaches <strong>half of the model&apos;s context window</strong>. You can change the share with <code>compression.threshold</code>, or set a limit in tokens with <code>compression.threshold_tokens</code>; Vixi uses whichever comes first. Type <code>/compress</code> to summarize now, or <code>/compress here 3</code> to keep the last 3 exchanges word for word.</p>
        <p>If a chat still grows past 85% of the window between turns, for example a messaging chat left running overnight, a safety net summarizes it before the next reply.</p>
      </Sec>
      <Sec page={P} id="process">
        <Diagram id="life-svg" title="How Vixi summarizes a chat" h={304}
          desc="As the chat grows, old tool output is cleared first. At the limit, a separate model call summarizes the middle of the chat, and Vixi keeps the start and the most recent messages. The chat continues, and the next summary updates this one.">
          <Box x={20} y={30} w={180} h={76} t="1. Chat grows" s={["New messages and tools"]} />
          <Arrow d="M202 68H247" />
          <Box x={250} y={30} w={180} h={76} t="2. Clear old output" s={["Old tool results"]} tone="k" />
          <Arrow d="M432 68H477" />
          <Box x={480} y={30} w={180} h={76} t="3. Reach the limit" s={["Summarize the middle"]} tone="k" />
          <Arrow d="M570 108V173" />
          <Box x={480} y={176} w={180} h={76} t="4. New context" s={["Summary, recent turns"]} tone="m" />
          <Arrow d="M478 214H433" />
          <Box x={250} y={176} w={180} h={76} t="5. Continue" s={["Same chat"]} />
          <Arrow d="M248 214H110V109" />
          <Label x={340} y={284} mid>At the next limit, Vixi updates the summary instead of starting over.</Label>
        </Diagram>
        <p>Clearing old tool results needs no model call. The summary itself is written by a separate model call: your main model, unless you set another in <code>auxiliary.compression</code>. That model needs a context window at least as large as the main one. You can also have Vixi prepare the next summary in the background (<code>compression.prepare_ahead</code>), which shortens the wait at the limit.</p>
      </Sec>
      <Sec page={P} id="kept">
        <ul>
          <li><strong>Recent messages</strong> stay as they were written, up to a share of the window.</li>
          <li><strong>The start of the chat</strong>: the first exchange is kept as it was.</li>
          <li><strong>A structured summary</strong> of the middle: your goal, constraints and preferences, what is done and in progress, key decisions, relevant files, next steps, and specific values such as error messages.</li>
          <li><strong>Skills</strong> that were loaded are named in the summary, and Vixi is told to load them again before relying on them.</li>
          <li><strong>The full history</strong> stays in your Vixi, so <code>session_search</code> can find details the summary left out.</li>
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
          <li>During a chat, the system prompt stays the same. Memory saved mid-chat waits for the next chat, and new skills are announced in a short note instead.</li>
          <li>A subagent&apos;s result is added at the end of the chat and doesn&apos;t change later.</li>
          <li>For Claude models, through Anthropic, OpenRouter and other routes that support cache markers, Vixi marks the system prompt and the last three messages for caching. A chat starts on the 5-minute cache and moves to the 1-hour cache once you pause for longer than that.</li>
          <li>Other providers, such as OpenAI and Gemini, cache automatically, so Vixi doesn&apos;t set cache times for them.</li>
        </ul>
        <p>Summarizing still changes the message history, so later parts of the request need to be cached again. The provider decides what it caches. The desktop app&apos;s status bar can show the cache hit rate for your own chats. The reference docs cover the details under Context compression and caching.</p>
      </Sec>
      <Sec page={P} id="costs">
        <Table label="Values in the context meter" head={["Value", "Meaning"]} rows={[
          ["Used", "Tokens in the current context, from the provider's own count when it has one, otherwise an estimate"],
          ["Window", "The model's context window"],
          ["Threshold", "When Vixi will summarize the chat"],
          ["Breakdown", "System prompt, tool definitions, skills, memory, MCP servers and the conversation"],
          ["/usage", "Tokens and estimated cost for the chat, and your provider's remaining quota when it reports one"],
          ["Subagents", "Each has its own context, so their tokens don't fill the main chat's window"],
        ]} />
      </Sec>
    </DocPage>
  );
}
