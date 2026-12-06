import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("architecture");
const P = "architecture" as const;

export default function Architecture() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="layers">
        <p>Vixi is <Link href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Link> by Nous Research, with Vixi&apos;s apps and cloud around it. This page shows Vixi Cloud. Your apps talk to your own Vixi through a small edge. An accounts service signs you in and creates one private Vixi for each person. The agent runs in that Vixi, and its model calls go through a separate model proxy that holds the model keys. A self-hosted server runs the same stack.</p>
        <Diagram id="layers-svg" title="Vixi layers" h={520}
          desc="Apps and chat apps reach your Vixi through the edge, which wakes it when it is asleep. The accounts service signs you in, creates your Vixi and stores accounts in Postgres. Your Vixi calls the model proxy, drives a browser and works in the apps you connect.">
          <Box x={20} y={16} w={150} h={62} t="Web app" s={["Hermes web app"]} />
          <Box x={183} y={16} w={150} h={62} t="Desktop" s={["Electron"]} />
          <Box x={346} y={16} w={150} h={62} t="Phone" s={["Capacitor"]} />
          <Box x={509} y={16} w={150} h={62} t="Chat apps" s={["Telegram, Slack…"]} />
          <Arrow both d="M190 82V130" />
          <Arrow both d="M490 82V130" />
          <Label x={204} y={110}>Chats and tools</Label>
          <Label x={476} y={110} end>Sign-in and account</Label>
          <Box x={60} y={134} w={260} h={68} t="Edge" s={["Traefik, wakes sleeping agents"]} tone="k" />
          <Box x={360} y={134} w={260} h={68} t="Accounts" s={["Sign-in, billing, your Vixi"]} tone="k" />
          <Arrow both d="M190 206V268" />
          <Label x={204} y={242}>Your address</Label>
          <Arrow d="M430 206V268" />
          <Label x={420} y={242} end>Create and update</Label>
          <Arrow both d="M560 206V268" />
          <Box x={500} y={272} w={160} h={84} t="Data" s={["Postgres"]} />
          <Box x={20} y={272} w={450} h={84} t="One Vixi per person" s={["Hermes Agent with the Vixi plugins", "Chats, files and memory on a private volume"]} tone="m" />
          <Arrow d="M95 360V414" />
          <Arrow d="M245 360V414" />
          <Arrow d="M395 414V360" />
          <Box x={20} y={418} w={150} h={84} t="Model proxy" s={["LiteLLM", "Model keys"]} />
          <Box x={183} y={418} w={150} h={84} t="Browser" s={["Websites, driven", "by the agent"]} />
          <Box x={346} y={418} w={150} h={84} t="Connected apps" s={["Gmail, GitHub,", "MCP servers"]} />
        </Diagram>
      </Sec>
      <Sec page={P} id="clients">
        <ul>
          <li><strong>Web app.</strong> Every Vixi serves Hermes Agent&apos;s own web app, in Vixi&apos;s look, at its address.</li>
          <li><strong>Desktop.</strong> The app for macOS, Windows and Linux is Hermes Desktop, built with Electron. It connects to your Vixi Cloud or a server, or runs Vixi on the computer itself.</li>
          <li><strong>Phone.</strong> A Capacitor app for Android, with iPhone coming. It signs in with your Vixi account, shows your Vixi, and adds notifications, approvals and sharing. A phone never runs tools for the agent.</li>
          <li><strong>Chat apps and the terminal.</strong> Hermes Agent&apos;s messaging gateway connects Telegram, WhatsApp, Slack, Discord and more. The <code>hermes</code> command gives you the same agent in a terminal.</li>
        </ul>
        <p><Link href="/docs/desktop">Desktop apps</Link> and <Link href="/docs/mobile">Mobile apps</Link> explain each app.</p>
      </Sec>
      <Sec page={P} id="server">
        <ul>
          <li><strong>Accounts</strong> runs at <code>app.tavix.dev</code>. It handles sign-up and sign-in, billing through Stripe and the Vixi API that the apps use. It is also the OpenID Connect issuer your Vixi trusts for sign-in.</li>
          <li><strong>Edge</strong> is Traefik. It routes <code>&lt;name&gt;.agents.tavix.dev</code> to your Vixi. With Sablier it stops a Vixi that has been idle and starts it again on the next request.</li>
          <li><strong>Postgres</strong> stores accounts, plans and the model proxy&apos;s data. Your chats aren&apos;t in it: they live in your Vixi.</li>
        </ul>
        <p>A provisioner creates, updates and removes the Vixi containers. It is the only part of the server with full access to Docker.</p>
      </Sec>
      <Sec page={P} id="workspace">
        <p>Each person gets one container and one private volume. The container runs upstream Hermes Agent&apos;s own image, unchanged, with its gateway and web app turned on. Vixi adds two plugins and a short start-up step:</p>
        <ul>
          <li><strong>The Vixi sign-in provider</strong> accepts only the owner&apos;s Vixi account, so even another Vixi user can&apos;t open your Vixi. The same plugin sends push notifications to your phone, for example when Vixi needs your approval.</li>
          <li><strong>The Vixi model provider</strong> sends model calls to the model proxy with your own key, limited to your plan&apos;s models and allowance.</li>
          <li><strong>The agent</strong> keeps chats in SQLite, and memory, skills, settings and files on the same private volume.</li>
          <li><strong>Backups</strong> of the volume are encrypted before they leave the server.</li>
        </ul>
        <p>See the <Link href="/docs/developer-guide/architecture">Hermes Agent architecture</Link> for how the agent itself works.</p>
      </Sec>
      <Sec page={P} id="shared">
        <ul>
          <li><strong>Model proxy</strong> runs LiteLLM. It holds the provider keys, so they are not stored in anyone&apos;s Vixi. Each Vixi gets its own key for it, with a spending limit.</li>
          <li><strong>Agent firewall</strong> keeps each Vixi from reaching the others, the server and the internal services.</li>
          <li><strong>Sablier</strong> puts idle Vixis to sleep and wakes them, so a sleeping Vixi uses no memory or CPU.</li>
          <li><strong>Desktop model access.</strong> A Vixi on your own computer can use your plan&apos;s models too, through the public model proxy at <code>models.tavix.dev</code>.</li>
        </ul>
        <p>Each Vixi can use the internet. On the shared network it can reach only the edge and the model proxy.</p>
        <Table label="Secret ownership and trust boundaries" head={["Service", "Holds", "Never sees"]} min={620} rows={[
          ["Accounts", "Accounts, sessions, billing records, encrypted secrets", "Your chats, memory and files"],
          ["Edge", "HTTPS certificates", "Model keys, your Vixi's data"],
          ["Model proxy", "Provider API keys, one virtual key per Vixi", "Your files, your Vixi's settings"],
          ["Provisioner", "Docker access to create and update each Vixi", "Your chats, model provider keys"],
          ["Your Vixi", "Its own volume, your connected apps' tokens and its own model proxy key", "Provider API keys, other people's Vixis, the Docker socket"],
        ]} />
      </Sec>
      <Sec page={P} id="tool-call">
        <p>In this example, you ask Vixi from your phone to run the tests in one of your projects.</p>
        <Diagram id="call-svg" title="One tool call" h={452}
          desc="The phone sends a message to the gateway, which starts a turn of the agent. The agent calls the model proxy, which returns a tool call. The agent checks whether approval is needed. The gateway runs the command in the terminal and returns the result. The agent sends the reply to the phone.">
          {(["Phone", "Gateway", "Agent", "Model proxy", "Terminal"] as const).map((n, i) => (
            <g key={n}><path className="a" d={`M${70 + i * 135} 60V436`} strokeOpacity={0.35} /><Box x={14 + i * 135} y={14} w={112} h={44} t={n} tone={n === "Agent" ? "m" : ""} /></g>
          ))}
          <Arrow d="M72 96H200" /><Label x={138} y={88} mid>1. Message</Label>
          <Arrow d="M207 126H335" /><Label x={273} y={118} mid>2. Turn</Label>
          <Arrow d="M342 156H470" /><Label x={408} y={148} mid>3. Model call</Label>
          <Arrow d="M473 194H345" /><Label x={408} y={186} mid>4. Tool call</Label>
          <Box x={278} y={212} w={124} h={52} t="5. Check" s={["Approval needed?"]} tone="k" />
          <Arrow d="M338 296H210" /><Label x={273} y={288} mid>6. Command</Label>
          <Arrow d="M207 326H605" /><Label x={543} y={318} mid>7. Run it</Label>
          <Arrow d="M608 358H210" /><Label x={543} y={350} mid>8. Result</Label>
          <Arrow d="M207 388H335" /><Label x={273} y={380} mid>9. Result</Label>
          <Arrow d="M338 420H75" /><Label x={138} y={412} mid>10. Reply</Label>
        </Diagram>
        <ol>
          <li>Your message reaches your Vixi&apos;s gateway, which starts a turn of the agent.</li>
          <li>The agent calls the model. The model asks to run a command.</li>
          <li>The agent checks the command against known dangerous patterns and your <Link href="/docs/connections#approval-modes">approval mode</Link>. If it needs to ask, the prompt appears in the chat and as a notification on your phone.</li>
          <li>The command runs in your Vixi&apos;s terminal: in its container on Vixi Cloud, or on your computer when Vixi runs there.</li>
          <li>The result returns to the agent, which can call the model again or reply.</li>
        </ol>
      </Sec>
      <Sec page={P} id="stack">
        <Table label="Tech stack" head={["Part", "Built with"]} rows={[
          ["Agent", "Python, Hermes Agent, SQLite"],
          ["Web app", "Hermes Agent's web app: React, TypeScript, Vite"],
          ["Desktop app", "Hermes Desktop: Electron, React, TypeScript"],
          ["Phone app", "Capacitor 9"],
          ["Accounts", "TypeScript, Next.js, Better Auth, Drizzle ORM, Postgres"],
          ["Billing", "Stripe"],
          ["Edge", "Traefik 3, Sablier"],
          ["Model proxy", "LiteLLM"],
        ]} />
      </Sec>
    </DocPage>
  );
}
