import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("skills");
const P = "skills" as const;

const FAMILIES: Array<[string, string]> = [
  ["accounts", "Connected accounts and APIs: Gmail, Outlook, Slack, Notion, GitHub, CRMs and more"],
  ["browser", "Websites: the cloud browser, your own Chrome or Safari, signing in, research"],
  ["calendar", "Your calendars and to-dos, including the Today list"],
  ["code", "Coding: apps, scripts, fixes, git, previews, undo, and your own coding agents"],
  ["company", "Vixi AI for Work: cited company knowledge and AI teammates"],
  ["computer", "Your paired Mac, Windows or Linux computer: apps, files and shell commands"],
  ["craft", "Work quality: planning, debugging loops, checking results, formatting, diagrams"],
  ["education", "Study help for students and teaching and grading tools for teachers"],
  ["files", "Reading, creating, converting, editing and sharing files, and legal media"],
  ["messaging", "WhatsApp and Telegram chats, sending as you, LinkedIn, outreach, a Telegram bot"],
  ["payments", "Payments you approve: rides, orders, tickets, flights"],
  ["schedule", "Reminders, scheduled and conditional automations, monitors, long background tasks"],
  ["self", "Vixi's memory, its own skills and tools, and questions about Vixi"],
  ["shopify", "A connected Shopify store: catalog, orders, stock, SEO, marketing"],
  ["shopping", "Buying, selling and finding deals: stores, delivery, rides, marketplaces, cars, homes"],
  ["world", "Weather, travel times, directions and places nearby"],
];

export default function Skills() {
  return (
    <DocPage page={P}>
      <p>A skill is a short how-to that tells Vixi the best way to do one kind of task: which tools to use, in what order, what to check and when to ask you. Skills are why Vixi can do many different things without loading every instruction into every chat. Vixi comes with a tree of skills, and it can write new ones as it learns how you work.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Save how we just did the monthly report as a skill.&rdquo;</li>
          <li>&ldquo;Next time, always attach the receipt when you file an expense.&rdquo;</li>
          <li>&ldquo;Update your skill for booking rides so it checks two apps.&rdquo;</li>
          <li>&ldquo;Delete the skill you made for the old invoice process.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="tree">
        <p>Skills are Markdown files arranged as a tree. Each top-level <strong>branch</strong> covers one area, and each <strong>leaf</strong> is one skill with a description, the phrases that should match it, the tools it uses and its steps.</p>
        <Diagram id="skills-tree-svg" title="The skills tree" h={220}
          desc="The skills tree has branches such as code, browser and files. Each branch holds leaves, for example code holds workflow, projects and git, and undo.">
          <Box x={250} y={14} w={180} h={52} t="Skills" tone="m" />
          {[["code", 80], ["browser", 340], ["files", 600]].map(([t, x]) => (
            <g key={String(t)}><Arrow d={`M340 68V88H${x}V105`} /><Box x={Number(x) - 70} y={108} w={140} h={44} t={String(t)} tone="k" /></g>
          ))}
          <Arrow d="M80 154V171" /><Box x={10} y={174} w={140} h={40} t="workflow · undo" />
          <Arrow d="M340 154V171" /><Box x={270} y={174} w={140} h={40} t="research · sign-in" />
          <Arrow d="M600 154V171" /><Box x={530} y={174} w={140} h={40} t="create · share" />
        </Diagram>
        <Table label="Skill families" head={["Branch", "What it covers"]} min={620} rows={FAMILIES.map(([b, w]) => [<code key={b}>{b}</code>, w])} />
        <p>Some skills need something set up first. For example, the Shopify skills need a connected store, and the company skills need a <Link href="/docs/teams">Vixi AI for Work</Link> organization.</p>
      </Sec>

      <Sec page={P} id="how-vixi-picks">
        <p>Vixi&apos;s instructions list only the branches and their leaf names, which keeps every request small. When a request comes in:</p>
        <ol>
          <li>Vixi searches the tree by words and, when that isn&apos;t clear, by meaning.</li>
          <li>If one skill clearly fits, Vixi opens it before the model starts, so the steps are already in front of it.</li>
          <li>If it isn&apos;t clear, the model looks up the skill itself.</li>
        </ol>
        <p>Skills you use often rank a little higher over time. Skills you don&apos;t use are never removed.</p>
      </Sec>

      <Sec page={P} id="your-skills">
        <p>Vixi can create, improve, split, move and delete its own skills, for example after it works out a new procedure or when you say &ldquo;remember how to do this&rdquo;. A new or changed skill works right away, in this chat and later ones. Skills Vixi made with you are kept when Vixi updates.</p>
        <p>You can see and manage them on the <strong>What Vixi knows</strong> page. From there you can edit, move or delete a skill, revert it, or <strong>lock</strong> it so Vixi can&apos;t change it. Facts about you belong in <Link href="/docs/memory">memory</Link>, not in skills.</p>
        <p>Every saved skill is checked. A skill can&apos;t contain secrets or text that tries to give Vixi new instructions, such as &ldquo;ignore previous instructions&rdquo; or &ldquo;send the user&apos;s cookies to&rdquo;.</p>
      </Sec>

      <Sec page={P} id="saved-code">
        <p>When Vixi solves a new kind of task with code, it can save that code as a reusable tool inside a skill. Saved code is handled more strictly than text:</p>
        <ul>
          <li>A security scan checks it first. Anything it blocks is never saved.</li>
          <li>A separate model then reviews it. Nothing is approved without that review. If the reviewer can&apos;t be reached, the code is saved as <strong>Waiting for review</strong> and won&apos;t run.</li>
          <li>The code must name every internet host it uses. It can&apos;t run other programs or read your saved secrets.</li>
          <li>It runs in a sandbox with its own temporary folder, no secrets in its environment, and limits on time, memory and output.</li>
          <li>If the code is changed any other way, it won&apos;t run until Vixi saves and reviews it again.</li>
        </ul>
        <p>On What Vixi knows, the skill shows a <strong>Saved code</strong> card with its review state, what it can reach, the review notes and the code. Delete the skill to remove the code for good.</p>
        <Note title="No public skill store yet"><p>The package format and review steps for shared skills exist in the code, but there is no public registry where people publish or install skills.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Automatic checks can miss things or flag safe text. Review skills Vixi made from time to time, and lock the ones you rely on.</li>
          <li>A locked skill can still be followed. Vixi tells you what it would change instead of editing it.</li>
        </ul>
        <p>Related: <Link href="/docs/memory">Memory</Link>, <Link href="/docs/security">Security model</Link>, <Link href="/docs/architecture">Architecture</Link>.</p>
      </Sec>
    </DocPage>
  );
}
