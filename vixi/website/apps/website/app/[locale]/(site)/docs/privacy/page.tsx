import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("privacy");
const P = "privacy" as const;

export default function Privacy() {
  return (
    <DocPage page={P}>
      <p>A personal agent sees a lot: your chats, files, accounts and screens. This page explains where that data lives, who receives it, and how to download or delete it. For Vixi Cloud&apos;s legal terms, retention periods and the companies involved, read the <Link href="/privacy">privacy policy</Link>.</p>

      <Sec page={P} id="where">
        <Diagram id="privacy-svg" title="Where your data lives" h={230}
          desc="Your own Vixi holds your chats, memory, files, skills, schedules, keys and saved logins, on Vixi Cloud, your computer or your server. Your Vixi account holds your sign-in, plan and usage counts. The model provider receives the parts of a conversation each request needs.">
          <Box x={20} y={20} w={200} h={190} t="Your Vixi" s={["Chats and memory", "Files and skills", "Schedules", "Keys, saved logins"]} tone="m" />
          <Box x={240} y={20} w={200} h={190} t="Your Vixi account" s={["Name, email, sign-in", "Plan and billing", "Usage counts", "Devices for alerts"]} tone="k" />
          <Arrow d="M222 115H237" />
          <Arrow d="M442 115H477" />
          <Box x={480} y={20} w={180} h={190} t="Model provider" s={["Gets what each", "request needs, to", "answer it"]} />
        </Diagram>
        <Table label="What is stored where" head={["Data", "Where", "Notes"]} min={640} rows={[
          ["Chats, memory, files, skills, schedules", "Inside your own Vixi: your Vixi Cloud instance, the app's data folder on your computer, or your server's data volumes", "No other person's Vixi can reach it"],
          ["API keys and connection tokens", "Your Vixi's configuration, on the host that runs it", <Link key="c" href="/docs/privacy-security#credentials">Kept out of your chats</Link>],
          ["Saved website logins", "Your Vixi's encrypted vault", <Link key="v" href="/docs/user-guide/features/credential-vault">Filled into the page; the model never sees them</Link>],
          ["Account: name, email, sign-in method", "Your Vixi account at app.tavix.dev", "Passwords are stored as hashes, never as text"],
          ["Card details", "Stripe, for paid Vixi Cloud plans", "They never reach our servers or your Vixi. We keep your plan and Stripe references"],
          ["Model usage", "Vixi Cloud's model proxy", "Token and request counts for your allowance, never what you wrote"],
        ]} />
      </Sec>

      <Sec page={P} id="model-provider">
        <p>To answer you, Vixi sends the model the parts of your conversation that a request needs: your message, earlier messages, what tools returned, and anything you asked it to use, such as a file, a web page or a screenshot. That happens wherever your Vixi runs.</p>
        <ul>
          <li>On Vixi Cloud, requests go through our model proxy, which forwards them to the provider and records token counts, not the content. The <Link href="/privacy">privacy policy</Link> names the companies involved.</li>
          <li>On your computer or your own server, the provider is the one you set up with your own key. With a <Link href="/docs/user-guide/local-models">local model</Link>, nothing leaves your machine for the model.</li>
          <li>If you connect Claude Code or Codex, the tasks you send them run on your account with that company.</li>
        </ul>
        <p>Vixi AI doesn&apos;t sell your data, doesn&apos;t use it for ads, and doesn&apos;t use your conversations to train AI models.</p>
      </Sec>

      <Sec page={P} id="memory">
        <p>Memory is a small set of notes about you and your work, kept inside your Vixi. Vixi saves facts you tell it and preferences it notices. You can see everything it remembers in Settings, edit or delete any entry, or ask Vixi in chat to forget something. See <Link href="/docs/user-guide/features/memory">Persistent memory</Link>.</p>
        <p>Forgetting a fact removes it from memory, but not from the chat where you said it. Delete that chat too if you want it gone.</p>
      </Sec>

      <Sec page={P} id="delete">
        <Table label="How to delete things" head={["What", "How"]} min={600} rows={[
          ["A chat", "Delete it from the chat list."],
          ["A file", "Delete it from your Vixi's files, or ask Vixi to delete it."],
          ["A memory", "Delete it in Settings, or ask Vixi to forget it."],
          ["A connected app", "Disconnect it in your Vixi's settings. Its token is removed from your Vixi's configuration."],
          ["A saved login", "Remove it in Settings, Passwords & Logins."],
          ["A device", "Sign out on that device. It stops getting alerts from your Vixi."],
          ["Your account", "Delete it at app.tavix.dev, or email support from your account email."],
        ]} />
        <p>Deleting your account erases your Vixi Cloud instance, its files and its backups within 30 days, and cancels any paid plan. Billing records are kept as long as tax law requires. Data on your own computer or server is yours to delete. Uninstalling an app removes its local data.</p>
      </Sec>

      <Sec page={P} id="export">
        <p>To get a copy of your Vixi Cloud data, sign in at <strong>app.tavix.dev</strong> and download your data. Wherever your Vixi runs, you can also save it yourself:</p>
        <ul>
          <li><strong>Everything:</strong> Settings, <Link href="/docs/user-guide/backup-and-transfer">Backup</Link>, saves your whole Vixi to one zip: memory, skills, chats, schedules, settings, and your keys and logins. Keep it private.</li>
          <li><strong>Chats:</strong> <code>hermes sessions export</code> writes them to a file. Add <code>--redact</code> to scrub keys and tokens. See <Link href="/docs/user-guide/sessions">Sessions</Link>.</li>
          <li><strong>Memory:</strong> plain Markdown files you can read and copy.</li>
        </ul>
        <p>On your computer or your own server, all of it is already in your hands, in Vixi&apos;s data folder or volumes.</p>
      </Sec>

      <Sec page={P} id="logs">
        <p>Vixi Cloud records what it needs to run, secure and bill the service: instance status, error logs, basic request logs, and usage counts (tokens, requests, which model). Usage counts never include what you wrote. You can see how much of your allowance you&apos;ve used at app.tavix.dev.</p>
        <p>Your Vixi Cloud instance is backed up regularly, encrypted, to separate storage, and backups are kept for up to 30 days. The <Link href="/privacy">privacy policy</Link> says how long logs are kept.</p>
      </Sec>

      <Sec page={P} id="self-hosted">
        <p>On your own server, your data stays on your server, and Vixi AI never receives it. You decide how long to keep it:</p>
        <ul>
          <li>Everything is in the stack&apos;s Docker volumes: the accounts database and one volume for each person&apos;s Vixi.</li>
          <li>Back up those volumes yourself. You decide where backups go and when to delete them. We can&apos;t restore them for you.</li>
          <li>Logs are Docker&apos;s container logs, on your server.</li>
          <li>Requests go to the model provider whose key you set, and to the services you connect. See <Link href="/docs/self-host">Self-host</Link>.</li>
        </ul>
        <Note title="The server's administrator can read everything"><p>Whoever controls the server and its Docker can read every person&apos;s Vixi, the accounts database and the stack&apos;s settings file with its keys. If other people use your server, tell them so. See <Link href="/docs/security#who-can-see">who can see your data</Link>.</p></Note>
      </Sec>
    </DocPage>
  );
}
