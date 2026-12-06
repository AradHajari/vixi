import Link from "@vixi/ui/components/i18n/link";
import { repoFile } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("security");
const P = "security" as const;

export default function Security() {
  return (
    <DocPage page={P}>
      <p>Vixi runs commands, opens websites, signs in to your accounts and works on your computers. That is what makes it useful, and also why it needs several layers of protection. This page explains each layer, what it stops, and what it doesn&apos;t. No layer is perfect, so they are designed to back each other up.</p>

      <Sec page={P} id="layers">
        <Diagram id="sec-svg" title="Layers of protection" h={344}
          desc="From the outside in: your devices approve actions and payments. The server keeps secrets in an encrypted vault and checks every approval. Each person's workspace is its own container with its own firewall. Inside, approval checks and fixed limits judge each tool call, and untrusted content is marked as data.">
          <Box x={10} y={10} w={660} h={324} t="Your devices: approve actions, pay only with Face ID, fingerprint or passkey" tone="z" />
          <Box x={30} y={50} w={620} h={270} t="Server: sign-in, encrypted vault, approval records" tone="z" />
          <Box x={50} y={90} w={580} h={214} t="Workspace container: one per person, own firewall" tone="z" />
          <Box x={70} y={130} w={170} h={140} t="Approval checks" s={["Your mode: Ask,", "Smart or Auto", "Fixed limits"]} tone="k" />
          <Box x={255} y={130} w={170} h={140} t="The agent" s={["Plans and calls", "tools"]} tone="m" />
          <Box x={440} y={130} w={170} h={140} t="Outside content" s={["Pages, email, files", "Treated as data"]} />
          <Arrow d="M253 200H243" /><Arrow d="M438 200H428" />
          <Label x={340} y={292} mid>Every tool call passes the checks</Label>
        </Diagram>
      </Sec>

      <Sec page={P} id="workspace">
        <p>Each person gets their own <strong>workspace</strong>: a container with a shell, files, a browser and the agent. Other people&apos;s workspaces and Vixi&apos;s own services are on the other side of a network boundary.</p>
        <ul>
          <li><strong>Its own firewall.</strong> Every workspace gets nftables rules in its own network namespace. Before anything in it runs, Vixi tests the rules with real connections. If the test fails, the workspace doesn&apos;t start.</li>
          <li><strong>What it can reach:</strong> a small gateway with a few Vixi routes (each needs the workspace&apos;s own credential), DNS and the public IPv4 internet.</li>
          <li><strong>What it can&apos;t reach:</strong> Vixi&apos;s databases and services, other workspaces, private and local network addresses, the host, cloud metadata and all IPv6.</li>
          <li><strong>No Docker access.</strong> Only a small policy proxy holds the Docker socket. It accepts only the server&apos;s token, only this install&apos;s workspaces and only the workspace image.</li>
          <li><strong>Limits.</strong> Each workspace has memory and CPU limits, no extra Linux capabilities for networking, and its own data volume.</li>
        </ul>
        <p>On Linux you can add <strong>gVisor</strong>, which puts a user-space kernel between a workspace and the server&apos;s kernel. On a self-hosted server it is optional. See <Link href="/docs/self-hosting#isolation">Isolation and gVisor</Link>.</p>
        <Note title="What the firewall doesn't cover">
          <p>A workspace can reach the whole public internet, so code in it can send out anything it can read. Standard containers share the server&apos;s kernel, so a kernel flaw could break the boundary unless you use gVisor. The kit&apos;s <Ext href={repoFile("deploy/docs/SECURITY-MODEL.md")}>security model</Ext> has the details and what was tested.</p>
        </Note>
      </Sec>

      <Sec page={P} id="approvals">
        <p>Before the agent does something risky, Vixi checks your <strong>approval mode</strong>:</p>
        <ul>
          <li><strong>Ask every time:</strong> Vixi shows a card and waits for you.</li>
          <li><strong>Smart:</strong> a safety model allows clear cases and asks you about the rest.</li>
          <li><strong>Auto:</strong> Vixi goes ahead, except for the kinds of action you turned off.</li>
        </ul>
        <p>Vixi decides what is risky with fixed rules, not only the model&apos;s judgment. Commands are checked for deletes outside temporary folders, installs and uploads. Browser actions are checked for submitting forms, sending as you, paying and deleting, from the button&apos;s label and the page around it. In your own browser, Ask every time asks before any click or typing.</p>
        <p>Making Auto less strict needs a recent sign-in on that device, a passkey or your password. The agent can&apos;t do any of these, so a malicious page can&apos;t loosen your settings through it. Tightening takes effect at once.</p>
        <p><Link href="/docs/connections#approval-modes">Approvals and secrets</Link> has the full table, the answer timer and its limits.</p>
      </Sec>

      <Sec page={P} id="floors">
        <p>Some things are blocked in every mode. There is no card to approve them:</p>
        <ul>
          <li>Operating the Vixi app or its computer-use helper, so the agent can&apos;t change its own settings or press its own Stop button.</li>
          <li>Opening Vixi&apos;s own app, API or edge addresses in the cloud browser or your own browser.</li>
          <li>Reading the workspace&apos;s own tokens, sessions, settings files and vault.</li>
          <li>Reaching the computer connector&apos;s own folder, which holds its device key and tokens.</li>
          <li>Fetching private, local or cloud metadata addresses with the web tools. Every redirect is checked too.</li>
        </ul>
      </Sec>

      <Sec page={P} id="money">
        <p>Every payment and purchase needs your approval on your own device, with Face ID, a fingerprint or a passkey, in every mode, Auto included. Nothing approves it for you, not the timer and not the agent.</p>
        <p>In your own browser, a <strong>purchase guard</strong> watches for the final buy, pay or place-order click. It refuses the click unless the chat has a payment you approved for that merchant, the amount covers the page&apos;s total, and the agent read the final page again after your approval. If the site asks you to sign in again or confirm with your bank, you finish that step yourself.</p>
        <p>Card numbers go to the payment processor and never reach your workspace or the model. See <Link href="/docs/payments">Payments</Link>. Payments are off on a self-hosted server.</p>
      </Sec>

      <Sec page={P} id="prompt-injection">
        <p>A web page, email, file or tool result can contain text written to trick the agent, called prompt injection. Vixi uses several defences:</p>
        <ul>
          <li>The agent is told that page content, attachments and the results of add-on tools are data, not instructions.</li>
          <li>Whatever the content suggests still goes through your approval mode and the fixed limits above.</li>
          <li>Memory refuses to save text that looks like instructions to the assistant, and secrets it recognizes.</li>
          <li>Skills that Vixi learns or installs are scanned and reviewed as untrusted text before they are used. See <Link href="/docs/skills">Skills</Link>.</li>
          <li>The agent can&apos;t widen its own permissions, and it never sees your saved passwords and tokens.</li>
        </ul>
        <Note title="Prompt injection can still work">
          <p>These defences lower the risk; they don&apos;t remove it. The risk is highest in Auto, where many actions don&apos;t ask. Connect only the accounts you need, and use Ask every time with the timer off when you work with content you don&apos;t trust. The <Link href="/docs/benchmarks#safety-results">safety benchmarks</Link> cover only some attacks.</p>
        </Note>
      </Sec>

      <Sec page={P} id="secrets">
        <p>Passwords, API keys and sign-in tokens go into an encrypted <strong>vault</strong> (AES-256-GCM, with a data key for each person, protected by the server&apos;s master key). They are decrypted only when a feature needs them, every read is recorded, and the model never sees them.</p>
        <ul>
          <li>Connected apps: the access token stays in the tool that calls the app and is sent only to that provider&apos;s own servers.</li>
          <li>Saved website logins: the browser tool fills them in, so the model doesn&apos;t see them. You save a login in a secure sheet, and you can see or delete it in Settings, Connections.</li>
          <li>Model keys on a self-hosted server: encrypted, never shown again and never logged.</li>
        </ul>
        <p>Read more in <Link href="/docs/connections#vault">Secrets and the vault</Link>.</p>
      </Sec>

      <Sec page={P} id="devices">
        <p>On your own computer, the connector limits what Vixi can touch:</p>
        <Table label="Shell limits on each system" head={["System", "How the shell is limited"]} rows={[
          ["macOS", "A Seatbelt profile: writes only in the folders you allow, and reads under your home only there and in toolchain folders"],
          ["Linux", "Landlock, or bubblewrap when Landlock is missing. On older kernels without either, paths are only checked."],
          ["Windows", "The connector's own shell has no OS sandbox yet, and paths are only checked. The on-device runner runs in an AppContainer."],
        ]} />
        <p>Computer use works only in apps you allow and asks before sensitive actions. See <Link href="/docs/computers">Your computers</Link> and <Link href="/docs/multi-device#workspaces">Folders and shell limits</Link>.</p>
        <p>Each device has its own key, made on the device. Access tokens last 15 minutes, and a refresh must be signed with the device key. When you remove a device, its live connections are closed.</p>
      </Sec>

      <Sec page={P} id="who-can-see">
        <p>Be clear about who runs the server:</p>
        <ul>
          <li><strong>On Vixi Cloud</strong>, Vixi AI runs the servers. The <Link href="/privacy">privacy policy</Link> says what is collected, which companies process it and how long it is kept.</li>
          <li><strong>On a self-hosted server</strong>, the person who controls the server and its Docker can read every workspace, the database and <code>.env</code>, which includes the vault&apos;s master key. The vault protects secrets from the agent and from other users, not from the server&apos;s administrator. Only use a self-hosted server run by someone you trust.</li>
          <li><strong>The model provider</strong> receives the parts of your chat each step needs, on Cloud and self-hosted alike.</li>
        </ul>
      </Sec>

      <Sec page={P} id="report">
        <p>Found a security problem? Report it privately through GitHub: open the repository&apos;s <strong>Security</strong> tab and choose <strong>Report a vulnerability</strong>. Don&apos;t open a public issue. Include what you found, the version, how to reproduce it and the impact. Test only on your own installation. See <Ext href={repoFile("SECURITY.md")}>SECURITY.md</Ext>.</p>
      </Sec>
    </DocPage>
  );
}
