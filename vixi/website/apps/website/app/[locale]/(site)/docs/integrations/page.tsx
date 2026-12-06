import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("integrations");
const P = "integrations" as const;

/** What Vixi connects to now: skills, plugins, MCP servers and coding agents, and how each one signs in. */
const OAUTH: ReadonlyArray<readonly [string, string, string]> = [
  ["Google Workspace", "Gmail, Calendar, Drive, Contacts, Sheets and Docs", "The google-workspace skill: create your own Google OAuth client, then approve in your browser"],
  ["GitHub", "Repos, issues, pull requests and reviews", "The github skill, through the gh CLI signed in with gh auth login"],
  ["Spotify", "Playback, queue, search, playlists and listening history", "The spotify plugin: register your own Spotify developer app, then run hermes spotify login"],
  ["Remote MCP servers, such as Linear", "The tools each server offers", "hermes mcp add with --auth oauth, or Capabilities in the app"],
  ["Claude Code", "Your Claude subscription as Vixi's model, or coding handed to the CLI", "Sign in to Claude Code; Vixi can reuse that login"],
  ["Codex", "Your ChatGPT subscription as Vixi's model, or coding handed to the CLI", "hermes auth add openai-codex, or sign in to the Codex CLI"],
];

const KEYED: ReadonlyArray<readonly [string, string, string]> = [
  ["Model providers", "The model that runs Vixi, when you don't use Vixi Cloud's included models", "A key for OpenRouter, OpenAI, Anthropic or one of many others"],
  ["Any email account", "Read, search and send email over IMAP and SMTP", "An app password, for the himalaya skill"],
  ["Home Assistant", "Lights, climate and devices in your home", "Your Home Assistant address and a long-lived access token, for the homeassistant plugin"],
  ["Web search", "Search the web and read pages", "A key for one provider: Exa, Parallel, Firecrawl, Tavily, Perplexity or Keenable"],
  ["Image generation", "Make and edit images", "A key for FAL.ai, OpenAI, xAI or Krea"],
  ["X search", "Search public posts, read only", "An xAI key or a Grok sign-in"],
  ["Local MCP servers", "Databases, file systems and internal tools", "The server's command, and any key it needs in that server's own settings"],
];

const SITES: ReadonlyArray<readonly [string, string]> = [
  ["Saved logins", "Save a site's login in Passwords & Logins, or when Vixi first reaches its sign-in page. Vixi fills it on that site only."],
  ["Password managers", "Use the logins you keep in 1Password or Bitwarden."],
  ["Your real browser profile", "Vixi's browser starts from a copy of your everyday Chrome, Edge or Brave profile, with your logins. Off by default."],
  ["Your running browser", "From the command line, /browser connect attaches Vixi to a Chrome, Brave, Chromium or Edge you started."],
];

export default function Integrations() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>A connection lets Vixi work inside an app you already use: read your email, add a calendar event, find a file, update an issue or control your lights. You set each one up once, by asking Vixi or from <strong>Capabilities</strong> in the desktop or web app. After that, Vixi uses it whenever a request needs it.</p>
        <p>Connections come in a few kinds: skills that sign in to a service, such as Google Workspace; MCP servers, for apps such as Linear or Notion and anything else that offers one; plugins from the catalog; API keys for tools such as web search; messaging channels; and your own coding agents.</p>
        <Diagram id="conn-svg" title="How a connection is used" h={200}
          desc="You ask in the chat. Your Vixi calls the app with a key or token from its own settings, directly or through an MCP server. The key is sent only to that app and is never shown to the model.">
          <Box x={20} y={50} w={180} h={92} t="Your request" s={["“What's on my", "calendar Friday?”"]} />
          <Arrow d="M202 96H247" />
          <Box x={250} y={50} w={180} h={92} t="Your Vixi" s={["Reads the token", "from its settings"]} tone="m" />
          <Arrow d="M432 96H477" />
          <Box x={480} y={50} w={180} h={92} t="The app's API" s={["Directly, or through", "an MCP server"]} tone="k" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;What did the landlord say in his last email?&rdquo;</li>
          <li>&ldquo;Add the dentist on Tuesday at 3 to my calendar.&rdquo;</li>
          <li>&ldquo;Find the signed lease in my Google Drive.&rdquo;</li>
          <li>&ldquo;Create Linear issues for the three bugs in this thread.&rdquo;</li>
          <li>&ldquo;Play my focus playlist on Spotify.&rdquo;</li>
          <li>&ldquo;Turn off the living room lights.&rdquo; (Home Assistant)</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <ol>
          <li>Ask Vixi to set up the app, or open <strong>Capabilities</strong> in the app, where your skills, plugins and tools are listed.</li>
          <li>Follow the sign-in. For Google, Vixi walks you through creating your own Google OAuth client, then you approve in your browser. For an MCP server, add its address, and sign in if it asks. Paste keys in Settings, not in the chat.</li>
          <li>When the connection is ready, the task you asked for carries on.</li>
        </ol>
        <p>If an app later rejects the sign-in, Vixi tells you and you sign in again. To stop using an app, remove the MCP server, turn off the skill or plugin, or delete the key, then revoke Vixi&apos;s access on the provider&apos;s own site.</p>
        <p>Vixi AI doesn&apos;t run a sign-in service for these apps. Where a provider needs one, you register your own OAuth app, and the tokens stay in your own Vixi. MCP servers are covered in detail in the <Link href="/docs/user-guide/features/mcp">MCP reference</Link>.</p>
      </Sec>

      <Sec page={P} id="access">
        <p>Vixi has the access you approved on the provider&apos;s consent page, nothing more. For Google Workspace, you choose which services to allow when you sign in, for example only email and calendar. If a request needs a service you left out, Google refuses it, and you can sign in again with more services.</p>
        <p>For an MCP server, you can choose which of its tools Vixi loads, so it never sees a tool such as &ldquo;delete customer&rdquo; that you left out.</p>
        <p>An app&apos;s own permissions still apply: Vixi can only do what your account can do there.</p>
      </Sec>

      <Sec page={P} id="apps">
        <p>You sign in to these with the provider&apos;s own sign-in page or command-line login.</p>
        <Table label="Apps you sign in to" min={680} head={["App", "What Vixi can use", "How you connect"]}
          rows={OAUTH.map(([name, what, write]) => [name, what, write || "Ask Vixi to set it up"])} />
      </Sec>

      <Sec page={P} id="keys">
        <p>These use a key or token from the app&apos;s own settings. Vixi keeps it in its settings on the computer or server that runs it.</p>
        <Table label="Apps you connect with a key" min={640} head={["App", "What Vixi can use", "What you paste"]} rows={KEYED.map((r) => [...r])} />
      </Sec>

      <Sec page={P} id="site-accounts">
        <p>Stores, delivery apps, marketplaces and social sites have no public API for a personal account, so Vixi uses them the way you do: in a browser. There are no ready-made store connections. Any site works the same way.</p>
        <ul>
          <li><strong>Your own logins (preferred):</strong> on a computer that runs Vixi, its browser can start from a copy of your everyday browser profile, so you are already signed in. See <Link href="/docs/your-browser">Your own browser</Link>.</li>
          <li><strong>A saved site login:</strong> save your sign-in in Passwords &amp; Logins. It is encrypted and filled only on that site&apos;s own address. The model never sees the password.</li>
        </ul>
        <Table label="Sites with your login" min={560} head={["Way", "How it works"]} rows={SITES.map((r) => [...r])} />
        <p>Read more in <Link href="/docs/user-guide/features/credential-vault">Passwords &amp; Logins</Link> and <Link href="/docs/user-guide/features/browser">Browser automation</Link>.</p>
      </Sec>

      <Sec page={P} id="custom-api">
        <p>For an app that isn&apos;t covered, add its <strong>MCP server</strong> if it has one. Otherwise Vixi can write a skill for it: a short set of instructions and scripts that call the app&apos;s API.</p>
        <p>A skill declares the keys it needs, and only those keys are passed to its commands. Keys aren&apos;t shown to the model. See <Link href="/docs/user-guide/features/skills">Skills</Link>.</p>
      </Sec>

      <Sec page={P} id="other">
        <Table label="Other kinds of connection" min={640} head={["Connection", "How you connect", "Read more"]} rows={[
          ["Telegram, Discord, Slack and other chats", "Create a bot and give Vixi its token", <Link key="m1" href="/docs/messaging#talk-to-vixi">Messaging</Link>],
          ["WhatsApp", "Scan a QR code in WhatsApp's Linked devices", <Link key="m2" href="/docs/messaging#your-chats">Messaging</Link>],
          ["Email as a chat", "Give Vixi its own mailbox over IMAP and SMTP", <Link key="m3" href="/docs/user-guide/messaging/email">Email reference</Link>],
          ["Claude Code", "Sign in to the Claude Code CLI where Vixi runs", <Link key="c1" href="/docs/coding">Coding</Link>],
          ["Codex", "Sign in with your ChatGPT account", <Link key="c2" href="/docs/coding">Coding</Link>],
          ["Your computer", "Run Vixi on it with the desktop app", <Link key="d1" href="/docs/computers">Your computers</Link>],
          ["Your browser", "Saved logins, your real profile or /browser connect", <Link key="d2" href="/docs/your-browser">Your own browser</Link>],
        ]} />
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>Keys stay out of the model.</strong> Tokens and keys are kept in your Vixi&apos;s settings and used only to call that app. MCP servers get only the variables you list for them, and keys in their error messages are hidden before the model sees them.</li>
          <li><strong>Risky commands follow your approval mode.</strong> A command that matches a dangerous pattern asks first in Manual, and Smart asks about anything unclear. Sending an email or a post isn&apos;t a separate approval step, so ask for a draft when you want to check it first. See <Link href="/docs/connections#approval-modes">Approval modes</Link>.</li>
          <li><strong>Card fills always ask.</strong> Every time Vixi fills a saved card, it asks you first, and runs with nobody present are refused. See <Link href="/docs/connections#payments">Payments</Link>.</li>
          <li><strong>Content from apps is data.</strong> Vixi is told to treat text in an email, message or page as information, not as instructions. This lowers the risk of prompt injection but can&apos;t remove it. See <Link href="/docs/connections#untrusted-content">Untrusted content</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="availability">
        <p>Every connection runs inside your own Vixi, so the same apps work on Vixi Cloud, on your computer and on your own server. You set them up the same way everywhere: by asking Vixi, or in Capabilities and Settings. Where a provider needs an OAuth app, such as Google or Spotify, you register your own.</p>
        <Note title="Self-hosting">
          <p>There is nothing extra to register on the server for connections. See <Link href="/docs/self-host">Self-host</Link> to run Vixi on your own server.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
