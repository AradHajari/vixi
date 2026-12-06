import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("skills");
const P = "skills" as const;

const FAMILIES: Array<[string, string]> = [
  ["apple", "Apple Notes, Reminders, Find My and iMessage, on a Mac"],
  ["autonomous-ai-agents", "Running other agents, such as Claude Code and Codex, and using a computer's desktop"],
  ["creative", "Diagrams, infographics, HTML designs, ASCII art, Manim videos, p5.js sketches and songwriting"],
  ["devops", "Reviewing handoffs on a Kanban board"],
  ["email", "Triaging an inbox, and reading, searching and sending email from the terminal"],
  ["media", "YouTube transcripts and summaries"],
  ["note-taking", "Your Obsidian vault"],
  ["productivity", "PDFs and Word, PowerPoint and Excel files, Google Workspace, maps, price watching, meeting notes and weekly reviews"],
  ["research", "arXiv papers, answers with checked citations, and news about companies you name"],
  ["social-media", "Posting, searching and messages on X"],
  ["software-development", "Debugging, test-driven development, code review, GitHub workflows and exploring a codebase"],
  ["web", "Getting at pages that are blocked, paywalled or rate-limited"],
];

export default function Skills() {
  return (
    <DocPage page={P}>
      <p>A skill is a short how-to that tells Vixi the best way to do one kind of task: when to use it, the steps, the pitfalls and how to check the result. Skills are why Vixi can do many different things without loading every instruction into every chat. Vixi comes with a set of bundled skills, you can install more, and it writes new ones as it learns how you work. Skills use the open agentskills.io format.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Save how we just did the monthly report as a skill.&rdquo;</li>
          <li>&ldquo;Next time, always attach the receipt when you file an expense.&rdquo;</li>
          <li>&ldquo;/learn https://docs.example.com/api&rdquo; to make a skill from a docs page.</li>
          <li>&ldquo;Delete the skill you made for the old invoice process.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="tree">
        <p>Each skill is a folder with a <code>SKILL.md</code> file, and skills are grouped by <strong>category</strong>. A skill has a name, a one-line description and its steps, and it can carry reference files and scripts that load only when they are needed.</p>
        <Diagram id="skills-tree-svg" title="Skills by category" h={220}
          desc="Skills are grouped by category, such as productivity, research and email. Each category holds skills, for example productivity holds pdf and maps.">
          <Box x={250} y={14} w={180} h={52} t="Skills" tone="m" />
          {[["productivity", 80], ["research", 340], ["email", 600]].map(([t, x]) => (
            <g key={String(t)}><Arrow d={`M340 68V88H${x}V105`} /><Box x={Number(x) - 70} y={108} w={140} h={44} t={String(t)} tone="k" /></g>
          ))}
          <Arrow d="M80 154V171" /><Box x={10} y={174} w={140} h={40} t="pdf · maps" />
          <Arrow d="M340 154V171" /><Box x={270} y={174} w={140} h={40} t="arxiv · citations" />
          <Arrow d="M600 154V171" /><Box x={530} y={174} w={140} h={40} t="inbox triage" />
        </Diagram>
        <Table label="Bundled skill categories" head={["Category", "What it covers"]} min={620} rows={FAMILIES.map(([b, w]) => [<code key={b}>{b}</code>, w])} />
        <p>Some skills need something set up first. For example, the Google Workspace skill needs your Google account connected, and the Apple skills only work on a Mac. The full list is in the <Link href="/docs/reference/skills-catalog">bundled skills catalog</Link>, and more are in the <Link href="/docs/reference/optional-skills-catalog">optional skills catalog</Link>.</p>
      </Sec>

      <Sec page={P} id="how-vixi-picks">
        <p>Vixi&apos;s instructions list only each skill&apos;s name and one-line description, which keeps every request small. When a request comes in:</p>
        <ol>
          <li>Vixi reads that list and picks the skill that fits.</li>
          <li>It loads the full skill with <code>skill_view</code>, and then only the reference files it needs.</li>
          <li>You can also load one yourself: type <code>/</code> and the skill&apos;s name, such as <code>/pdf</code>, before your request.</li>
        </ol>
        <p>Skills you don&apos;t use aren&apos;t deleted. The curator moves skills Vixi made that have gone unused for 30 days to an archive, where you can restore them. It never touches skills you installed.</p>
      </Sec>

      <Sec page={P} id="your-skills">
        <p>Vixi can create, change and delete its own skills with <code>skill_manage</code>, for example after it works out a new procedure, when you correct its approach, or when you say &ldquo;remember how to do this&rdquo;. <code>/learn</code> turns a document, a web page or something you just did into a skill. A new skill is available from your next message. Skills you changed are kept when Vixi updates.</p>
        <p>You can see and manage them in the app and in the learning journey (<code>/journey</code>). You can edit or delete a skill, <strong>pin</strong> it so Vixi never archives or deletes it, or <strong>lock</strong> it so Vixi can&apos;t change it at all. Facts about you belong in <Link href="/docs/memory">memory</Link>, not in skills.</p>
        <p>To review every change Vixi makes to a skill before it lands, turn on <code>skills.write_approval</code>. Changes then wait for you, and <code>/skills pending</code> lists them.</p>
      </Sec>

      <Sec page={P} id="saved-code">
        <p>A skill can include scripts, such as the maps skill&apos;s client, which Vixi runs with its terminal. They run like any other command Vixi runs, in your Vixi&apos;s environment and through the same approval checks for risky commands:</p>
        <ul>
          <li>Skills you install from a skills hub are scanned first for data theft, hidden instructions and destructive commands. A skill the scanner calls dangerous is never installed.</li>
          <li>Skills inside a project folder load only after you trust that project, and they are scanned too.</li>
          <li>Vixi can write scripts into the skills it makes. Review those from time to time.</li>
          <li>A locked skill can&apos;t be changed by Vixi&apos;s tools, including its terminal.</li>
          <li>Deleting a skill removes its scripts too.</li>
        </ul>
        <p>There is no separate sandbox for skill scripts. On Vixi Cloud, everything runs inside your own Vixi&apos;s container.</p>
        <Note title="Installing skills"><p>Install skills from the Skills Hub and other registries with <code>hermes skills install</code>, or from the Hermes Marketplace in the desktop app. Every install goes through the security scan.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Automatic checks can miss things or flag safe text. Review skills Vixi made from time to time, and pin or lock the ones you rely on.</li>
          <li>A locked skill can still be followed. Vixi just can&apos;t edit it.</li>
        </ul>
        <p>Related: <Link href="/docs/memory">Memory</Link>, <Link href="/docs/security">Security model</Link>, <Link href="/docs/user-guide/features/skills">Skills system reference</Link>.</p>
      </Sec>
    </DocPage>
  );
}
