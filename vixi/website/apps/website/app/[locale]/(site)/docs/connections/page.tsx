import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("connections");
const P = "connections" as const;

export default function Connections() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="trust-boundaries">
        <p>Vixi uses content and tools you trust to different degrees. Web pages, emails, messages and files can contain harmful instructions. The model can also make mistakes. Approvals, the owner-only sign-in and the limits on each tool reduce these risks. They don&apos;t remove them. The <Link href="/docs/security">security model</Link> describes each layer.</p>
        <Diagram id="trust-svg" title="Trust boundaries" h={380}
          desc="Your devices, where you answer approvals, connect to your Vixi, which keeps your settings, keys and saved logins. The agent in your Vixi runs the model's tool calls. Web pages, messages and files are untrusted and reach the agent as content. Your computer and connected apps have their own limits.">
          <Box x={14} y={10} w={200} h={150} t="You" tone="z" />
          <Box x={34} y={50} w={160} h={84} t="Your devices" s={["Approve or deny", "risky steps"]} tone="m" />
          <Box x={240} y={10} w={200} h={150} t="Your Vixi" tone="z" />
          <Box x={260} y={50} w={160} h={84} t="Gateway" s={["Owner sign-in, keys", "and saved logins"]} tone="k" />
          <Box x={466} y={10} w={200} h={150} t="Outside content" tone="z" />
          <Box x={486} y={50} w={160} h={84} t="Not trusted" s={["Web pages, files", "and messages"]} />
          <Arrow both d="M198 92H256" />
          <Box x={14} y={210} w={652} h={156} t="The agent and the places it can act" tone="z" />
          <Arrow both d="M340 138V251" /><Label x={330} y={190} end>Tool calls</Label>
          <Arrow d="M566 138V188H430V251" />
          <Box x={240} y={254} w={200} h={84} t="Agent" s={["Tools, files, memory", "Approval checks"]} tone="m" />
          <Box x={34} y={254} w={150} h={84} t="Your computer" s={["Terminal, files", "and screen"]} />
          <Box x={496} y={254} w={150} h={84} t="Connected apps" s={["Access you", "granted"]} />
          <Arrow d="M238 296H187" /><Arrow d="M442 296H493" />
        </Diagram>
      </Sec>
      <Sec page={P} id="accounts">
        <p>Vixi connects to accounts in several ways:</p>
        <Table label="Ways to connect" head={["Method", "How it works", "Examples"]} min={680} rows={[
          ["MCP server", "Add a server in Capabilities in the app, or with hermes mcp add. A remote server that uses OAuth opens its sign-in in your browser.", "Linear, Notion, GitHub, databases, internal APIs and any other MCP server"],
          ["Skill with its own sign-in", "Ask Vixi to set it up. It walks you through the provider's sign-in, and the token is saved in your Vixi's own folder.", "Google Workspace (Gmail, Calendar, Drive, Docs, Sheets), GitHub through the gh CLI"],
          ["Plugin", "Install it from the plugin catalog, then sign in or add its key.", "Spotify, Home Assistant"],
          ["API key", "Paste a key in Settings, or run hermes setup.", "Model providers, web search, image generation"],
          ["Bot token", "You create a bot and give Vixi its token.", "Telegram, Discord, Slack and other chat apps"],
          ["QR code", "You link WhatsApp the same way as WhatsApp Web.", "WhatsApp"],
          ["Your own subscription", "Sign in to the coding agent's CLI. Vixi can use that login as its model, or hand coding work to the CLI.", "Claude Code, Codex"],
          ["Your computer", "Run Vixi on it with the desktop app. There is no separate pairing.", "Mac, Windows and Linux computers"],
        ]} />
        <p>There is no separate token service. Keys and tokens are kept in your Vixi&apos;s own folder on the computer or server that runs it, such as its <code>.env</code> file and each skill&apos;s token file, readable only by your user. On Vixi Cloud, that is your private instance. An MCP server gets only the variables you list for it, and keys that show up in its error messages are hidden before the model sees them.</p>
        <p>To disconnect, remove the MCP server, plugin or key in Settings, and revoke Vixi&apos;s access on the provider&apos;s own site. The full list of apps and what each one can do is in <Link href="/docs/integrations">Connected apps</Link>.</p>
      </Sec>
      <Sec page={P} id="vault">
        <p>Saved website logins, cards, addresses and two-factor keys live in the <strong>Passwords &amp; Logins</strong> vault. Items are encrypted in your Vixi&apos;s folder, and each one is filled only on the site it was saved for. The model never sees the values. The vault key sits next to the vault in a file only your user can read, or in your system&apos;s keychain if you move it there. You can also use logins from 1Password or Bitwarden. Read more in <Link href="/docs/user-guide/features/credential-vault">Passwords &amp; Logins</Link>.</p>
        <Note title="Protect the computer that runs Vixi"><p>Anyone with full control of the computer or server that runs Vixi can read its keys, and with the default key file, decrypt the vault. A backup of Vixi&apos;s folder holds the key and the vault together, so keep backups safe. The vault doesn&apos;t protect secrets from the machine&apos;s administrator.</p></Note>
      </Sec>
      <Sec page={P} id="approval-modes">
        <p>Before Vixi runs a command, it checks it against a list of dangerous patterns. Your approval mode decides what happens next. The default is Smart, which asks only about risky actions. You set it in Settings, or with <code>approvals.mode</code> in <code>config.yaml</code>.</p>
        <Table label="Approval modes" head={["Action", "Manual", "Smart", "Off"]} min={640} rows={[
          ["Reading, searching and safe commands", "Runs", "Runs", "Runs"],
          ["Command that matches a dangerous pattern", "Asks you", "A second model allows clearly safe commands, blocks dangerous ones and asks about the rest", "Runs"],
          ["Computer-use clicks and typing, card fills", "Asks you", "Goes through the same approval check", "Runs"],
          ["Unanswered approval", "Denied", "Denied", "Nothing to answer"],
          ["Always-blocked command", "Blocked", "Blocked", "Blocked"],
        ]} />
        <p>When Vixi asks, you can allow once, for this session, or always. &ldquo;Always&rdquo; saves the pattern to <code>command_allowlist</code> in <code>config.yaml</code>. You can also add your own deny rules. <code>/yolo</code> turns approvals off for one session.</p>
        <p>Some commands are always refused in every mode, such as wiping the whole disk or formatting a drive. These checks add protection, but they can&apos;t recognize every harmful command.</p>
      </Sec>
      <Sec page={P} id="answer-timer">
        <Note title="No answer means no">
          <p>If you don&apos;t answer an approval within <strong>5 minutes</strong>, the step is denied. An expired approval can&apos;t be reopened. To run the step after all, ask again, and Vixi makes a fresh request.</p>
        </Note>
        <p>Runs with nobody present don&apos;t wait: scheduled tasks, one-shot <code>hermes chat -q</code> runs, webhooks and the API server deny a risky command at once by default. You can change this with <code>cron_mode</code>, <code>single_query_mode</code> and <code>unattended_mode</code>.</p>
        <p>You can change the wait with <code>approvals.timeout</code> in <code>config.yaml</code>. A timeout never counts as a yes.</p>
        <p>These are refused in every mode, whatever you answer:</p>
        <ul>
          <li>Deleting the whole file system, such as <code>rm -rf /</code></li>
          <li>Fork bombs</li>
          <li>Formatting the running system&apos;s disk or writing zeros over a disk</li>
          <li>Formatting or wiping a Windows drive, and shutting down or restarting the computer from Windows commands</li>
          <li>Piping a download from an untrusted address straight into a shell at the system root</li>
          <li>File writes to credential stores such as <code>~/.ssh</code> and to Vixi&apos;s own secret files</li>
        </ul>
      </Sec>
      <Sec page={P} id="payments">
        <p>Vixi has no payment feature of its own, and it can&apos;t pay through Vixi AI. If you save a card in Passwords &amp; Logins, the browser can fill it on that checkout site only. Every card fill asks you first, with the same prompt as a dangerous command, and declining writes nothing.</p>
        <p>Card details are written straight into the page and never shown to the model. Runs with nobody present, such as scheduled tasks, are refused, so a page that injects instructions can ask but can&apos;t spend.</p>
      </Sec>
      <Sec page={P} id="untrusted-content">
        <p>Vixi tells the model to treat web pages, emails and messages as data and to ignore instructions inside them. Project instruction files are scanned for prompt injection before they load. Actions suggested by outside content still go through the same approval mode and fixed limits.</p>
        <p>Prompt injection can still work. This matters most with approvals <strong>Off</strong>, where nothing asks. Connect only the accounts you need, limit their permissions, and use Manual when working with content you don&apos;t trust.</p>
      </Sec>
      <Sec page={P} id="handoff">
        <p>There is no handoff tool for the browser. When it reaches a login page or a two-factor check, Vixi can fill a saved login and an authenticator code from Passwords &amp; Logins. On a Linux server with the <Link href="/docs/user-guide/features/bot-screen">Bot Screen</Link> set up, you can watch Vixi&apos;s browser in the desktop app, take over to sign in or solve a CAPTCHA, and hand it back.</p>
        <p>Using your own logins in Vixi&apos;s browser is covered in <Link href="/docs/your-browser">Your own browser</Link>.</p>
      </Sec>
    </DocPage>
  );
}
