import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("architecture");
const P = "architecture" as const;

export default function Architecture() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="layers">
        <p>Your apps talk to a small server. The server starts a private workspace for each person. The agent runs in that workspace, and its model calls go through a separate model proxy that holds the model keys.</p>
        <Diagram id="layers-svg" title="Vixi layers" h={520}
          desc="Apps connect to the edge and control services. Control manages the workspaces and uses Postgres and Redis. Each workspace opens a tunnel to the edge, and calls the model proxy and the file service. Browser and developer tools are mounted read-only.">
          <Box x={20} y={16} w={150} h={62} t="Web app" s={["@vixi/ui"]} />
          <Box x={183} y={16} w={150} h={62} t="Desktop" s={["Tauri 2"]} />
          <Box x={346} y={16} w={150} h={62} t="Phone" s={["Expo, React Native"]} />
          <Box x={509} y={16} w={150} h={62} t="Chrome extension" s={["Manifest V3"]} />
          <Arrow both d="M190 82V130" />
          <Arrow both d="M490 82V130" />
          <Label x={204} y={110}>Chat, tools and devices</Label>
          <Label x={476} y={110} end>Accounts and settings</Label>
          <Box x={60} y={134} w={260} h={68} t="Edge" s={["WebSocket and HTTP gateway"]} tone="k" />
          <Box x={360} y={134} w={260} h={68} t="Control" s={["Accounts, vault, workspaces"]} tone="k" />
          <Arrow both d="M190 206V268" />
          <Label x={204} y={242}>Tunnel</Label>
          <Arrow d="M430 206V268" />
          <Label x={420} y={242} end>Start and sleep</Label>
          <Arrow both d="M560 206V268" />
          <Box x={500} y={272} w={160} h={84} t="Data" s={["Postgres", "Redis"]} />
          <Box x={20} y={272} w={450} h={84} t="One workspace per person" s={["Hermes Agent, Vixi patches and plugins", "SQLite, files and memory on a private volume"]} tone="m" />
          <Arrow d="M95 360V414" />
          <Arrow d="M245 360V414" />
          <Arrow d="M395 414V360" />
          <Box x={20} y={418} w={150} h={84} t="Model proxy" s={["LiteLLM", "Model keys"]} />
          <Box x={183} y={418} w={150} h={84} t="File service" s={["Documents and", "media, optional"]} />
          <Box x={346} y={418} w={150} h={84} t="Tool volumes" s={["Browser, devtools", "Read-only"]} />
        </Diagram>
      </Sec>
      <Sec page={P} id="clients">
        <ul>
          <li><strong>Web and desktop</strong> share the <code>@vixi/ui</code> interface. The desktop app for macOS, Windows and Linux is built with Tauri 2.</li>
          <li><strong>Phone</strong> is an Expo and React Native app. A phone shows chats and approvals. It never runs tools for the agent.</li>
          <li><strong>Chrome extension</strong> is a Manifest V3 extension. It pairs as its own device and lets Vixi work in your open tabs.</li>
          <li><strong>Computer connector</strong> is <code>vixi-node</code>, a Python program that gives Vixi access to the folders and tools you allow. The desktop app includes it.</li>
        </ul>
        <p><Link href="/docs/multi-device">Devices and computer use</Link> explains pairing and limits.</p>
      </Sec>
      <Sec page={P} id="server">
        <ul>
          <li><strong>Edge</strong> keeps the live connections. Apps and computers connect to <code>/v1/connect</code>. Each workspace opens its own outbound tunnel to <code>/v1/tunnel</code>. Requests for a person&apos;s workspace use <code>/u</code> and travel through that tunnel.</li>
          <li><strong>Control</strong> handles accounts, devices, connections and the encrypted vault. It also starts workspaces, puts them to sleep and wakes them. It updates its database schema when it starts.</li>
          <li><strong>Postgres</strong> stores control&apos;s data. <strong>Redis</strong> carries messages between services and tracks which devices are online.</li>
        </ul>
        <p>Control manages workspace containers through a Docker policy proxy. The proxy accepts a short list of calls, such as starting a correctly named and labelled workspace container, and refuses the rest.</p>
      </Sec>
      <Sec page={P} id="workspace">
        <p>Each person gets one container and one private volume. The container runs upstream <strong>Hermes Agent v0.23.0</strong> at a pinned commit. Vixi adds patches and two plugins, <code>hermes-cloud</code> and <code>vixi-memory</code>. Each patch must match the upstream code exactly, or the image build fails.</p>
        <ul>
          <li><strong>s6-overlay</strong> starts and supervises the processes in the container.</li>
          <li><strong>The agent</strong> runs as a regular user, not root. Its API listens only inside the container.</li>
          <li><strong>SQLite</strong> stores chats. The image builds its own SQLite 3.53.4, which includes a fix for a write-ahead log bug that could corrupt data.</li>
          <li><strong>Memory</strong> is a tree of Markdown files on the same private volume.</li>
        </ul>
      </Sec>
      <Sec page={P} id="shared">
        <ul>
          <li><strong>Model proxy</strong> runs LiteLLM. It holds the model keys, so they are not stored in workspaces.</li>
          <li><strong>File service</strong> (<code>hermes-files</code>) reads, converts and creates documents and media. A workspace sends it the files for one job and gets the result back.</li>
          <li><strong>Browser volume</strong> (<code>hermes-browser</code>) contains headless Chrome, Node.js and browser automation tools.</li>
          <li><strong>Developer tools volume</strong> (<code>hermes-devtools</code>) contains tools such as ripgrep, GitHub CLI, uv, pnpm and Zig.</li>
        </ul>
        <p>Workspaces mount the browser and developer tools as read-only volumes. This keeps the workspace image smaller, and a workspace can&apos;t change the shared tools.</p>
        <Table label="Secret ownership and trust boundaries" head={["Service", "Holds", "Never sees"]} min={620} rows={[
          ["Control", "Postgres, signing private key, encrypted OAuth refresh tokens, vault ciphertext", "Raw Docker socket (goes through Docker policy proxy)"],
          ["Edge", "JWT public key only (verifies tokens), Redis pub/sub", "Signing private key, Postgres, LLM provider keys, OAuth tokens"],
          ["Model proxy", "Encrypted LLM provider API keys (managed by control)", "User files, OAuth tokens, Docker socket"],
          ["Docker policy proxy", "Docker socket; enforces container policy and per-workspace nftables rules", "User chats, OAuth tokens, LLM keys"],
          ["User workspace", "Its own home volume and short-lived scoped proxy token", "LLM provider keys, OAuth refresh tokens, Docker socket, other users' containers"],
        ]} />
      </Sec>
      <Sec page={P} id="tool-call">
        <p>In this example, you ask Vixi from your phone to run the tests on your laptop.</p>
        <Diagram id="call-svg" title="One tool call" h={452}
          desc="The phone sends a message through the edge to the workspace. The workspace calls the model proxy, which returns a tool call. The workspace checks whether approval is needed. The edge sends the command to the laptop, which applies its own limits and returns the result. The workspace sends the reply to the phone.">
          {(["Phone", "Edge", "Workspace", "Model proxy", "Laptop"] as const).map((n, i) => (
            <g key={n}><path className="a" d={`M${70 + i * 135} 60V436`} strokeOpacity={0.35} /><Box x={14 + i * 135} y={14} w={112} h={44} t={n} tone={n === "Workspace" ? "m" : ""} /></g>
          ))}
          <Arrow d="M72 96H200" /><Label x={138} y={88} mid>1. Message</Label>
          <Arrow d="M207 126H335" /><Label x={273} y={118} mid>2. Tunnel</Label>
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
          <li>Your message goes through the edge and the workspace&apos;s tunnel to the agent.</li>
          <li>The agent calls the model. The model asks to run a command on the laptop.</li>
          <li>The workspace checks your <Link href="/docs/connections#approval-modes">approval mode</Link>. If it needs to ask, it shows a card on your devices.</li>
          <li>The edge sends the allowed command to the laptop. The connector applies its own folder limits, and its local approval rule if you turned one on.</li>
          <li>The result returns to the agent, which can call the model again or reply.</li>
        </ol>
      </Sec>
      <Sec page={P} id="stack">
        <Table label="Tech stack" head={["Part", "Built with"]} rows={[
          ["Web interface", "React and TypeScript"],
          ["Desktop app", "Tauri 2 and Rust"],
          ["Phone app", "Expo 58 and React Native 0.88"],
          ["Browser extension", "TypeScript, Chrome Manifest V3"],
          ["Control", "TypeScript, Fastify 5, Drizzle ORM, Postgres, Redis"],
          ["Edge", "TypeScript, ws, Redis"],
          ["Workspace", "Python 3.14, Hermes Agent v0.23.0, SQLite 3.53.4, s6-overlay"],
          ["Computer connector", "Python 3.11 or later"],
          ["File service", "Python 3.12"],
          ["Model proxy", "LiteLLM"],
        ]} />
      </Sec>
    </DocPage>
  );
}
