import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("teams");
const P = "teams" as const;

export default function Teams() {
  return (
    <DocPage page={P}>
      <p><strong>Vixi AI for Work and Teams are not available in the current Vixi.</strong> There are no organizations, shared company knowledge, AI teammates or admin consoles. Each Vixi belongs to one person. What you can do instead is bring your own Vixi into your team&apos;s chats, decide who may talk to it, and run several named bots of your own. See <Link href="/pricing">pricing</Link> for the plans that exist.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Summarize this Slack thread.&rdquo;</li>
          <li>&ldquo;What did we decide about the launch date?&rdquo; (in a chat your Vixi is part of)</li>
          <li>&ldquo;Every Monday at 9, post a summary of last week&apos;s issues to this channel.&rdquo;</li>
          <li>&ldquo;Ask the research bot to check these numbers.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="organizations">
        <p>There are no organizations, roles, groups or verified domains in the current Vixi. You can add your Vixi to Slack, Microsoft Teams, Discord, Telegram and other chats, and choose who may talk to it with allowlists. Anyone else is ignored. In a shared chat you can also limit who may answer its approval requests. See <Link href="/docs/user-guide/messaging">Messaging</Link> and <Link href="/docs/user-guide/security#user-authorization-gateway">who can talk to Vixi</Link>.</p>
      </Sec>

      <Sec page={P} id="company-knowledge">
        <p>There are no Spaces, citations per source or access checks for each person. Your Vixi uses what it can reach: the files on its host, the chats it is in, its memory and the apps you connected.</p>
        <Diagram id="two-key-svg" title="What a shared Vixi can use" h={190}
          desc="A Vixi in a shared chat answers from everything it can reach: its files, memory and connected apps, and the chats it is part of. It doesn't check what each person may see.">
          <Box x={20} y={20} w={250} h={64} t="Its files, memory and apps" s={["Whatever you connected"]} tone="k" />
          <Box x={20} y={106} w={250} h={64} t="The chats it is part of" s={["Channels you added it to"]} tone="k" />
          <Arrow d="M272 52H340V82H377" />
          <Arrow d="M272 138H340V108H377" />
          <Box x={380} y={60} w={280} h={70} t="Used in the answer" s={["For anyone allowed to ask"]} tone="m" />
        </Diagram>
        <ul>
          <li>Anyone you allow to talk to your Vixi can ask about anything it can reach.</li>
          <li>Give a Vixi that others use only the files and connections they may all see.</li>
          <li>Vixi can search its past chats and its memory.</li>
          <li>The organization MCP server of the earlier Vixi doesn&apos;t exist.</li>
        </ul>
        <p>For your own notes and preferences, see <Link href="/docs/user-guide/features/memory">Persistent memory</Link>.</p>
      </Sec>

      <Sec page={P} id="teammates">
        <p>AI teammates with an owner, a budget and trust stages aren&apos;t in the current Vixi. The closest thing is <strong>Bot Mode</strong> in the desktop app: named bots of your own, each with its own role, model, memory and skills. They belong to you, not to an organization.</p>
        <Table label="Bot Mode" head={["What", "How it works"]} rows={[
          ["A bot", "Its own role, model, memory, skills and chat"],
          ["Routines", "Scheduled jobs that run beside its chat"],
          ["Group chats", "Several bots work on a task together and message each other"],
          ["Owner", "You. Bots run on your own Vixi"],
        ]} />
        <p>See <Link href="/docs/user-guide/bot-mode">Bot Mode</Link>. To split a big job between agents, see <Link href="/docs/user-guide/features/delegation">Delegation</Link> and <Link href="/docs/user-guide/features/kanban">Kanban</Link>.</p>
      </Sec>

      <Sec page={P} id="workflows">
        <p>Workflows with starter kits, dry runs and replays aren&apos;t in the current Vixi. For a repeatable job, save the steps as a <Link href="/docs/user-guide/features/skills">skill</Link> and run it on a <Link href="/docs/user-guide/features/cron">schedule</Link>, or start it from a <Link href="/docs/user-guide/messaging/webhooks">webhook</Link> or a chat message.</p>
      </Sec>

      <Sec page={P} id="governance">
        <ul>
          <li><strong>Policies:</strong> there are no organization policies. Each Vixi has its own approval mode: Manual, Smart or Off.</li>
          <li><strong>Approvals:</strong> in a shared chat, you can limit who may answer an approval to people you name. An unanswered request times out and nothing runs.</li>
          <li><strong>Outside content:</strong> web pages and emails can&apos;t skip the approval checks, but there are no extra rules for content from outside a company.</li>
          <li><strong>Stopping:</strong> there is no organization kill switch. You can stop a running task from the chat.</li>
          <li><strong>More controls:</strong> there is no data loss prevention, retention period or legal hold. You can limit which websites Vixi may visit.</li>
        </ul>
        <Note title="What doesn't exist"><p>SAML single sign-on, SCIM provisioning, audit log exports and organization billing aren&apos;t in the current Vixi, on Vixi Cloud or on a self-hosted server.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Vixi AI for Work and Teams are not available in the current Vixi.</li>
          <li>Allowlists decide who can talk to your Vixi, not what each person may see through it.</li>
        </ul>
        <p>Related: <Link href="/docs/security">Security model</Link>, <Link href="/docs/user-guide/messaging">Messaging</Link>, <Link href="/docs/user-guide/bot-mode">Bot Mode</Link>.</p>
      </Sec>
    </DocPage>
  );
}
