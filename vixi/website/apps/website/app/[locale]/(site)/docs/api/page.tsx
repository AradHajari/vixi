import Link from "@vixi/ui/components/i18n/link";
import { repoDir } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("api");
const P = "api" as const;
const c = (s: string) => <code key={s}>{s}</code>;

const EXAMPLE = `import { HermesClient, discoverServer, loadOrCreateDeviceKey, type SecretStore } from "@hermes/client";

// Keeps the device key and tokens in memory. A real app uses the OS keychain.
const mem = new Map<string, string>();
const store: SecretStore = {
  get: async (k) => mem.get(k) ?? null,
  set: async (k, v) => { mem.set(k, v); },
  delete: async (k) => { mem.delete(k); },
};
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

// Reads /.well-known/vixi.json and checks the addresses it names.
const server = await discoverServer("https://vixi.example.com");

const client = new HermesClient({
  apiUrl: server.apiUrl,
  edgeUrl: server.edgeUrl,
  store,
  deviceKey: () => loadOrCreateDeviceKey(store, random),
  device: { name: "My script", platform: "desktop" },
});

await client.login("you@example.com", "your-password");
const chat = await client.createSession("From a script");
await client.chat(chat.id, "What's on my calendar tomorrow?", (e) => {
  if (e.type === "assistant.delta" && "delta" in e) process.stdout.write(e.delta);
});`;

export default function Api() {
  return (
    <DocPage page={P}>
      <p>Every Vixi app talks to the server through the same HTTP and streaming API, using one shared TypeScript client. You can use that client to build your own app or script against a Vixi server. This page explains how the API is organized, how sign-in works and where the code is.</p>
      <Note title="Not a stable public API yet"><p>The API serves Vixi&apos;s own apps and changes with them. Routes and types can change between releases, and the client packages aren&apos;t published to npm. Pin a release and test before you rely on it.</p></Note>

      <Sec page={P} id="overview">
        <Diagram id="api-svg" title="The two API endpoints" h={210}
          desc="Apps call control for accounts, settings, connections, devices and approvals, and the edge for chats, streams, files, memory and the live browser. The edge forwards those calls to the person's workspace, waking it if it is asleep.">
          <Box x={20} y={70} w={170} h={70} t="Your app" s={["@hermes/client"]} tone="m" />
          <Arrow d="M192 90H277" /><Label x={234} y={80} mid>/v1/…</Label>
          <Arrow d="M192 122H277" /><Label x={234} y={140} mid>/u/…</Label>
          <Box x={280} y={20} w={180} h={74} t="Control" s={["Accounts, settings,", "connections, devices"]} tone="k" />
          <Box x={280} y={116} w={180} h={74} t="Edge" s={["Chats, streams,", "files, memory"]} tone="k" />
          <Arrow d="M462 153H507" />
          <Box x={510} y={116} w={150} h={74} t="Workspace" s={["Wakes on demand"]} tone="m" />
        </Diagram>
        <Table label="API parts" head={["Part", "Address", "What it covers"]} min={640} rows={[
          ["Discovery", c("/.well-known/vixi.json"), "The server's API, edge and web addresses, its version, edition, and whether it still needs setup"],
          ["Control", <code key="v">/v1/…</code>, "Sign-in, account, settings, devices, connections, the vault list, approvals, data export, setup and the owner's server settings"],
          ["Edge", <code key="u">/u/…</code>, "Chats and their live streams, steering and stopping, files, memory, skills, background tasks and the live browser view. The edge forwards these to your workspace."],
          ["Realtime socket", "On the edge", "Account events pushed to open apps: run state, approvals, helper questions, device presence"],
        ]} />
        <p>Errors come back as <code>{"{error: {code, message}}"}</code> with an HTTP status. Common codes are <code>unauthorized</code>, <code>forbidden</code>, <code>not_found</code>, <code>invalid</code>, <code>conflict</code>, <code>rate_limited</code> and <code>instance_unavailable</code>.</p>
      </Sec>

      <Sec page={P} id="auth">
        <p>Vixi signs in <strong>devices</strong>, not just people. Each app, script or computer has its own Ed25519 key, made on the device.</p>
        <ol>
          <li>Sign in with email and password, an emailed code, a passkey or Google. The device sends its public key.</li>
          <li>Control returns an <strong>access token</strong>, valid for 15 minutes, and a <strong>refresh token</strong>. Send the access token as <code>Authorization: Bearer &lt;token&gt;</code>.</li>
          <li>To refresh, the device signs the request with its private key. Refresh tokens change on every use.</li>
          <li>Removing a device in Settings stops its refresh and closes its live connections.</li>
        </ol>
        <p>Access tokens are signed by control with an Ed25519 key. The edge only has the public half, so it can check tokens but never make one. Computers and browsers pair with a short code you approve in the app instead of a password.</p>
      </Sec>

      <Sec page={P} id="client">
        <p><code>@hermes/client</code> in <Ext href={repoDir("packages/client")}>packages/client</Ext> is the client every Vixi app uses: web, desktop, phone and the browser extension. It handles device keys, token refresh, retries, waking a sleeping workspace and streams that reconnect from where they stopped.</p>
        <Table label="Main client methods" head={["Area", "Examples"]} min={600} rows={[
          ["Account", <span key="a"><code>login</code>, <code>magicStart</code> / <code>magicVerify</code>, <code>me</code>, <code>settings</code>, <code>devices</code>, <code>connections</code>, <code>requestDataExport</code></span>],
          ["Chats", <span key="c"><code>createSession</code>, <code>chat</code> (send and stream one turn), <code>sendMessage</code> + <code>attach</code> (follow a run from any device), <code>steerRun</code>, <code>stopRun</code>, <code>answerApproval</code></span>],
          ["Knowledge", <span key="k"><code>memory</code>, <code>memorySearch</code>, <code>exportMemory</code>, <code>skillsTree</code></span>],
          ["Files", <span key="f"><code>uploadFile</code>, <code>listFiles</code>, <code>createFileLink</code>, <code>deleteFile</code></span>],
          ["Live", <span key="l"><code>connect</code> (the realtime socket), <code>browserStream</code>, <code>streamScreens</code></span>],
        ]} />
        <p>The package is TypeScript source in the monorepo, not a published npm package. Use it from a clone of the repository, as part of the pnpm workspace.</p>
      </Sec>

      <Sec page={P} id="example">
        <p>A short script that signs in to a self-hosted server, starts a chat and prints the answer as it streams. It runs in Node 22 inside the repository&apos;s workspace:</p>
        <Code lang="TypeScript" label="Copy client example">{EXAMPLE}</Code>
        <p>A new device from a script counts as a signed-in device on the account. Remove it in Settings when you no longer need it. Approvals still apply: if the chat needs one, an approval event arrives and you answer it with <code>answerApproval</code>, or from the app.</p>
      </Sec>

      <Sec page={P} id="events">
        <p><code>chat</code> and <code>attach</code> deliver typed events as the turn runs:</p>
        <Table label="Chat events" head={["Event", "Meaning"]} rows={[
          [c("assistant.delta"), "More of the answer's text"],
          [c("assistant.commentary"), "A short note on what the agent is doing"],
          [<span key="t"><code>tool.started</code>, <code>tool.completed</code>, <code>tool.failed</code></span>, "A tool call and how it ended"],
          [c("approval.request"), "The agent waits for an approval card"],
          [c("approval.responded"), "Some device answered an approval"],
          [<span key="r"><code>run.completed</code>, <code>run.failed</code>, <code>run.cancelled</code></span>, "The turn ended"],
        ]} />
        <p>Each event of <code>attach</code> has a sequence number, so a stream that drops picks up where it left off. Other kinds of events can appear; ignore the ones you don&apos;t use.</p>
      </Sec>

      <Sec page={P} id="protocol">
        <p><code>@hermes/protocol</code> in <Ext href={repoDir("packages/protocol")}>packages/protocol</Ext> holds the shared types and rules that the server, the apps and the agent agree on:</p>
        <ul>
          <li>types for every request and response, and the realtime frames</li>
          <li><code>connections.json</code>, the catalog of every connected app and what each permission allows</li>
          <li><code>risk.json</code>, the table that rates how risky each tool call is, with test vectors that the TypeScript and Python checks both run</li>
          <li>model choices, plans, approvals, payments and file types</li>
        </ul>
        <p>See <Link href="/docs/architecture">Architecture</Link> for how the services fit together, and <Link href="/docs/contributing">Source and contributing</Link> to build them.</p>
      </Sec>

      <Sec page={P} id="mcp">
        <p>Vixi can also use tools from MCP servers you add, and it treats their results as information, not instructions. On Vixi AI for Work, an organization also gets an MCP server with <code>search</code> and <code>answer</code> tools over its company knowledge, for its members&apos; own AI tools. See <Link href="/docs/teams">Teams and organizations</Link>.</p>
      </Sec>
    </DocPage>
  );
}
