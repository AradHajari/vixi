import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("security");
const P = "security" as const;

export default function Security() {
  return (
    <DocPage page={P}>
      <p>Vixi runs commands, opens websites, signs in to your accounts and can work on your computer. That is what makes it useful, and also why it needs several layers of protection. This page explains each layer, what it stops, and what it doesn&apos;t. No layer is perfect, so they are designed to back each other up. The full technical reference is upstream&apos;s <Link href="/docs/user-guide/security">security guide</Link>.</p>

      <Sec page={P} id="layers">
        <Diagram id="sec-svg" title="Layers of protection" h={344}
          desc="From the outside in: only your account can sign in to your Vixi. Keys and saved logins stay on the host that runs it. On Vixi Cloud, each person's Vixi is its own container behind a firewall. Inside, dangerous-command checks, your approval mode and an always-on blocklist judge each command, and outside content can't skip them.">
          <Box x={10} y={10} w={660} h={324} t="Your account: only you can sign in to your Vixi" tone="z" />
          <Box x={30} y={50} w={620} h={270} t="Its host: keys in its config, logins in an encrypted vault" tone="z" />
          <Box x={50} y={90} w={580} h={214} t="Vixi Cloud: one container per person, own firewall rules" tone="z" />
          <Box x={70} y={130} w={170} h={140} t="Approval checks" s={["Your mode: Manual,", "Smart or Off", "Always-on blocklist"]} tone="k" />
          <Box x={255} y={130} w={170} h={140} t="The agent" s={["Plans and calls", "tools"]} tone="m" />
          <Box x={440} y={130} w={170} h={140} t="Outside content" s={["Pages, email, files", "Can't skip the checks"]} />
          <Arrow d="M253 200H243" /><Arrow d="M438 200H428" />
          <Label x={340} y={292} mid>Every command passes the checks</Label>
        </Diagram>
      </Sec>

      <Sec page={P} id="workspace">
        <p>On Vixi Cloud, each person gets their own <strong>Vixi</strong>: a separate agent in its own container, with its own storage, on its own web address. Other people&apos;s Vixis are on the other side of a network boundary.</p>
        <ul>
          <li><strong>Only you can sign in.</strong> Your Vixi accepts only your Vixi account, so even another signed-in Vixi user can&apos;t open it.</li>
          <li><strong>gVisor.</strong> Vixi Cloud containers run under gVisor, which puts a user-space kernel between your Vixi and the server&apos;s kernel.</li>
          <li><strong>Firewall rules.</strong> Containers can&apos;t reach each other or the server itself. They can reach the sign-in and routing service, the model proxy and the public internet.</li>
          <li><strong>Limits.</strong> Each container has memory and CPU limits and its own data volume.</li>
        </ul>
        <p>On your own server, the stack uses the same setup, and gVisor is on when Docker has it installed. See <Link href="/docs/self-host">Self-host</Link>. On your computer, the desktop app runs Vixi as you, with no container, unless you choose a container for its commands.</p>
        <Note title="What the firewall doesn't cover">
          <p>Your Vixi can reach the whole public internet, so code in it can send out anything it can read. Keep what you connect to what Vixi needs. Upstream&apos;s guide covers <Link href="/docs/user-guide/security#container-isolation">container isolation</Link> in detail.</p>
        </Note>
      </Sec>

      <Sec page={P} id="approvals">
        <p>Before Vixi runs a command, it checks it against a list of known dangerous patterns, such as recursive deletes, writes to system folders, stopping services, or piping a download into a shell. What happens next depends on your <strong>approval mode</strong>:</p>
        <ul>
          <li><strong>Manual:</strong> Vixi stops and asks you before every flagged command.</li>
          <li><strong>Smart:</strong> a separate model reviews the flagged command and is told to ignore any instructions hidden in it. Safe commands go ahead, dangerous ones are blocked, uncertain ones come to you. This is the default: Vixi asks only about risky actions.</li>
          <li><strong>Off:</strong> no prompts. Use it only for trusted, isolated setups.</li>
        </ul>
        <p>The checks are fixed rules, not only the model&apos;s judgment. They also flag commands that upload a secret, and hidden Unicode characters that would make the command you approve differ from the one that runs.</p>
        <p>If nobody answers, the request times out and the command doesn&apos;t run. Scheduled tasks have nobody to ask, so a flagged command in one is blocked by default. See <Link href="/docs/user-guide/security#dangerous-command-approval">Dangerous command approval</Link>.</p>
      </Sec>

      <Sec page={P} id="floors">
        <p>Some things are blocked in every mode, Off included. There is no card to approve them:</p>
        <ul>
          <li>Commands that wipe a disk or the whole file system, format a drive, or start a fork bomb.</li>
          <li>Writing to your SSH keys, cloud credentials and other system credential files.</li>
          <li>Writing to Vixi&apos;s own secret files: its keys file, its vault and saved sign-ins.</li>
          <li>Reading <code>.env</code> files, so the agent can&apos;t read keys back out of them.</li>
          <li>Fetching private, local or cloud metadata addresses with the web and browser tools. Every redirect is checked too.</li>
        </ul>
      </Sec>

      <Sec page={P} id="money">
        <p>Vixi doesn&apos;t make payments for you yet.</p>
        <p>If you pay for a Vixi Cloud plan, you enter your card only in Stripe&apos;s secure forms. Card numbers go to Stripe and never reach our servers, your Vixi or the model.</p>
        <p>See <Link href="/docs/payments">Payments</Link> and <Link href="/pricing">Pricing</Link>.</p>
      </Sec>

      <Sec page={P} id="prompt-injection">
        <p>A web page, email, file or tool result can contain text written to trick the agent, called prompt injection. Vixi uses several defences:</p>
        <ul>
          <li>Whatever the content suggests still goes through your approval mode and the always-on blocklist above.</li>
          <li>Project files that shape Vixi&apos;s instructions, such as <code>AGENTS.md</code>, are scanned for injection before they are used.</li>
          <li>Memory refuses entries that look like prompt injection or try to send out credentials.</li>
          <li>Skills installed from a hub are security-scanned first. See <Link href="/docs/user-guide/features/skills">Skills</Link>.</li>
          <li>The agent never sees your saved website passwords. They are filled straight into the page.</li>
        </ul>
        <Note title="Prompt injection can still work">
          <p>These defences lower the risk; they don&apos;t remove it. The risk is highest with approvals Off. Connect only the accounts you need, and use Manual when you work with content you don&apos;t trust.</p>
        </Note>
      </Sec>

      <Sec page={P} id="secrets">
        <p>API keys and connection tokens are stored in your Vixi&apos;s configuration, not in your chats. They stay on the host that runs your Vixi. On Vixi Cloud that host is your private instance, which no other user can reach.</p>
        <ul>
          <li>Saved website logins: kept encrypted in the <Link href="/docs/user-guide/features/credential-vault">vault</Link> and filled into the page, so the model doesn&apos;t see them. You can see or remove them in Settings, Passwords &amp; Logins.</li>
          <li>MCP servers: they get only the keys you give them, and keys in their error messages are replaced before the model sees them.</li>
          <li>Models on Vixi Cloud: your Vixi uses its own key for our model proxy. The provider&apos;s master key never reaches your Vixi.</li>
        </ul>
        <p>Read more in <Link href="/docs/privacy-security#credentials">Keys and credentials</Link>.</p>
      </Sec>

      <Sec page={P} id="devices">
        <p>Where Vixi&apos;s commands run depends on where your Vixi runs:</p>
        <Table label="Where commands run" head={["Where Vixi runs", "Where its commands run"]} rows={[
          ["Vixi Cloud", "Inside your Vixi's own container, under gVisor"],
          ["Your computer", "On that computer, as your user. The approval checks apply. You can choose a Docker container for commands instead."],
          ["Your server", "Inside each person's own container. gVisor is used when Docker has it."],
        ]} />
        <p>On the desktop app, computer use lets Vixi see and operate apps on your computer, only if you allow it, and you can stop it at any time. See <Link href="/docs/user-guide/features/computer-use">Computer use</Link> and <Link href="/docs/desktop">Desktop apps</Link>.</p>
        <p>The apps sign in to your Vixi account in the system browser, never inside the app, and their sign-in tokens rotate. If you turn on Face ID or a fingerprint for approvals, the check happens on your device.</p>
      </Sec>

      <Sec page={P} id="who-can-see">
        <p>Be clear about who runs the host:</p>
        <ul>
          <li><strong>On Vixi Cloud</strong>, Vixi AI runs the servers. The <Link href="/privacy">privacy policy</Link> says what is collected, which companies process it and how long it is kept.</li>
          <li><strong>On a self-hosted server</strong>, the person who controls the server and its Docker can read every person&apos;s Vixi, the accounts database and the stack&apos;s settings file with its keys. Only use a self-hosted server run by someone you trust.</li>
          <li><strong>On your computer</strong>, anyone who can use your user account can read Vixi&apos;s data folder.</li>
          <li><strong>The model provider</strong> receives the parts of a conversation each request needs, wherever Vixi runs.</li>
        </ul>
      </Sec>

      <Sec page={P} id="report">
        <p>Found a security problem? Email <a href="mailto:security@tavix.dev">security@tavix.dev</a> with the steps to reproduce it. Don&apos;t open a public issue, and please give us a reasonable time to fix it before you share it. We reply within three business days. Test only on your own installation. Problems in Hermes Agent itself can also go to Nous Research; see its <Ext href="https://github.com/NousResearch/hermes-agent/blob/main/SECURITY.md">SECURITY.md</Ext>.</p>
      </Sec>
    </DocPage>
  );
}
