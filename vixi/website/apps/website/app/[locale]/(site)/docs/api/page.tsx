import Link from "@vixi/ui/components/i18n/link";
import { repoFile } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("api");
const P = "api" as const;
const c = (s: string) => <code key={s}>{s}</code>;

const EXAMPLE = `from openai import OpenAI

# The API server of a Vixi you run (API_SERVER_ENABLED=true in its .env).
client = OpenAI(base_url="http://localhost:8642/v1", api_key="your-api-server-key")

stream = client.chat.completions.create(
    model="hermes-agent",
    messages=[{"role": "user", "content": "Summarize the README in this folder."}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="", flush=True)`;

export default function Api() {
  return (
    <DocPage page={P}>
      <p>You can build on Vixi in three ways. The <strong>API server</strong> in a Vixi you run speaks the OpenAI format, so any OpenAI client can use your Vixi with its full toolset. The <strong>Vixi API</strong> on <code>app.tavix.dev</code> is what the apps use for your account and your Vixi Cloud. And the <strong>Python library</strong> lets you run the agent inside your own program. This page explains how they are organized, how sign-in works and where to read more.</p>
      <Note title="Not a stable public API yet"><p>The Vixi API serves Vixi&apos;s own apps and changes with them. The API server and the Python library are Hermes Agent&apos;s and follow its releases. Pin a release and test before you rely on them.</p></Note>

      <Sec page={P} id="overview">
        <Diagram id="api-svg" title="The two API endpoints" h={210}
          desc="Your app calls the Vixi API on app.tavix.dev for your account and your Vixi's address, and the API server of your Vixi for chats and runs. The API server hands each request to the agent, with its full toolset.">
          <Box x={20} y={70} w={170} h={70} t="Your app" s={["OpenAI SDK, curl"]} tone="m" />
          <Arrow d="M192 90H277" /><Label x={234} y={80} mid>/api/…</Label>
          <Arrow d="M192 122H277" /><Label x={234} y={140} mid>/v1/…</Label>
          <Box x={280} y={20} w={180} h={74} t="Vixi API" s={["Account, your Vixi,", "model access"]} tone="k" />
          <Box x={280} y={116} w={180} h={74} t="API server" s={["Chats, runs,", "jobs, sessions"]} tone="k" />
          <Arrow d="M462 153H507" />
          <Box x={510} y={116} w={150} h={74} t="Agent" s={["Full toolset"]} tone="m" />
        </Diagram>
        <Table label="API parts" head={["Part", "Address", "What it covers"]} min={640} rows={[
          ["API server", c("http://127.0.0.1:8642/v1/…"), "Chat Completions and Responses in the OpenAI format, with your Vixi's tools, memory and skills. Off until you turn it on in a Vixi you run."],
          ["Runs", c("/v1/runs"), "Start a turn, follow its events, stop it and answer approvals and questions"],
          ["Vixi API", c("https://app.tavix.dev/api/…"), "Your account, your Vixi Cloud's address and status, waking it, and model access for a Vixi on your computer"],
          ["Model proxy", c("https://models.tavix.dev/v1"), "An OpenAI-compatible model endpoint for your plan's models, with the key the Vixi API gives you"],
        ]} />
        <p>Errors come back as JSON with an HTTP status. On the API server they use the shape OpenAI clients expect, so their own error handling works. The <Link href="/docs/user-guide/features/api-server">API server reference</Link> lists every endpoint and status.</p>
      </Sec>

      <Sec page={P} id="auth">
        <p>Each part checks who you are in its own way.</p>
        <ol>
          <li><strong>API server:</strong> set <code>API_SERVER_KEY</code> in your Vixi&apos;s <code>.env</code> and send it as <code>Authorization: Bearer &lt;key&gt;</code>. It listens on this computer only, unless you change that.</li>
          <li><strong>Vixi API:</strong> sign in through <code>app.tavix.dev</code> with OAuth 2 (authorization code with PKCE). Send the access token as <code>Authorization: Bearer &lt;token&gt;</code>. The website uses its session cookie instead.</li>
          <li><strong>Model proxy:</strong> <code>POST /api/me/model-access</code> returns its address and your own key. Rotate the key with <code>/api/me/model-access/rotate</code>.</li>
          <li><strong>Your Vixi Cloud</strong> signs you in through <code>app.tavix.dev</code> with OpenID Connect, and accepts only its owner&apos;s account.</li>
        </ol>
        <p>Rotating the model key stops the old one from working. Your passwords never go to your Vixi: sign-in happens on <code>app.tavix.dev</code>.</p>
      </Sec>

      <Sec page={P} id="client">
        <p>There is no Vixi SDK to install. The API server speaks the OpenAI format, so the official OpenAI SDKs and tools like Open WebUI work with it. To run the agent inside a Python program instead, use Hermes Agent&apos;s <Link href="/docs/guides/python-library">Python library</Link>.</p>
        <Table label="Main client methods" head={["Area", "Examples"]} min={600} rows={[
          ["Chat", <span key="a"><code>POST /v1/chat/completions</code>, <code>POST /v1/responses</code></span>],
          ["Runs", <span key="c"><code>POST /v1/runs</code>, <code>GET /v1/runs/&#123;id&#125;/events</code>, <code>/stop</code>, <code>/approval</code>, <code>/clarify</code></span>],
          ["Scheduled jobs", <span key="k"><code>GET /api/jobs</code>, <code>POST /api/jobs</code>, <code>/pause</code>, <code>/resume</code>, <code>/run</code></span>],
          ["Discovery", <span key="f"><code>GET /v1/models</code>, <code>GET /v1/capabilities</code>, <code>GET /health</code></span>],
          ["Python", <span key="l"><code>AIAgent.chat</code>, <code>AIAgent.run_conversation</code></span>],
        ]} />
        <p>See the <Link href="/docs/user-guide/features/api-server">API server reference</Link> for every endpoint and option.</p>
      </Sec>

      <Sec page={P} id="example">
        <p>A short script that sends a task to a Vixi on this computer and prints the answer as it streams. It needs the <code>openai</code> Python package:</p>
        <Code lang="Python" label="Copy client example">{EXAMPLE}</Code>
        <p>Approvals still apply. A request that hits a risky step on Chat Completions can&apos;t ask you, so use the Runs API for those: the run waits, an <code>approval.request</code> event arrives, and you answer with <code>POST /v1/runs/&#123;id&#125;/approval</code>.</p>
      </Sec>

      <Sec page={P} id="events">
        <p><code>GET /v1/runs/&#123;id&#125;/events</code> streams typed events as the turn runs:</p>
        <Table label="Chat events" head={["Event", "Meaning"]} rows={[
          [c("message.delta"), "More of the answer's text"],
          [c("message.interim"), "A short note on what the agent is doing"],
          [<span key="t"><code>tool.started</code>, <code>tool.completed</code></span>, "A tool call and how it ended"],
          [c("approval.request"), "The agent waits for your approval"],
          [<span key="s"><code>subagent.start</code>, <code>subagent.complete</code></span>, "A helper started or finished"],
          [<span key="r"><code>run.completed</code>, <code>run.failed</code>, <code>run.cancelled</code>, <code>run.interrupted</code></span>, "The turn ended"],
        ]} />
        <p>You can also poll <code>GET /v1/runs/&#123;id&#125;</code> for the run&apos;s state. Other kinds of events can appear; ignore the ones you don&apos;t use.</p>
      </Sec>

      <Sec page={P} id="protocol">
        <p>The Vixi API is written down in <Ext href={repoFile("vixi/CONTRACT.md")}>vixi/CONTRACT.md</Ext>, the file every part of Vixi builds against:</p>
        <ul>
          <li><code>GET /api/me</code> and <code>GET /api/me/agent</code>: your account, and your Vixi&apos;s address and status (running, sleeping or being set up)</li>
          <li><code>POST /api/me/agent/wake</code>: wake a sleeping Vixi</li>
          <li><code>POST /api/me/model-access</code>: model access for a Vixi on your computer</li>
          <li>the <code>vixi://</code> links and <code>app.tavix.dev/open/…</code> addresses that open a page of your Vixi in the apps</li>
        </ul>
        <p>See <Link href="/docs/architecture">Architecture</Link> for how the services fit together, and <Link href="/docs/contributing">Source and contributing</Link> to build them.</p>
      </Sec>

      <Sec page={P} id="mcp">
        <p>Vixi can use tools from MCP servers you add, and you choose which of their tools it loads. Hermes Agent can also act as an MCP server itself, through its <code>mcp-serve</code> plugin, so tools like Claude Code or Cursor can read and send messages across the chat apps your Vixi is connected to. See the <Link href="/docs/user-guide/features/mcp">MCP reference</Link>.</p>
      </Sec>
    </DocPage>
  );
}
