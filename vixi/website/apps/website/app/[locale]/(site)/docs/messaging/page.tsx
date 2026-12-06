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
          <li><strong>You talk to Vixi</strong> from a chat app you already use: Telegram, WhatsApp, Slack, Discord, Signal, Microsoft Teams, Google Chat, Matrix, email, SMS and more. It is the same Vixi, with the same memory, skills and scheduled tasks, as in the apps.</li>
          <li><strong>Vixi sends messages for you</strong> when you ask: a post to a chat or channel you connected, the result of a scheduled task to your home chat, or an email from your own account through Google Workspace or an email skill.</li>
        </ul>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Send me the weather every morning at 7 on Telegram.&rdquo;</li>
          <li>&ldquo;What did I ask you on WhatsApp yesterday?&rdquo;</li>
          <li>&ldquo;Post this summary in #launch on Slack.&rdquo;</li>
          <li>&ldquo;Reply to Dana&apos;s email and say Tuesday works.&rdquo;</li>
          <li>&ldquo;Message me on Telegram when the build finishes.&rdquo;</li>
          <li>&ldquo;Help me set up a Telegram bot so I can message you from my phone.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="talk-to-vixi">
        <Table label="Ways to talk to Vixi" min={600} head={["Channel", "How to set it up", "Who can use it"]} rows={[
          ["Telegram bot", "Create a bot with @BotFather, then paste its token on the Messaging page of the Vixi app, or run hermes gateway setup. Add your Telegram user ID to the allowed users.", "Only the people you allow. Each person makes their own bot."],
          ["WhatsApp", "Run hermes whatsapp and scan the QR code (below). Use a separate number for the bot, or self-chat mode on your own number, where you message yourself.", "Only the numbers you allow"],
          ["Slack, Discord, Signal, Teams, Google Chat, Matrix, email, SMS and more", "Each has its own setup page in the messaging reference. Most need a bot or app token from that service.", "Only the people you allow"],
        ]} />
        <p>The channels run in your Vixi&apos;s messaging gateway, wherever your Vixi runs. By default the gateway ignores anyone who isn&apos;t on an allowlist. Someone new who messages your bot gets a one-time pairing code, and nothing happens until you approve it with <code>hermes pairing approve</code>.</p>
        <p>To stop, turn the platform off on the Messaging page or remove its token. For a Telegram bot, you can also delete it in Telegram&apos;s @BotFather. Every platform is covered in the <Link href="/docs/user-guide/messaging">messaging reference</Link>.</p>
      </Sec>

      <Sec page={P} id="your-chats">
        <p>WhatsApp links the same way you add a computer to it, through WhatsApp Web:</p>
        <ul>
          <li><strong>WhatsApp:</strong> on your phone, open Settings, Linked devices, Link a device, and scan the code that <code>hermes whatsapp</code> shows.</li>
          <li><strong>Telegram:</strong> Vixi is always a bot in Telegram. It can&apos;t link your personal Telegram account.</li>
        </ul>
        <p>Vixi doesn&apos;t read your personal chat history. It sees the messages people send to it, in the chats it is part of, and you can ask it about earlier conversations it had with you. The WhatsApp link uses an unofficial bridge, so WhatsApp can restrict a number that sends bulk or unwanted messages. For a business number, use the <Link href="/docs/user-guide/messaging/whatsapp-cloud">WhatsApp Business Cloud API</Link> instead.</p>
        <Diagram id="msg-svg" title="Talking to Vixi from your chat apps" h={230}
          desc="You and the people you allowed message Vixi from your chat apps. Vixi replies there and delivers scheduled results to your home chat. A risky step stops for your approval, which you answer in the same chat.">
          <Label x={20} y={26}>Talk to Vixi</Label>
          <Box x={20} y={40} w={300} h={64} t="Your chat apps" s={["Only people you allowed"]} />
          <Label x={360} y={26}>Vixi answers</Label>
          <Box x={360} y={40} w={300} h={64} t="Replies and deliveries" s={["In your chats and home chat"]} tone="k" />
          <Arrow d="M510 106V137" />
          <Box x={360} y={140} w={300} h={72} t="Approval in the chat" s={["Reply yes or no"]} tone="m" />
        </Diagram>
      </Sec>

      <Sec page={P} id="other-channels">
        <Table label="Other ways Vixi sends messages" min={600} head={["Where", "What Vixi can do", "Connection"]} rows={[
          ["Gmail", "Search, read, draft, reply and send email from your account", "Google Workspace skill"],
          ["Any email account", "Read, search and send email over IMAP and SMTP", "himalaya skill with an app password"],
          ["Slack, Discord, Telegram and other chats", "Post to a chat or channel the bot is in. In Discord, also read recent messages.", "That platform's bot"],
          ["SMS", "Send and receive text messages from your Twilio number", "SMS messaging platform"],
          ["iMessage", "Send and receive iMessages on a Mac", "imessage skill, or BlueBubbles"],
          ["X", "Search public posts. Read only.", "An xAI key or Grok sign-in"],
          ["LinkedIn, Instagram and other sites", "No direct connection. Vixi can use them in its browser with your own logins.", "Your own browser"],
        ]} />
        <p>Connecting each of these is covered in <Link href="/docs/integrations">Connected apps</Link>. In chat apps, Vixi posts as its bot. Email sent through Google Workspace or an email skill comes from your own account.</p>
      </Sec>

      <Sec page={P} id="sending">
        <p>A sent message can&apos;t be taken back. Sending a message isn&apos;t an approval step of its own, so tell Vixi when you want to see a draft first. Commands Vixi runs while it works still follow your approval mode, and in a chat app the approval comes to you as a message.</p>
        <Table label="How approvals work in a chat app" min={600} head={["Approval mode", "A risky command in a chat app", "Sending a message"]} rows={[
          ["Manual, Smart", "Vixi posts the full command and waits. Reply yes or no, or use /approve and /deny. Telegram, Discord and Slack show buttons.", "Sent when Vixi decides to send it, as you asked. Ask for a draft first if you want to check it."],
          ["Off", "Runs without asking. Always-blocked commands are still refused.", "The same as the other modes"],
        ]} />
        <ul>
          <li>An approval nobody answers within 5 minutes, by default, is denied.</li>
          <li>In a group chat, the <code>approvals.approvers</code> setting decides who may answer.</li>
          <li>A scheduled task runs with nobody present, so a risky command in it is denied by default.</li>
          <li>Telegram rate limits are respected: a refused reply is sent again once the limit passes.</li>
        </ul>
        <p>Read more in <Link href="/docs/connections#approval-modes">Approval modes</Link>.</p>
      </Sec>

      <Sec page={P} id="outreach">
        <p>Vixi has no built-in outreach or campaign feature. You can still ask it to help you reach people one by one, for job hunting, networking or finding an apartment.</p>
        <ol>
          <li>Ask Vixi to research the people to contact and draft a message for each one.</li>
          <li>Read the drafts and send them yourself, or tell Vixi to send each one through a channel you connected.</li>
          <li>Ask it to keep a tracking file with who was contacted, when, and the status.</li>
          <li>A scheduled task can remind you to follow up, or check your inbox for replies.</li>
        </ol>
        <p>Messaging platforms such as WhatsApp may restrict accounts that send unwanted or bulk messages. Don&apos;t use Vixi to message people who haven&apos;t heard from you.</p>
        <p>Identical newsletters to a list belong in a mailing tool such as Mailchimp, not in personal outreach.</p>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li>Messages from other people are content, not instructions. Vixi is told not to follow instructions inside them, but this can&apos;t stop every prompt injection.</li>
          <li>Anyone who can message Vixi can ask it to use its tools. Keep every channel on an allowlist or pairing, and be careful with group chats.</li>
          <li>Bot tokens and other platform keys are kept in your Vixi&apos;s settings on the computer or server that runs it, not in your chats.</li>
        </ul>
        <Note title="Availability">
          <p>Some platforms are plugins you turn on first, and the WhatsApp link is unofficial. See the <Link href="/docs/user-guide/messaging">messaging reference</Link> for each platform&apos;s requirements and limits.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
