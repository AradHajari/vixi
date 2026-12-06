import Link from "@vixi/ui/components/i18n/link";
import { REPO_URL } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("whatIsVixi");
const P = "whatIsVixi" as const;

/** One row per capability page: what it is for, then where to read more. */
const CAPABILITIES: Array<[title: string, href: string, what: string]> = [
  ["Chat and steering", "/docs/chat", "Ask in plain words or by voice, add files, and redirect or stop Vixi while it works."],
  ["Research and the browser", "/docs/research", "Search the web, read and compare pages, and use websites in a real browser Vixi drives for you."],
  ["Your own browser", "/docs/your-browser", "Let Vixi work in your own Chrome, where you are already signed in."],
  ["Your computer", "/docs/computers", "Use the files, terminal and apps on the Mac, Windows or Linux computer the desktop app runs on."],
  ["Coding", "/docs/coding", "Change code in your projects, or run your own Claude Code or Codex for you."],
  ["Files and documents", "/docs/files", "Read, create and edit documents, spreadsheets, slides and PDFs."],
  ["Memory", "/docs/memory", "Remember facts about you, your preferences and your projects across chats."],
  ["Helpers", "/docs/delegation", "Split a large task between helper agents that work at the same time."],
  ["Schedules and background work", "/docs/automations", "Run tasks later or on a schedule, and send you the result."],
  ["Calendar and to-dos", "/docs/calendar", "Work in Google Calendar and keep track of what you need to do."],
  ["Connected apps", "/docs/integrations", "Work in Gmail, Google Drive, GitHub and any app with an MCP server, such as Notion or Linear."],
  ["Messaging", "/docs/messaging", "Talk to Vixi from Telegram, WhatsApp, Slack, Discord, Signal, Microsoft Teams, email and more."],
  ["Shopping and deals", "/docs/shopping", "Compare prices on the web and watch a product's price for you."],
  ["Maps, directions and weather", "/docs/maps-weather", "Find places, plan routes and look up the forecast."],
  ["Payments", "/docs/payments", "Fill in a card you saved, only after you approve that one fill."],
];

export default function WhatIsVixi() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="summary">
        <p>Vixi is a personal AI agent. You tell it what you need in a chat, by typing or by voice, and it does the work: it searches, reads, writes, uses websites and apps, and reports back. It doesn&apos;t only answer questions. It takes the steps that get a task done, and it asks you first before a step that is risky.</p>
        <p>Each person has their own Vixi. It runs in Vixi Cloud, on your own computer with the desktop app, or on a server you run. In Vixi Cloud or on a server it keeps working when you close the app, and every device you sign in on sees the same chats, memory and connections.</p>
        <p>Vixi is based on <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext> by Nous Research (MIT).</p>
      </Sec>

      <Sec page={P} id="why">
        <p>Most chat assistants stop at text. You still have to open the apps, copy the answer, fill in the form and come back later to check. Vixi exists to close that gap. Its purpose is to take real tasks off your hands, across the places where your work actually lives, while you stay in control of anything that matters.</p>
        <ul>
          <li><strong>It acts, not only answers.</strong> It has a browser, a terminal, files, document tools and access to the apps and chats you connect.</li>
          <li><strong>It works where you are.</strong> Ask from the web, your phone, your computer or a chat app like Telegram or Slack, and pick up on another device.</li>
          <li><strong>It keeps going.</strong> Long tasks, helpers and schedules run in your Vixi, not in an open browser tab.</li>
          <li><strong>You stay in charge.</strong> Vixi asks before risky steps and before every card it fills in, so the final say stays with you.</li>
        </ul>
      </Sec>

      <Sec page={P} id="mental-model">
        <p>Think of Vixi as one agent that runs in one place: Vixi Cloud, your computer or your server. Your apps are its screens, and what you connect are its hands.</p>
        <Diagram id="model-svg" title="How Vixi fits together" h={330}
          desc="You talk to Vixi from the web, phone and desktop apps or from chat apps. Your Vixi runs in one place with its own browser, files, memory and helpers. It reaches out to your connected apps, your own browser and the computer it runs on, and asks you before risky steps.">
          <Label x={20} y={26}>Screens: where you talk to it</Label>
          <Box x={20} y={40} w={150} h={64} t="Web" s={["Any browser"]} />
          <Box x={185} y={40} w={150} h={64} t="Phone" s={["Android, iPhone soon"]} />
          <Box x={350} y={40} w={150} h={64} t="Desktop" s={["Mac, Windows, Linux"]} />
          <Box x={515} y={40} w={145} h={64} t="Chat apps" s={["Telegram, Slack…"]} />
          <Arrow both d="M340 106V139" />
          <Box x={120} y={142} w={440} h={78} t="Your Vixi" s={["In the cloud, on your computer or server:", "agent, browser, files, memory, schedules"]} tone="m" />
          <Arrow d="M190 222V259" /><Arrow d="M340 222V259" /><Arrow d="M490 222V259" />
          <Label x={20} y={250}>Hands: what it can use</Label>
          <Box x={95} y={262} w={170} h={56} t="Connected apps" s={["Gmail, GitHub, MCP…"]} tone="k" />
          <Box x={275} y={262} w={130} h={56} t="Your browser" s={["Your sign-ins"]} tone="k" />
          <Box x={415} y={262} w={170} h={56} t="Your computer" s={["Files, terminal, apps"]} tone="k" />
        </Diagram>
        <ul>
          <li><strong>One Vixi per person.</strong> Chats, memory, files and connections belong to your Vixi, not to a device.</li>
          <li><strong>Screens.</strong> Every app is a window onto the same Vixi. Start a task on your phone and watch it finish on your laptop.</li>
          <li><strong>Hands.</strong> Vixi can only use what you give it: the apps you connect, the browser you allow and the computer it runs on.</li>
          <li><strong>Brakes.</strong> Approval prompts stop Vixi before risky steps, and you can stop or redirect any chat at any time.</li>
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
          <li><strong>Card fills always ask.</strong> Vixi fills in a card you saved only after you approve that fill, and scheduled or unattended runs can&apos;t fill one at all. See <Link href="/docs/user-guide/features/credential-vault">Passwords and logins</Link>.</li>
          <li><strong>Risky steps ask first.</strong> How often depends on your <Link href="/docs/connections#approval-modes">approval mode</Link>: Manual, Smart or Off.</li>
          <li><strong>It only reaches what you connect.</strong> Vixi Cloud can&apos;t see the files on your computer. Computer use needs the desktop app and your permission.</li>
          <li><strong>Secrets stay out of the chat.</strong> Saved passwords go to an encrypted vault, and API keys stay in your Vixi&apos;s settings. See <Link href="/docs/security">Security model</Link>.</li>
          <li><strong>It can be wrong.</strong> Check important results. Vixi shows its steps so you can.</li>
        </ul>
      </Sec>

      <Sec page={P} id="cloud-or-self-hosted">
        <p>You can run Vixi in three places. The agent is the same.</p>
        <Table label="Vixi Cloud and self-hosted" head={["", "Vixi Cloud", "Your computer or server"]} min={620} rows={[
          ["Who runs it", "Vixi AI, in your own private instance", "You: the desktop app on your computer, or one compose file on a server"],
          ["Models", "Included, up to your plan's monthly allowance", "Your own provider key (OpenRouter, OpenAI, Anthropic and many more) or a local model"],
          ["Cost", <>Plus and Pro plans. See <Link key="p" href="/pricing">Pricing</Link>.</>, "Free. You pay your model provider, and your server if you use one."],
          ["Updates and backups", "Handled by Vixi AI, with daily encrypted backups", "Handled by you"],
          ["Sign-in", <>Your Vixi account at <Link key="a" href="https://app.tavix.dev">app.tavix.dev</Link>. Only you can open your Vixi.</>, "No account on your computer. A server has its own accounts."],
          ["When your computer is off", "Keeps working. It sleeps when idle and wakes on your message.", "A server keeps working. On your computer, Vixi runs while the app is open."],
        ]} />
        <p>To start on Vixi Cloud, follow the <Link href="/docs/quickstart">Quickstart</Link>. To run your own server, read <Link href="/docs/self-hosting">Self-hosting</Link>.</p>
      </Sec>

      <Sec page={P} id="built-on">
        <p>Vixi is based on <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext> by Nous Research (MIT). The agent, its tools, memory, skills, schedules and chat-app connections are Hermes Agent&apos;s. So are the desktop and web apps, in Vixi&apos;s look. Vixi adds Vixi Cloud with your Vixi account and model access, the phone app, and the self-hosted stack.</p>
        <p>The source is on <Ext href={REPO_URL}>GitHub</Ext>, under the MIT license. See <Link href="/docs/contributing">Source and contributing</Link> and <Link href="/docs/architecture">Architecture</Link>.</p>
        <Note title="Where to go next">
          <p>New to Vixi: <Link href="/docs/quickstart">Quickstart</Link>, then <Link href="/docs/concepts">Core concepts</Link>. Want the full list of what it can do: start at <Link href="/docs/chat">Chat and steering</Link> and follow <strong>Next</strong> at the bottom of each page.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
