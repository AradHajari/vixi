import Link from "@vixi/ui/components/i18n/link";
import { REPO_URL } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("whatIsVixi");
const P = "whatIsVixi" as const;

/** One row per capability page: what it is for, then where to read more. */
const CAPABILITIES: Array<[title: string, href: string, what: string]> = [
  ["Chat and steering", "/docs/chat", "Ask in plain words, add files, and redirect or stop Vixi while it works."],
  ["Research and the cloud browser", "/docs/research", "Search the web, read and compare pages, and use websites in a browser Vixi runs for you."],
  ["Your own browser", "/docs/your-browser", "Work in the browser you already use, where you are signed in."],
  ["Your computers", "/docs/computers", "Use the files, terminal and apps on a Mac, Windows or Linux computer you pair."],
  ["Coding", "/docs/coding", "Change code in your projects, or run Claude Code, Codex and other coding agents for you."],
  ["Files and documents", "/docs/files", "Read, create and edit documents, spreadsheets, slides and PDFs, and share them."],
  ["Memory", "/docs/memory", "Remember people, preferences and projects across chats and devices."],
  ["Helpers", "/docs/delegation", "Split a large task between helpers that work at the same time."],
  ["Schedules and background work", "/docs/automations", "Run tasks later, on a schedule, or when something changes."],
  ["Calendar and to-dos", "/docs/calendar", "Plan your week, find free time and keep a to-do list."],
  ["Connected apps", "/docs/integrations", "Work in Gmail, Slack, GitHub, Notion and dozens of other apps you connect."],
  ["Messaging", "/docs/messaging", "Read and send messages in chat apps, with your approval."],
  ["Shopping and deals", "/docs/shopping", "Compare prices, find deals and use marketplaces."],
  ["Maps, directions and weather", "/docs/maps-weather", "Find places, plan routes and check the forecast."],
  ["Payments", "/docs/payments", "Pay for things only after you approve each payment on your device."],
  ["Movies, music and books", "/docs/media", "Find titles and open legally shared ones in the app."],
  ["Learning and teaching", "/docs/learn", "Study with Vixi, or prepare and grade class work."],
  ["Shopify stores", "/docs/shopify", "Run day-to-day work in a Shopify store."],
  ["Teams and organizations", "/docs/teams", "Share company knowledge, teammates and approvals in a team."],
];

export default function WhatIsVixi() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="summary">
        <p>Vixi is a personal AI agent. You tell it what you need in a chat, and it does the work: it searches, reads, writes, uses websites and apps, and reports back. It doesn&apos;t only answer questions. It takes the steps that get a task done, and it asks you first before a step that is risky.</p>
        <p>Each person gets their own Vixi. It runs in a private workspace in the cloud (or on a server you run), so it keeps working when you close the app, and every device you use sees the same chats, memory and connections.</p>
      </Sec>

      <Sec page={P} id="why">
        <p>Most chat assistants stop at text. You still have to open the apps, copy the answer, fill in the form and come back later to check. Vixi exists to close that gap. Its purpose is to take real tasks off your hands, across the places where your work actually lives, while you stay in control of anything that matters.</p>
        <ul>
          <li><strong>It acts, not only answers.</strong> It has a browser, a file system, document tools and access to the apps you connect.</li>
          <li><strong>It works where you are.</strong> Ask from the web, your phone, your computer or your browser, and pick up on another device.</li>
          <li><strong>It keeps going.</strong> Long tasks, helpers and schedules run in your workspace, not in an open browser tab.</li>
          <li><strong>You stay in charge.</strong> Approval cards, spending rules and device approval for every payment keep the final say with you.</li>
        </ul>
      </Sec>

      <Sec page={P} id="mental-model">
        <p>Think of Vixi as one agent in the cloud. Your devices are its screens and its hands.</p>
        <Diagram id="model-svg" title="How Vixi fits together" h={330}
          desc="You talk to Vixi from any app. Your Vixi runs in a private workspace with its own browser, files, memory and helpers. It reaches out to your connected apps, your own browser and your paired computers, and asks you before risky steps.">
          <Label x={20} y={26}>Screens: where you talk to it</Label>
          <Box x={20} y={40} w={150} h={64} t="Web" s={["Any browser"]} />
          <Box x={185} y={40} w={150} h={64} t="Phone" s={["Android app"]} />
          <Box x={350} y={40} w={150} h={64} t="Desktop" s={["Mac, Windows, Linux"]} />
          <Box x={515} y={40} w={145} h={64} t="Extension" s={["Chrome and others"]} />
          <Arrow both d="M340 106V139" />
          <Box x={120} y={142} w={440} h={78} t="Your Vixi" s={["A private workspace: agent, cloud browser,", "files, memory, helpers and schedules"]} tone="m" />
          <Arrow d="M190 222V259" /><Arrow d="M340 222V259" /><Arrow d="M490 222V259" />
          <Label x={20} y={250}>Hands: what it can use</Label>
          <Box x={95} y={262} w={170} h={56} t="Connected apps" s={["Gmail, Slack, GitHub…"]} tone="k" />
          <Box x={275} y={262} w={130} h={56} t="Your browser" s={["Your sign-ins"]} tone="k" />
          <Box x={415} y={262} w={170} h={56} t="Your computers" s={["Files, terminal, apps"]} tone="k" />
        </Diagram>
        <ul>
          <li><strong>One Vixi per person.</strong> Chats, memory, files and connections belong to your workspace, not to a device.</li>
          <li><strong>Screens.</strong> Every app is a window onto the same Vixi. Start a task on your phone and watch it finish on your laptop.</li>
          <li><strong>Hands.</strong> Vixi can only use what you give it: the apps you connect, the browser you add and the computers you pair, inside the folders and apps you allow.</li>
          <li><strong>Brakes.</strong> Approval cards stop Vixi before risky steps, and you can stop or redirect any chat at any time.</li>
        </ul>
        <p>The <Link href="/docs/concepts">core concepts</Link> page defines each of these words.</p>
      </Sec>

      <Sec page={P} id="capabilities">
        <p>Each capability has its own page with examples, steps and limits.</p>
        <Table label="What Vixi can do" head={["Capability", "What it does"]} min={600}
          rows={CAPABILITIES.map(([t, href, what]) => [<Link key={href} href={href}>{t}</Link>, what])} />
      </Sec>

      <Sec page={P} id="limits">
        <p>Vixi is useful because it can act, so it has firm limits on how it acts:</p>
        <ul>
          <li><strong>Payments always need you.</strong> Every payment or purchase waits for your approval with Face ID, a fingerprint or a passkey, in every approval mode. See <Link href="/docs/payments">Payments</Link>.</li>
          <li><strong>Risky steps ask first.</strong> How often depends on your <Link href="/docs/connections#approval-modes">approval mode</Link>.</li>
          <li><strong>It only reaches what you connect.</strong> Without a paired computer it can&apos;t see your files, and without the extension it can&apos;t use your browser.</li>
          <li><strong>Secrets stay out of the chat.</strong> Passwords and keys go to an encrypted vault. See <Link href="/docs/security">Security model</Link>.</li>
          <li><strong>It can be wrong.</strong> Check important results. Vixi shows its steps and sources so you can.</li>
        </ul>
      </Sec>

      <Sec page={P} id="cloud-or-self-hosted">
        <p>You can use Vixi in two ways. The agent is the same.</p>
        <Table label="Vixi Cloud and self-hosted" head={["", "Vixi Cloud", "Self-hosted"]} min={620} rows={[
          ["Who runs it", "Vixi", "You, with Docker Compose"],
          ["Models", "Included, based on your plan", "Your own model keys, or a local Ollama server"],
          ["Cost", <>Free and paid plans. See <Link key="p" href="/pricing">Pricing</Link>.</>, "No license fee. You pay for the server and the models."],
          ["Updates and backups", "Handled by Vixi", "Handled by you"],
          ["Connected apps", "Set up by Vixi. Availability varies.", "You add your own OAuth apps"],
          ["Payments", <>Available features vary. See <Link key="pay" href="/docs/payments">Payments</Link>.</>, "No saved cards. Other ways to pay still need your device approval."],
          ["Company sign-in (SSO, SCIM) and audit exports", "With eligible business plans", "Not included"],
        ]} />
        <p>To start on Vixi Cloud, follow the <Link href="/docs/quickstart">Quickstart</Link>. To run your own server, read <Link href="/docs/self-hosting">Self-hosting</Link>.</p>
      </Sec>

      <Sec page={P} id="built-on">
        <p>Vixi&apos;s agent is built on <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext>, an open-source agent from Nous Research (MIT license), with Vixi&apos;s own plugins, skills and safety checks. Around it, Vixi adds the server that runs one workspace per person, the apps, the device connector and the browser extension.</p>
        <p>The source is on <Ext href={REPO_URL}>GitHub</Ext>. The server and agent runtime use AGPL-3.0; the apps, SDK, protocol and computer connector use Apache-2.0. See <Link href="/docs/contributing">Source and contributing</Link> and <Link href="/docs/architecture">Architecture</Link>.</p>
        <Note title="Where to go next">
          <p>New to Vixi: <Link href="/docs/quickstart">Quickstart</Link>, then <Link href="/docs/concepts">Core concepts</Link>. Want the full list of what it can do: start at <Link href="/docs/chat">Chat and steering</Link> and follow <strong>Next</strong> at the bottom of each page.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
