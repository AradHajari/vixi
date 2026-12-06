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
        <Term name="Your Vixi (workspace)" href="/docs/architecture#workspace">Your own copy of the agent, running in a private, isolated workspace with its own files, browser, memory and settings. Nobody else&apos;s chats run in it. When it has been idle for a while it sleeps, and it wakes in seconds when you come back.</Term>
        <Term name="Devices" href="/docs/multi-device">Every phone, computer and browser you sign in on. They all show the same chats and memory. You can sign any of them out under <strong>Devices</strong>.</Term>
        <Term name="Cloud browser" href="/docs/research">A browser that runs in your workspace. It has none of your sign-ins unless you save one, and you can watch it or take over.</Term>
        <Term name="Your browser" href="/docs/your-browser">The browser you already use, added with the Vixi AI extension. Vixi can work in your tabs, where you are signed in.</Term>
        <Term name="Paired computer" href="/docs/computers">A Mac, Windows or Linux computer running the Vixi AI app or the command-line connector. Vixi can use its files, terminal and apps within the limits you set.</Term>
      </Sec>

      <Sec page={P} id="doing">
        <Term name="Tools and steps">The actions Vixi can take, such as searching the web, opening a page, writing a file or sending an email. Each one shows in the chat as a step you can open to see what happened.</Term>
        <Term name="Helpers" href="/docs/delegation">Extra agents Vixi starts to work on parts of a large task at the same time. They share a board, report back, and you can steer or stop them.</Term>
        <Term name="Skills" href="/docs/skills">Short, written know-how for a kind of task, such as booking a flight or fixing a failing test. Vixi opens the right skill when a task needs it.</Term>
        <Term name="Automations" href="/docs/automations">Tasks that run later, on a schedule or when a condition is met, such as a morning summary or a price watch.</Term>
        <Term name="Files" href="/docs/files">Documents, spreadsheets, slides, PDFs and other files Vixi reads or makes. They live in your workspace and show under <strong>Files</strong>.</Term>
      </Sec>

      <Sec page={P} id="knowing">
        <Term name="Memory" href="/docs/memory">Facts Vixi keeps about you across chats: people, preferences, projects and routines. You can read, change and delete them under <strong>What Vixi knows</strong>.</Term>
        <Term name="Context" href="/docs/compaction">What the model can see in one turn. In a long chat, Vixi summarizes older messages so the chat can keep going.</Term>
        <Term name="Connections" href="/docs/integrations">Accounts and sites you link so Vixi can work in them, such as Gmail, Slack or GitHub. Each connection shows what Vixi may do there.</Term>
        <Term name="Vault and secure requests" href="/docs/connections#vault">An encrypted store for passwords and keys. When Vixi needs one, it asks with a secure form instead of in the chat, and the model never sees the value.</Term>
      </Sec>

      <Sec page={P} id="control">
        <Term name="Approval card" href="/docs/connections#approval-modes">A card in the chat that asks you before a risky step, such as deleting files or sending a message as you. It shows exactly what will happen.</Term>
        <Term name="Approval mode">How often Vixi asks: <strong>Ask every time</strong>, <strong>Smart</strong> or <strong>Auto</strong>. Set a default in Settings, or change it for one chat.</Term>
        <Term name="Payment approval" href="/docs/payments">Every payment needs your approval on your device with Face ID, a fingerprint or a passkey, in every mode, and must fit your spending limits.</Term>
        <Term name="Activity">A list of what Vixi did in your chats, plus sign-ins, devices, apps and payments. Find it under <strong>Activity</strong>.</Term>
      </Sec>
    </DocPage>
  );
}
