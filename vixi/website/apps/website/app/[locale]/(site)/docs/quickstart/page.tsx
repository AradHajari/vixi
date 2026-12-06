import Link from "@vixi/ui/components/i18n/link";
import { INSTALL_COMMAND } from "@/components/docs/constants";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("quickstart");
const P = "quickstart" as const;

export default function Quickstart() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="before">
        <p>This page takes you from no account to a Vixi Cloud that can use your apps, your browser and your computer. Each step is optional after the first two: add the parts you need, when you need them.</p>
        <p>Want Vixi on your own computer instead? Download the desktop app from <Link href="/downloads">Downloads</Link>, choose <strong>Run on this computer</strong> and paste your own model provider key, then come back to step 2. Running your own server? Install it first with the <Link href="/docs/self-hosting">self-hosting guide</Link>.</p>
      </Sec>

      <Sec page={P} id="sign-up">
        <ol>
          <li>Go to <Link href="https://app.tavix.dev/sign-up">Create your Vixi</Link>.</li>
          <li>Continue with Google or Apple, or use your email and a password. Later you can also sign in with a passkey or a one-time code sent to your email.</li>
          <li>Choose Plus or Pro. Vixi then sets up your own private Vixi while you wait, and model access is included, so there is nothing else to set up. The first start takes a little longer than later ones.</li>
        </ol>
      </Sec>

      <Sec page={P} id="first-chat">
        <p>Type or say what you want done, the way you would ask a person. Vixi answers live and shows each step it takes, like searching the web or reading a page. Some things to try:</p>
        <ul>
          <li>&quot;Find three well-reviewed Italian restaurants near me that are open after 9 pm.&quot;</li>
          <li>&quot;Read this PDF and give me the five decisions I need to make.&quot; (attach the file)</li>
          <li>&quot;Make a spreadsheet comparing these four laptops on price, weight and battery life.&quot;</li>
          <li>&quot;Every weekday at 8, send me the weather and the top news in my field.&quot;</li>
        </ul>
        <p>While it works you can type again to steer it, or press <strong>Stop</strong>. See <Link href="/docs/chat">Chat and steering</Link>.</p>
      </Sec>

      <Sec page={P} id="connect-apps">
        <p>Open <strong>Settings</strong> in the app and connect what you want Vixi to use: Google Workspace (Gmail, Calendar, Drive, Docs and Sheets), GitHub, your own Claude Code or Codex, and any app with an MCP server, such as Notion or Linear. You can also connect chat apps like Telegram, WhatsApp, Slack, Discord or Signal, and then message Vixi there. Vixi still asks before risky steps, like sending as you.</p>
        <p>See <Link href="/docs/integrations">Connected apps</Link> and the <Link href="/docs/user-guide/messaging">messaging reference</Link> for the full list.</p>
      </Sec>

      <Sec page={P} id="add-devices">
        <Table label="Devices you can add" head={["Device", "What Vixi gets", "How"]} min={640} rows={[
          ["Your phone", "Chat, approvals and notifications on the go", <><Link key="a" href="/downloads">Download the Android app</Link>. On iPhone, use the web app until the App Store app is out.</>],
          ["Your computer", "The same Vixi in a desktop window, with voice and a file browser", <>Install the desktop app and choose <strong>Connect to Vixi Cloud</strong>. See <Link key="c" href="/docs/desktop">Desktop apps</Link>.</>],
          ["The web", "Your Vixi in any browser, with nothing to install", <>Open <Link key="b" href="https://app.tavix.dev">app.tavix.dev</Link> and sign in.</>],
        ]} />
        <p>Sign in with the same Vixi account on each device. They all show the same chats, memory and connections.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <p>Vixi checks every command before it runs it. Choose how often it asks you before a risky one in Settings:</p>
        <ul>
          <li><strong>Manual:</strong> Vixi asks before every flagged step.</li>
          <li><strong>Smart:</strong> a second model reviews each flagged step. Clearly safe ones go ahead, clearly dangerous ones are blocked, and the rest come to you. This is the default.</li>
          <li><strong>Off:</strong> no prompts. Use this only for a Vixi you trust in an isolated setup.</li>
        </ul>
        <p>Filling in a saved card always asks you first, whatever the mode. Read <Link href="/docs/connections#approval-modes">Approvals and secrets</Link> for the details.</p>
      </Sec>

      <Sec page={P} id="next">
        <ul>
          <li>Learn the words used across these docs: <Link href="/docs/concepts">Core concepts</Link>.</li>
          <li>See everything Vixi can do: <Link href="/docs/what-is-vixi#capabilities">the capability list</Link>.</li>
          <li>Tell Vixi about yourself so it can help better: <Link href="/docs/memory">Memory</Link>.</li>
          <li>Prefer the terminal: <Link href="/docs/getting-started/installation">install the command-line Vixi</Link>.</li>
          <li>Have a question: <Link href="/docs/faq">FAQ</Link>.</li>
        </ul>
        <Note title="Self-hosting in one command">
          <p>On a Linux server with Docker, this asks for your domain, your email and a model provider key, then starts the whole Vixi stack:</p>
          <Code label="Copy install command">{INSTALL_COMMAND}</Code>
          <p>Read <Link href="/docs/self-hosting">Self-hosting</Link> first to see what the server needs.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
