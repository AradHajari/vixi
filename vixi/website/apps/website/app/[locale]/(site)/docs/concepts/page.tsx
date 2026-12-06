import type { ReactNode } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Sec, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("concepts");
const P = "concepts" as const;

/** A glossary entry: the term, its meaning, and the page that covers it. */
function Term({ name, href, children }: { name: string; href?: string; children: ReactNode }) {
  return (
    <div className="my-5">
      <p className="!mb-1 font-semibold text-ink">{name}</p>
      <p className="!mt-0">{children}{href && <> <Link href={href}>Read more</Link>.</>}</p>
    </div>
  );
}

export default function Concepts() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="turn">
        <p>Everything in Vixi happens in a <strong>chat</strong>. Each message you send starts a <strong>turn</strong>: Vixi reads what you asked, decides on the next step, uses a tool, looks at the result and repeats until the task is done or it needs you.</p>
        <Diagram id="turn-svg" title="One turn" h={250}
          desc="You send a message. Vixi plans the next step and uses a tool, asking first if the step is risky. It reads the result and plans again until the task is done, then replies or asks you.">
          <Box x={20} y={30} w={150} h={64} t="You ask" s={["A message"]} />
          <Arrow d="M172 62H217" />
          <Box x={220} y={30} w={170} h={64} t="Vixi plans" s={["Picks the next step"]} tone="m" />
          <Arrow d="M392 62H437" />
          <Box x={440} y={30} w={220} h={64} t="Uses a tool" s={["Asks first if it is risky"]} tone="k" />
          <Arrow d="M550 96V157" />
          <Box x={440} y={160} w={220} h={64} t="Reads the result" s={["Not done? Plan again"]} />
          <Arrow d="M438 192H330V97" />
          <Arrow d="M260 96V192H173" />
          <Box x={20} y={160} w={150} h={64} t="Vixi replies" s={["Or asks you"]} />
        </Diagram>
        <p>You can type while a turn runs to steer it, or stop it. See <Link href="/docs/chat">Chat and steering</Link>.</p>
      </Sec>

      <Sec page={P} id="your-vixi">
        <Term name="Your Vixi" href="/docs/architecture#workspace">Your own copy of the agent, with its own files, browser, memory and settings. It runs in one place: Vixi Cloud, your computer or your own server. On Vixi Cloud it is a private instance only your account can sign in to. When it has been idle for a while it sleeps, and it wakes in seconds when you send a message.</Term>
        <Term name="Apps" href="/docs/multi-device">The desktop, phone and web apps you sign in on, and chat apps like Telegram or Slack you connect. They are windows onto the same Vixi, so they all show the same chats and memory.</Term>
        <Term name="Browser" href="/docs/research">A real browser that runs next to your Vixi. It has none of your sign-ins unless you save one.</Term>
        <Term name="Your browser" href="/docs/your-browser">The Chrome you already use, which Vixi can drive when you allow it. Vixi works in your tabs, where you are signed in.</Term>
        <Term name="Your computer" href="/docs/computers">The Mac, Windows or Linux computer the desktop app runs Vixi on. With your permission, Vixi can use its files, terminal and apps.</Term>
      </Sec>

      <Sec page={P} id="doing">
        <Term name="Tools and steps">The actions Vixi can take, such as searching the web, opening a page, writing a file or sending an email. Each one shows in the chat as a step you can open to see what happened.</Term>
        <Term name="Helpers" href="/docs/delegation">Extra agents Vixi starts to work on parts of a large task at the same time. Each works on its own and reports back to Vixi.</Term>
        <Term name="Skills" href="/docs/skills">Short, written know-how for a kind of task, such as reviewing a pull request or working in Google Workspace. Vixi opens the right skill when a task needs it, and can write new ones as it learns.</Term>
        <Term name="Automations" href="/docs/automations">Tasks that run later or on a schedule, such as a morning summary or a weekly report. Vixi sends you the result.</Term>
        <Term name="Files" href="/docs/files">Documents, spreadsheets, slides, PDFs and other files Vixi reads or makes. They live with your Vixi, and the desktop app has a file browser for them.</Term>
      </Sec>

      <Sec page={P} id="knowing">
        <Term name="Memory" href="/docs/memory">Facts Vixi keeps about you across chats: who you are, your preferences, projects and routines. You can read, change and delete them in Settings, or ask Vixi in chat to forget something.</Term>
        <Term name="Context" href="/docs/compaction">What the model can see in one turn. In a long chat, Vixi summarizes older messages so the chat can keep going.</Term>
        <Term name="Connections" href="/docs/integrations">Accounts, chat apps and MCP servers you link so Vixi can work in them, such as Gmail, Telegram or GitHub. Their keys and tokens stay in your Vixi&apos;s settings, not in your chats.</Term>
        <Term name="Vault" href="/docs/connections#vault">An encrypted store for website logins, cards and addresses. When Vixi reaches a sign-in page it has no login for, it asks you in a masked form, and the model never sees the password.</Term>
      </Sec>

      <Sec page={P} id="control">
        <Term name="Approval prompt" href="/docs/connections#approval-modes">A prompt in the chat, or a notification on your phone, that asks you before a risky step, such as deleting files. It shows the exact command.</Term>
        <Term name="Approval mode">How often Vixi asks: <strong>Manual</strong>, <strong>Smart</strong> or <strong>Off</strong>. Smart is the default. Set it in Settings.</Term>
        <Term name="Card approval" href="/docs/user-guide/features/credential-vault">Every time Vixi would fill in a card you saved, it asks you first, in every mode. Scheduled and unattended runs can&apos;t fill a card.</Term>
        <Term name="Steps">Every tool call Vixi makes shows in the chat as a step, so you can see what it did and why.</Term>
      </Sec>
    </DocPage>
  );
}
