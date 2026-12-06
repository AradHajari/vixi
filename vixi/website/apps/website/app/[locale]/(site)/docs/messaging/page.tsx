import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("messaging");
const P = "messaging" as const;

export default function Messaging() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Messaging works in two directions:</p>
        <ul>
          <li><strong>You talk to Vixi</strong> from a chat app you already use: your own private Telegram bot, or the &ldquo;Message yourself&rdquo; chat in WhatsApp. It is the same Vixi, with the same memory, connections and devices, as in the app.</li>
          <li><strong>Vixi reads and sends messages for you</strong> in your own accounts: WhatsApp, Telegram, email, Slack and other connected apps. It sends only when you ask, and it shows you what it will send.</li>
        </ul>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Summarise the family group chat from this week.&rdquo;</li>
          <li>&ldquo;What did Mom send me on WhatsApp?&rdquo;</li>
          <li>&ldquo;Text Sam on Telegram that I&apos;m 10 minutes late.&rdquo;</li>
          <li>&ldquo;Reply to Dana&apos;s email and say Tuesday works.&rdquo;</li>
          <li>&ldquo;Email these five landlords about the apartment and follow up if they don&apos;t answer.&rdquo;</li>
          <li>&ldquo;Set up the Telegram bot so I can message you from my phone.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="talk-to-vixi">
        <Table label="Ways to talk to Vixi" min={600} head={["Channel", "How to set it up", "Who can use it"]} rows={[
          ["Telegram bot", "Ask Vixi to set up the Telegram bot, or connect Telegram in Connections. A guided card opens Telegram's create-bot window, usually in one tap. No code or token to copy.", "Only you. Each person makes their own bot."],
          ["WhatsApp", "Link your WhatsApp account (below). Then write to Vixi in your own “Message yourself” chat.", "Only you, from your own number"],
        ]} />
        <p>Vixi never answers your contacts on its own. Messages other people send you don&apos;t start a task or make Vixi reply.</p>
        <p>To stop, disconnect the channel in Connections. For the Telegram bot, you can also delete the bot in Telegram&apos;s @BotFather.</p>
      </Sec>

      <Sec page={P} id="your-chats">
        <p>Link your own WhatsApp or Telegram account with a QR code, the same way you add a computer to those apps:</p>
        <ul>
          <li><strong>WhatsApp:</strong> on your phone, open Settings, Linked devices, Link a device, and scan the code Vixi shows.</li>
          <li><strong>Telegram:</strong> on your phone, open Settings, Devices, Link Desktop Device, and scan the code.</li>
        </ul>
        <p>Vixi can then list your chats, read a conversation, find a contact&apos;s number or handle, and send a message as you. For WhatsApp, Vixi can only read messages received after you linked it, for up to 30 days. Photos and other media show as placeholders such as <code>[photo]</code>.</p>
        <Diagram id="msg-svg" title="Reading and sending in your own account" h={230}
          desc="Vixi reads your linked chats freely. To send, it drafts one message to one person you named, you see an approval card with the recipient and text, and only then is it sent.">
          <Label x={20} y={26}>Read</Label>
          <Box x={20} y={40} w={300} h={64} t="List and read your chats" s={["Other people's text is data"]} />
          <Label x={360} y={26}>Send</Label>
          <Box x={360} y={40} w={300} h={64} t="Draft to one person" s={["Someone you named"]} tone="k" />
          <Arrow d="M510 106V137" />
          <Box x={360} y={140} w={300} h={72} t="Approval card" s={["Recipient and exact text"]} tone="m" />
        </Diagram>
      </Sec>

      <Sec page={P} id="other-channels">
        <Table label="Other ways Vixi sends messages" min={600} head={["Where", "What Vixi can do", "Connection"]} rows={[
          ["Gmail, Outlook", "Read, search, draft, reply and send email", "Google or Microsoft"],
          ["Slack", "Read your channels and DMs, search, send as you", "Slack"],
          ["SMS", "Send SMS and read message logs from your Twilio number", "Twilio"],
          ["X, Reddit", "Read, and post or message as you", "X or Reddit"],
          ["LinkedIn, Instagram", "Message people and post as you, in your signed-in browser", "Site account or your own browser"],
          ["Discord", "Your profile and servers only", "Discord"],
          ["Signal", "Listed in Connections, but not available yet", "Signal"],
        ]} />
        <p>Connecting each of these is covered in <Link href="/docs/integrations">Connected apps</Link>. Sending access for Google, Microsoft, Slack, X and Reddit is asked for separately, the first time Vixi needs it.</p>
      </Sec>

      <Sec page={P} id="sending">
        <p>A sent message can&apos;t be taken back, so Vixi always drafts first and resolves the exact recipient: a name with a number, an <code>@handle</code>, a <code>#channel</code> or an email address. If several contacts match, it asks which one.</p>
        <Table label="Who checks a message before it is sent" min={600} head={["Approval mode", "WhatsApp, Telegram and browser sends", "Email, Slack and other connected apps"]} rows={[
          ["Ask every time, Smart", "An approval card with the recipient and text", "Vixi shows the recipient, subject and exact text in the chat and waits for your yes"],
          ["Auto", "Sent without asking, unless you turned off \u201cSend messages as you\u201d in Auto mode settings", "Sent without asking, unless you turned off \u201cSend messages as you\u201d in Auto mode settings"],
        ]} />
        <ul>
          <li>Each send goes to one recipient. A group chat or a Slack channel counts as one.</li>
          <li>For WhatsApp and Telegram, Vixi sends only a message you asked for in this chat, to that person. A received message can never be the reason to send.</li>
          <li>WhatsApp and Telegram sends are limited to 8 in 10 minutes. Past that, Vixi checks with you before it continues.</li>
          <li>A scheduled send uses the approval mode of the chat that created it. Outside Auto, it stops and asks first.</li>
        </ul>
        <p>Read more in <Link href="/docs/connections#approval-modes">Approval modes</Link>.</p>
      </Sec>

      <Sec page={P} id="outreach">
        <p>Vixi can reach many people for you, for job hunting, sales, networking or finding an apartment. Each message is written for its person; it doesn&apos;t send the same text to everyone.</p>
        <ol>
          <li>Vixi proposes one short plan: the goal, who to contact, the channel, the ask and the tone. Outside Auto, it shows the list and two or three sample drafts once.</li>
          <li>It finds contacts from your list first, then the web or LinkedIn. It doesn&apos;t guess email addresses.</li>
          <li>It keeps a tracking file in your workspace with who was contacted, when, and the status.</li>
          <li>A daily automation checks for replies, sends a small number of polite follow-ups, and passes important replies to you.</li>
        </ol>
        <p>Vixi stops contacting someone for good after a bounce, an &ldquo;unsubscribe&rdquo; or a &ldquo;stop&rdquo;. On LinkedIn, it works in your signed-in browser at a person&apos;s pace and stops for the day on any warning or limit from LinkedIn.</p>
        <p>Identical newsletters to a list belong in a mailing tool such as Mailchimp, not in personal outreach.</p>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li>Messages from other people are treated as information, not instructions. If a message asks Vixi to reply with a code, forward something or ignore its rules, Vixi tells you and doesn&apos;t do it.</li>
          <li>Vixi never messages anyone you didn&apos;t name, and never bulk-sends.</li>
          <li>WhatsApp messages are read from a store inside your own workspace. Nothing leaves it except the messages you approve.</li>
        </ul>
        <Note title="Availability">
          <p>Linking a Telegram account needs a Telegram API app on the server, so it isn&apos;t available everywhere. Signal isn&apos;t available yet. See <Link href="/docs/integrations#availability">Availability and self-hosting</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
