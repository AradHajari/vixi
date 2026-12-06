import Link from "@vixi/ui/components/i18n/link";
import { repoFile } from "@/components/docs/constants";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("privacy");
const P = "privacy" as const;

export default function Privacy() {
  return (
    <DocPage page={P}>
      <p>A personal agent sees a lot: your chats, files, accounts and screens. This page explains where that data lives, who receives it, and how to download or delete it. For Vixi Cloud&apos;s legal terms, retention periods and the companies involved, read the <Link href="/privacy">privacy policy</Link>.</p>

      <Sec page={P} id="where">
        <Diagram id="privacy-svg" title="Where your data lives" h={230}
          desc="Your workspace volume holds chats, memory, files and learned skills. The server's database holds your account, devices, connections, settings, approvals and the encrypted vault. The model provider receives the parts of a chat each step needs.">
          <Box x={20} y={20} w={200} h={190} t="Your workspace" s={["Chats", "Memory", "Files", "Learned skills"]} tone="m" />
          <Box x={240} y={20} w={200} h={190} t="Server database" s={["Account and devices", "Connections, settings", "Approvals, activity log", "Encrypted vault"]} tone="k" />
          <Arrow d="M222 115H237" />
          <Arrow d="M442 115H477" />
          <Box x={480} y={20} w={180} h={190} t="Model provider" s={["Gets what each", "step needs, to", "answer it"]} />
        </Diagram>
        <Table label="What is stored where" head={["Data", "Where", "Notes"]} min={640} rows={[
          ["Chats, memory, learned skills", "Your workspace's own volume", "No other person's workspace can reach it"],
          ["Files you upload or Vixi makes", "Your workspace, and the server's file store", <Link key="f" href="/docs/files">Files and documents</Link>],
          ["Account, devices, settings, approvals", "The server's database", "Passwords are stored as hashes, never as text"],
          ["Passwords, keys and sign-in tokens", "The encrypted vault", <Link key="v" href="/docs/connections#vault">Never shown to the model</Link>],
          ["Card details", "The payment processor (Vixi Cloud only)", "Only a reference, brand, last four digits and expiry are kept"],
          ["What the agent did on your computer", "That computer", "The connector's activity log records actions, not screenshots"],
        ]} />
      </Sec>

      <Sec page={P} id="model-provider">
        <p>To answer you, Vixi sends the model the parts of your chat that the current step needs: your message, earlier messages, what tools returned, and anything you asked it to use, such as a file, a web page, a calendar event or a screenshot. That happens on Vixi Cloud and on your own server.</p>
        <ul>
          <li>On Vixi Cloud, the <Link href="/privacy">privacy policy</Link> names the providers and their terms.</li>
          <li>On your own server, the provider is the one you set up. With Ollama, nothing leaves your server for the model.</li>
          <li>If you connect Claude Code or Codex, coding tasks you send them run on your account with that company.</li>
        </ul>
        <p>Vixi AI doesn&apos;t sell your data, doesn&apos;t use it for ads, and doesn&apos;t use your conversations to train AI models.</p>
      </Sec>

      <Sec page={P} id="memory">
        <p>Memory is a set of readable notes about you, kept in your workspace. Facts marked sensitive only come up when your request is about them, never in shared chats. You can read, edit, move or delete any fact in the app, ask Vixi to forget it, or reset memory. A reset can be undone for a short time. See <Link href="/docs/memory">Memory</Link>.</p>
        <p>Forgetting a fact removes it from memory and its search data, but not from the chat where you said it. Delete that chat too if you want it gone.</p>
      </Sec>

      <Sec page={P} id="delete">
        <Table label="How to delete things" head={["What", "How"]} min={600} rows={[
          ["A chat", "Delete it from the chat list."],
          ["A file", "Delete it in Files. You can undo it for one hour, then it is removed. Public links to it stop working."],
          ["A memory fact", "Delete it in the memory view, or ask Vixi to forget it."],
          ["A connected app", "Disconnect it in Connections. Vixi also asks the provider to revoke its access where the provider supports that."],
          ["A saved login or secret", "Delete it in Settings."],
          ["A device", "Remove it in Settings. It is signed out and its live connections close."],
          ["Your account", "Settings, Delete account. Type your email and confirm with your password or an emailed code."],
        ]} />
        <p>Deleting your account stops your workspace and removes its volume and its backups, your vault, connections, files, devices and settings. A few records are kept without personal details, such as payment and invoice records that the law requires and the audit log&apos;s IDs. If you own a team with other people in it, make someone else an owner first.</p>
      </Sec>

      <Sec page={P} id="export">
        <p>To get a copy of your data, open <strong>Settings</strong> and choose <strong>Download your data</strong>. Vixi builds one zip in the background and tells you when it&apos;s ready. It contains:</p>
        <ul>
          <li>your account, settings, devices and connections (never their secrets)</li>
          <li>your activity and payment history</li>
          <li>your chats, memory and learned skills</li>
          <li>your uploaded files, up to 100 MB. Larger collections are listed instead.</li>
        </ul>
        <p>The download stays available for 7 days. You can ask for up to 3 an hour. Memory can also be exported on its own as Markdown or JSON from the memory view, and imported again.</p>
      </Sec>

      <Sec page={P} id="logs">
        <p>The server records what it needs to run, secure and bill the service: an activity log of sign-ins, approvals and changes to your account, and usage counts (tokens, requests, which model). Usage counts never include what you wrote. You can see your own activity in the app.</p>
        <p>Backups copy your workspace and the database. On Vixi Cloud, the <Link href="/privacy">privacy policy</Link> says how long logs and backups are kept.</p>
      </Sec>

      <Sec page={P} id="self-hosted">
        <p>On your own server, your data stays on your server, and you decide how long to keep it:</p>
        <ul>
          <li>Everything is in this install&apos;s Docker volumes: the database, uploaded files and one volume per person.</li>
          <li><code>./vixi-ctl.sh backup</code> copies all of it, secrets included. You decide where backups go and when to delete them.</li>
          <li>Logs are Docker&apos;s container logs. The kit keeps up to five 10 MB files per service.</li>
          <li>Phone push notifications and payments are off, so no push or payment service receives anything.</li>
        </ul>
        <Note title="The server's administrator can read everything"><p>Whoever controls the server and its Docker can read every workspace, the database and the vault&apos;s master key. If other people use your server, tell them so. See <Link href="/docs/security#who-can-see">who can see your data</Link> and the kit&apos;s <Ext href={repoFile("deploy/docs/SECURITY-MODEL.md")}>security model</Ext>.</p></Note>
      </Sec>
    </DocPage>
  );
}
