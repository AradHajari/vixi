import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("shopify");
const P = "shopify" as const;

export default function Shopify() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p><strong>Shopify store management isn&apos;t in the current Vixi.</strong> The store engine of the earlier Vixi, with its store approvals and change history, hasn&apos;t been rebuilt.</p>
        <p>Vixi can still help with store work that doesn&apos;t need store access, such as writing product text or reading an export you share. If you want it to work in a store, you add the tools yourself, such as an MCP server. Everything Vixi runs still goes through your approval mode.</p>
        <Diagram id="shop-engine-svg" title="How store work fits today" h={180}
          desc="Vixi in the chat, and coding agents it runs, have no built-in store connection. Store access only comes from tools you add, such as an MCP server, and those tools run under your approval mode.">
          <Box x={20} y={20} w={190} h={60} t="Vixi in the chat" />
          <Box x={20} y={100} w={190} h={60} t="Your coding agents" s={["Claude Code, Codex"]} />
          <Arrow d="M212 50H247" /><Arrow d="M212 130H247" />
          <Box x={250} y={20} w={190} h={140} t="Tools you add" s={["An MCP server", "Your approval mode", "No built-in engine"]} tone="m" />
          <Arrow d="M442 90H477" />
          <Box x={480} y={50} w={180} h={80} t="Your store" s={["With the access", "you give it"]} tone="k" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Write product descriptions for these five items.&rdquo;</li>
          <li>&ldquo;Here&apos;s last week&apos;s order export. Which products sold best?&rdquo;</li>
          <li>&ldquo;Write alt text for these product photos.&rdquo;</li>
          <li>&ldquo;Draft an email to customers about the weekend sale.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <p>There is no Shopify entry in the current Vixi. To give Vixi access to a store, you can:</p>
        <ul>
          <li><strong>Add an MCP server</strong> that talks to your store. See <Link href="/docs/user-guide/features/mcp">MCP</Link>.</li>
          <li><strong>Install a skill.</strong> Shopify publishes its own agent skills, and Vixi&apos;s skills hub lists them. See <Link href="/docs/user-guide/features/skills">Skills</Link>.</li>
        </ul>
        <p>You choose what access these tools get. Give them only the permissions the job needs.</p>
      </Sec>

      <Sec page={P} id="areas">
        <Table label="What Vixi can do for a store today" min={560} head={["Area", "In the current Vixi"]} rows={[
          ["Reading the store", "Not built in. Share an export, or add an MCP server."],
          ["Changing the store", "Not built in. Only through tools you add, under your approval mode."],
          ["Writing content", "Works today: product text, emails, blog posts, and alt text from photos."],
          ["Analysis", "Works today on exports you share: sales, orders and products over a period."],
        ]} />
        <p>Vixi reads the files you send it, including CSV files and spreadsheets, and can describe images. See <Link href="/docs/user-guide/features/vision">Vision</Link>.</p>
      </Sec>

      <Sec page={P} id="playbooks">
        <p>The store playbooks of the earlier Vixi aren&apos;t in the current one. You can make your own: a <Link href="/docs/user-guide/features/skills">skill</Link> is a set of steps Vixi follows for a kind of task, and a <Link href="/docs/user-guide/features/cron">scheduled task</Link> can run one every week. For example:</p>
        <ul>
          <li>A weekly report from your sales export</li>
          <li>SEO titles and alt-text drafts</li>
          <li>Customer emails for a sale</li>
        </ul>
        <p>Prefer changes you can undo, such as a discount with an end date, over editing many prices.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <p>There are no store approval modes. Tools you add for a store run under your Vixi&apos;s approval mode, the same as everything else:</p>
        <Table label="Approval modes" min={600} head={["Mode", "What asks first"]} rows={[
          ["Manual", "Vixi asks before every flagged command."],
          ["Smart", "A separate model reviews flagged commands. Uncertain ones come to you."],
          ["Off", "Nothing asks. Don't use it with a live store."],
        ]} />
        <p>An MCP server you mark as <strong>untrusted</strong> asks before every call Vixi makes to it, which is the safer choice for a store. See <Link href="/docs/user-guide/features/mcp">MCP</Link> and <Link href="/docs/security#approvals">Risky actions and approvals</Link>.</p>
      </Sec>

      <Sec page={P} id="history">
        <p>There is no store change history or restore in the current Vixi.</p>
        <ul>
          <li>Each chat keeps the tools Vixi called and what they returned, so you can see what it did.</li>
          <li>Export what you&apos;re about to change first, so you can put it back.</li>
          <li><Link href="/docs/user-guide/checkpoints-and-rollback">Checkpoints and rollback</Link> cover files Vixi edits, not your store.</li>
        </ul>
      </Sec>

      <Sec page={P} id="coding-agents">
        <p>For theme code, apps and scripts, Vixi can run your own Claude Code or Codex, on your computer or your Vixi Cloud. The store tokens of the earlier Vixi don&apos;t exist anymore; give a coding agent only the access the job needs.</p>
        <p>More on coding agents in <Link href="/docs/coding">Coding</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>No built-in Shopify connection, store approvals or change history.</li>
          <li>Tools you add can do whatever their access allows.</li>
          <li>Vixi can only read what you share or what your tools can reach.</li>
        </ul>
        <Note title="Shopify and payments">
          <p>Vixi doesn&apos;t make payments for you yet. See <Link href="/docs/payments">Payments</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
