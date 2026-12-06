import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("memory");
const P = "memory" as const;

export default function Memory() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="memory-tree">
        <p>Vixi&apos;s built-in memory is two short Markdown files in your Vixi. <code>MEMORY.md</code> holds Vixi&apos;s own notes: your setup, your projects, conventions and lessons it learned. <code>USER.md</code> holds what it knows about you, such as your name, your preferences and how you like answers.</p>
        <Diagram id="mem-svg" title="What Vixi remembers" h={296}
          desc="Vixi's memory has two files, MEMORY.md and USER.md. Past chats are kept in a separate searchable store, skills hold how-tos, and an optional memory provider can add more.">
          <Box x={250} y={16} w={180} h={56} t="Your memory" tone="m" />
          {[["MEMORY.md", "Vixi's notes"], ["USER.md", "About you"], ["past chats", "Searchable"], ["skills", "How-tos"], ["providers", "Optional"]].map(([t, s], i) => (
            <g key={t}><Arrow d={`M340 74V94H${72 + i * 134}V113`} /><Box x={10 + i * 134} y={116} w={124} h={64} t={t!} s={[s!]} tone={i > 1 ? "k" : ""} /></g>
          ))}
          {[["session_search", 2], ["skill_view", 3], ["Honcho, Mem0…", 4]].map(([t, i]) => (
            <g key={t}><Arrow d={`M${72 + Number(i) * 134} 182V221`} /><Box x={10 + Number(i) * 134} y={224} w={124} h={52} t={String(t)} /></g>
          ))}
        </Diagram>
        <p>The agent uses one tool, <code>memory</code>, to add, change and remove entries. Both files are short on purpose, so they fit in every chat. You can see and edit what Vixi remembers in the app, or ask it in a chat.</p>
      </Sec>
      <Sec page={P} id="writing">
        <p>Facts are saved in two ways:</p>
        <ul>
          <li>Vixi saves a fact while it works, when it learns something worth keeping, when you correct it, or when you ask it to remember.</li>
          <li>After a turn, a background review can save useful facts it missed and improve its skills.</li>
        </ul>
        <p>Memory refuses exact duplicates, and text that looks like an attempt to give the assistant instructions or to send your credentials somewhere. Automatic checks can make mistakes, so review your memory from time to time. To approve every save first, turn on <code>memory.write_approval</code>: saves then wait for you, and <code>/memory pending</code> lists them.</p>
      </Sec>
      <Sec page={P} id="sensitivity">
        <Table label="Where Vixi keeps what it knows" head={["Where", "What it holds and when it is used"]} rows={[
          ["USER.md", "Facts about you. Loaded at the start of every new chat."],
          ["MEMORY.md", "Vixi's notes. Loaded at the start of every new chat."],
          ["Past chats", "Every message. Read only when Vixi searches them."],
        ]} />
        <p>Built-in memory has no sensitivity levels: every entry is loaded into every new chat and sent to your model provider with it. Keep passwords, API keys and anything private out of memory. Memory belongs to one Vixi, and to one profile if you use several.</p>
      </Sec>
      <Sec page={P} id="recall">
        <p>Two steps bring memory into a turn. First, both memory files are added to the start of every new chat. If Vixi needs more, it searches your past chats.</p>
        <Diagram id="recall-svg" title="Memory recall and search" h={300}
          desc="When a chat starts, Vixi loads both memory files into its instructions, and they stay the same for the whole chat. If it needs more, session_search looks through past chats, and an optional memory provider can add its own recall.">
          <Label x={20} y={26}>1. When a chat starts</Label>
          <Box x={20} y={40} w={180} h={72} t="New chat" />
          <Arrow d="M202 76H247" />
          <Box x={250} y={40} w={180} h={72} t="Load memory" s={["MEMORY.md, USER.md"]} tone="k" />
          <Arrow d="M432 76H477" />
          <Box x={480} y={40} w={180} h={72} t="Fixed for the chat" s={["Same for every turn"]} tone="m" />
          <Label x={20} y={168}>2. If the agent needs more</Label>
          <Box x={20} y={184} w={300} h={88} t="Memory provider" s={["Optional plugin, such as", "Honcho or Mem0"]} tone="k" />
          <Box x={360} y={184} w={300} h={88} t="session_search" s={["Full-text search of past chats", "Returns the real messages"]} />
        </Diagram>
        <p>A fact Vixi saves during a chat is written to the file at once, but it reaches Vixi&apos;s instructions from the next chat on. This keeps the start of every request the same, so the provider&apos;s prompt cache keeps working. Start a new chat with <code>/new</code> when you finish a task, so new facts take effect.</p>
        <p><code>session_search</code> uses SQLite full-text search (FTS5) over every chat stored in your Vixi, including chats from messaging apps. It returns the actual messages, not a summary, and can scroll through a chat it finds.</p>
        <p>For memory that recalls by meaning, or that learns more about you over time, add a <Link href="/docs/user-guide/features/memory-providers">memory provider</Link>. It works alongside the built-in files.</p>
      </Sec>
      <Sec page={P} id="expiry">
        <p>Built-in memory has no expiry dates and no archive. An entry stays until Vixi or you change or remove it. Each file has a size limit, so Vixi keeps them current: when a new entry won&apos;t fit, it merges or removes old ones in the same step.</p>
        <Table label="Memory size limits" head={["File", "Size limit"]} rows={[
          ["MEMORY.md", "2,200 characters, about 8 to 15 entries"],
          ["USER.md", "1,375 characters, about 5 to 10 entries"],
        ]} />
        <p>Past chats stay in your Vixi until you delete them. Skills Vixi made and hasn&apos;t used for 30 days move to an archive, where you can restore them. See <Link href="/docs/skills">Skills</Link>.</p>
      </Sec>
      <Sec page={P} id="forget">
        <p>You can edit or remove an entry in the app, or ask Vixi to change or forget it. The learning journey (<code>/journey</code>) shows what Vixi has learned over time, both memory and skills, and lets you edit or delete each one.</p>
        <Note title="Forgetting a fact doesn't delete the chat"><p>The original chat can still contain what you said, and <code>session_search</code> can still find it. Delete the chat separately. Backups can keep an older copy for a while. On your own server, you decide how long to keep backups.</p></Note>
        <p>To turn built-in memory off, set both <code>memory.memory_enabled</code> and <code>memory.user_profile_enabled</code> to false. See <Link href="/docs/user-guide/features/memory">Persistent memory</Link> for every setting.</p>
      </Sec>
    </DocPage>
  );
}
