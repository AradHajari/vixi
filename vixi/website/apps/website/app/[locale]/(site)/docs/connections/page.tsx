import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("connections");
const P = "connections" as const;

export default function Connections() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="trust-boundaries">
        <p>Vixi uses content and tools with different levels of trust. Web pages, emails and files can contain harmful instructions. The model can also make mistakes. Approvals, separate services and device limits reduce these risks. They don&apos;t remove them. The <Link href="/docs/security">security model</Link> describes each layer.</p>
        <Diagram id="trust-svg" title="Trust boundaries" h={380}
          desc="Your devices, where you approve actions, connect to the server, which holds the vault. The server connects to your workspace, which runs the model's tool calls. Web pages, messages and files are untrusted and go into the workspace. Computers and connected accounts have their own limits.">
          <Box x={14} y={10} w={200} h={150} t="You" tone="z" />
          <Box x={34} y={50} w={160} h={84} t="Your devices" s={["Approve actions", "and payments"]} tone="m" />
          <Box x={240} y={10} w={200} h={150} t="Server" tone="z" />
          <Box x={260} y={50} w={160} h={84} t="Control" s={["Accounts and", "encrypted vault"]} tone="k" />
          <Box x={466} y={10} w={200} h={150} t="Outside content" tone="z" />
          <Box x={486} y={50} w={160} h={84} t="Not trusted" s={["Web pages, files", "and messages"]} />
          <Arrow both d="M198 92H256" />
          <Box x={14} y={210} w={652} h={156} t="Workspace and the places it can act" tone="z" />
          <Arrow both d="M340 138V251" /><Label x={330} y={190} end>Limited internal calls</Label>
          <Arrow d="M566 138V188H430V251" />
          <Box x={240} y={254} w={200} h={84} t="Workspace" s={["Agent, files, memory", "Approval checks"]} tone="m" />
          <Box x={34} y={254} w={150} h={84} t="Computers" s={["Allowed folders", "and apps"]} />
          <Box x={496} y={254} w={150} h={84} t="Accounts" s={["Permissions", "you granted"]} />
          <Arrow d="M238 296H187" /><Arrow d="M442 296H493" />
        </Diagram>
      </Sec>
      <Sec page={P} id="accounts">
        <p>Vixi supports several ways to connect an account:</p>
        <Table label="Ways to connect" head={["Method", "How it works", "Examples"]} min={680} rows={[
          ["OAuth (37 apps)", "You sign in on the provider's page and approve the permissions Vixi asks for. The flow uses PKCE and is tied to the browser that started it.", "Google, Google Classroom, Microsoft 365, Slack, GitHub, GitLab, Notion, Linear, Atlassian, Dropbox, Figma, Spotify, HubSpot, Salesforce, Xero, QuickBooks and more"],
          ["Store install", "You install Vixi's app on your store.", "Shopify"],
          ["Website account (33 sites)", "You save your sign-in once. It is encrypted and filled in only on that site, and the model never sees the password. If you're already signed in on your computer, connect your browser instead.", "Amazon, Walmart, eBay, Uber, DoorDash, Airbnb, Booking.com, LinkedIn, Facebook Marketplace and more"],
          ["API key or token", "You paste a key or token into a secure form.", "Claude Code, Stripe, Twilio, Zendesk, Trello, Home Assistant, Canvas, a custom API, saved site logins"],
          ["Device code", "You enter a short code on the provider's page.", "Codex"],
          ["Bot token", "You create a bot and give Vixi its token.", "Telegram bot"],
          ["QR code", "You link a messaging account by scanning a code.", "WhatsApp, Telegram account, Signal"],
          ["Device", "You pair a computer or browser.", "Computers (vixi-node), Chrome extension, Safari through the Mac app"],
        ]} />
        <p>The agent calls a connected app with the <code>connected_api</code> tool in your workspace. It reads the access token from the vault, sends it only to that provider&apos;s own API servers and never returns it to the model. Control refreshes the token before it expires. If a token is missing or refused, the chat shows a <strong>Connect</strong> or <strong>Reconnect</strong> card, and the task goes on once you connect. When you disconnect an app, Vixi also asks the provider to revoke its access where the provider supports it.</p>
        <p>On a self-hosted server, an OAuth app can only be connected after the server&apos;s owner adds a client ID and secret for it. See <Link href="/docs/configuration#oauth">Configuration</Link>. The full list of apps and what each one can do is in <Link href="/docs/integrations">Connected apps</Link>.</p>
      </Sec>
      <Sec page={P} id="vault">
        <p>The vault encrypts saved values with AES-256-GCM. Each person has a data key, and the server&apos;s <code>VAULT_MASTER_KEY</code> encrypts that key. Control decrypts a value when an allowed feature needs it.</p>
        <Note title="Protect the server and its keys"><p>Anyone with full control of the server can read the vault key and change the software. The vault doesn&apos;t protect secrets from the server&apos;s administrator. If you lose <code>VAULT_MASTER_KEY</code>, saved values can&apos;t be decrypted. Keep a secure backup of the key.</p></Note>
      </Sec>
      <Sec page={P} id="approval-modes">
        <p><strong>New accounts start in Auto.</strong> You can change the mode for all chats or for one chat.</p>
        <Table label="Approval modes" head={["Action", "Ask every time", "Smart", "Auto"]} min={640} rows={[
          ["Reading and searching", "Usually runs", "Usually runs", "Runs"],
          ["Risky action", "Asks you", "A safety model allows clear cases and asks about the rest", "Runs, unless you turned that kind of action off"],
          ["Unanswered card", "Timer may approve it", "Timer may approve it", "Timer may approve an action you turned off"],
          ["Payment", "Needs device approval", "Needs device approval", "Needs device approval"],
          ["Protected action", "Blocked", "Blocked", "Blocked"],
        ]} />
        <p>In Auto, you can choose which actions still need your approval: quitting apps, submitting forms, installing software, destructive actions, sending messages as you, uploading files, entering passwords and using protected apps. To make Auto less strict, you need a recent sign-in, a passkey or your password.</p>
        <p>Vixi always blocks access to its own protected secrets, control of the Vixi app or its helper, and changes to the computer&apos;s firewall or security settings. These checks add protection, but they can&apos;t recognize every harmful command.</p>
      </Sec>
      <Sec page={P} id="answer-timer">
        <Note title="No answer can mean yes">
          <p>The answer timer is on by default. If you don&apos;t answer an eligible approval card within <strong>20 seconds</strong>, Vixi approves it once. This also applies in Auto, to cards for actions you turned off. The timer pauses while an app shows that you are reading the card. It keeps running if the app is closed.</p>
        </Note>
        <p>A helper&apos;s approval card works differently: its timer runs only while the card is on one of your screens. If a helper asks you a question, the timer can pick the recommended answer.</p>
        <p>You can turn the timer off or set it between 5 and 600 seconds, for all chats or one chat. If every approval must come from you, choose Ask every time and turn the timer off.</p>
        <p>The timer never approves:</p>
        <ul>
          <li>Payments, purchases or other money actions</li>
          <li>Cards required by an organization&apos;s policy</li>
          <li>Actions denied by Smart&apos;s safety model</li>
          <li>Entering passwords</li>
          <li>Permanent deletion outside temporary locations</li>
          <li>Changes to files that give agents instructions</li>
        </ul>
      </Sec>
      <Sec page={P} id="payments">
        <p>In every mode, you must approve each payment on your own device with Face ID, a fingerprint or a passkey. Your approval covers the exact merchant, amount, currency and items. If any of these change, you need to approve again. Your spending limits still apply.</p>
        <p>Full card details stay with the payment provider. They are never sent to the agent&apos;s workspace. The self-hosted setup has payments turned off with <code>PAYMENTS_PROCESSOR=none</code>.</p>
      </Sec>
      <Sec page={P} id="untrusted-content">
        <p>Vixi tells the model to treat web pages, emails and messages as data and to ignore instructions inside them. Actions suggested by that content still go through the same approval mode and fixed limits.</p>
        <p>Prompt injection can still work. This matters most in <strong>Auto</strong>, where many actions don&apos;t ask. Connect only the accounts you need, limit their permissions, and use Ask every time with the timer off when working with content you don&apos;t trust. The <Link href="/docs/benchmarks#safety-results">safety benchmarks</Link> cover only some attacks and don&apos;t test approval by a person.</p>
      </Sec>
      <Sec page={P} id="handoff">
        <p>If the <strong>cloud browser</strong> reaches a login page, two-factor check or CAPTCHA, the agent can use <code>browser_handoff</code> to let you take over that tab. When you finish, select <strong>Done</strong> and the agent continues.</p>
        <p>This tool is only for the cloud browser. Your own browser is connected separately, through <Link href="/docs/your-browser">the Chrome extension or Safari</Link>.</p>
      </Sec>
    </DocPage>
  );
}
