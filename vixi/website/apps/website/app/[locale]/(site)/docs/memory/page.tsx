import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("memory");
const P = "memory" as const;

export default function Memory() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="memory-tree">
        <p>Vixi stores memory as a tree of Markdown files on your private volume. Each topic is a file, and each fact in it has an ID that stays the same.</p>
        <Diagram id="mem-svg" title="The memory tree" h={296}
          desc="The memory tree has about, preferences, people, projects and learning. People, projects and learning contain a file for each name.">
          <Box x={250} y={16} w={180} h={56} t="Your memory" tone="m" />
          {[["about", "Facts about you"], ["preferences", "How you like it"], ["people", "One file each"], ["projects", "One file each"], ["learning", "One file each"]].map(([t, s], i) => (
            <g key={t}><Arrow d={`M340 74V94H${72 + i * 134}V113`} /><Box x={10 + i * 134} y={116} w={124} h={64} t={t!} s={[s!]} tone={i > 1 ? "k" : ""} /></g>
          ))}
          {[["people/sam", 2], ["projects/garden", 3], ["learning/spanish", 4]].map(([t, i]) => (
            <g key={t}><Arrow d={`M${72 + Number(i) * 134} 182V221`} /><Box x={10 + Number(i) * 134} y={224} w={124} h={52} t={String(t)} /></g>
          ))}
        </Diagram>
        <p>The agent uses one tool, <code>memory_tree</code>. It can remember, read, search, update, forget, move, merge and describe. You can view and edit the same memory in the app.</p>
      </Sec>
      <Sec page={P} id="writing">
        <p>Facts are saved in two ways:</p>
        <ul>
          <li>The agent can save a fact while it works on your request.</li>
          <li>After a turn, a background writer can save useful facts it missed. The writer is off for school accounts, and when Vixi can&apos;t confirm an account&apos;s safety settings.</li>
        </ul>
        <p>Memory refuses passwords and other secrets it recognizes. It also refuses text it recognizes as an attempt to give the assistant instructions. Automatic checks can make mistakes, so review your memory from time to time. Some rules for sorting facts about people work best in English.</p>
      </Sec>
      <Sec page={P} id="sensitivity">
        <Table label="Sensitivity levels" head={["Level", "Where the fact can appear"]} rows={[
          ["Normal", "The profile or recalled facts, when useful"],
          ["Personal", "Saved with a personal label, and needs stronger evidence of regular use before it moves to long-term memory"],
          ["Sensitive", "Only in recalled facts, when your request is about it. Never in the general profile or shared chats."],
        ]} />
        <p>Vixi also checks the wording of each fact. The model can&apos;t give a fact a lower level than that check does.</p>
      </Sec>
      <Sec page={P} id="recall">
        <p>Two steps bring memory into a turn. First, Vixi adds a short outline and a few matching facts. If the agent needs more, it can search.</p>
        <Diagram id="recall-svg" title="Memory recall and search" h={300}
          desc="Your message goes through word and meaning matching to choose a few facts for the turn. If the agent needs more, memory_tree search looks through saved facts and your past messages, and session_search looks through past chats.">
          <Label x={20} y={26}>1. Before the reply</Label>
          <Box x={20} y={40} w={180} h={72} t="Your message" />
          <Arrow d="M202 76H247" />
          <Box x={250} y={40} w={180} h={72} t="Match facts" s={["By word and meaning"]} tone="k" />
          <Arrow d="M432 76H477" />
          <Box x={480} y={40} w={180} h={72} t="Add to the turn" s={["Outline and top facts"]} tone="m" />
          <Label x={20} y={168}>2. If the agent needs more</Label>
          <Box x={20} y={184} w={300} h={88} t="memory_tree search" s={["Saved facts and", "your past messages"]} tone="k" />
          <Box x={360} y={184} w={300} h={88} t="session_search" s={["Full-text search of past chats", "Not available in shared chats"]} />
        </Diagram>
        <p>Vixi combines word matching with embeddings, which compare meaning. Embeddings need the model proxy and an embedding model. Without them, search still matches words.</p>
        <p><code>memory_tree search</code> can return your own past messages word for word. <code>session_search</code> uses SQLite FTS5 to search past chats. The agent is told to check the current chat first, then memory, then other chats.</p>
        <p>On the memory benchmarks, giving the model the full history scored higher than Vixi&apos;s memory. See <Link href="/docs/benchmarks#memory-results">the results</Link>.</p>
      </Sec>
      <Sec page={P} id="expiry">
        <p>A fact can have an <code>until</code> date. It stays in memory for 7 days after that date, then moves to the archive. It isn&apos;t deleted at that point.</p>
        <Table label="When facts move to the archive" head={["Kind of fact", "When it moves"]} rows={[
          ["Has an until date", "7 days after the date"],
          ["Short-term, no date", "After 14 days"],
          ["About one event", "After 90 days"],
          ["Project with no activity", "After 120 days"],
        ]} />
        <p>Archived facts are kept for 365 days. A value that was replaced by a newer one is kept for 90 days.</p>
      </Sec>
      <Sec page={P} id="forget">
        <p>You can edit or remove a fact in the app, or ask Vixi to change it. When you forget a fact, it is removed from the memory tree, its search data and the archive.</p>
        <Note title="Forgetting a fact doesn't delete the chat"><p>The original chat, logs and backups can still contain what you said. Delete those separately. On a self-hosted server, you decide how long to keep logs and backups.</p></Note>
        <p>Once you have 15 facts, Vixi offers a memory review about every 90 days. Nothing changes until you select <strong>Apply</strong>.</p>
      </Sec>
    </DocPage>
  );
}
