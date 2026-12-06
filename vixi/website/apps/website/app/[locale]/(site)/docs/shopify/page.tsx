import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("shopify");
const P = "shopify" as const;

export default function Shopify() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>If you run a Shopify store, Vixi can do the store work you&apos;d otherwise click through the admin for: products, orders, customers, discounts, inventory, analytics, content and SEO. You ask in plain language; Vixi reads the store, makes the change, and checks it worked.</p>
        <p>Every change goes through one engine on the Vixi server. It applies your approval rules, records the change so you can restore it, and keeps the store&apos;s access token on the server, where neither the model nor any coding agent sees it.</p>
        <Diagram id="shop-engine-svg" title="How store changes are made" h={180}
          desc="Vixi in the chat and your own coding agents send store changes to the Shopify engine on the Vixi server. The engine checks the risk, asks for your approval when needed, records the change, and calls your store's Admin API.">
          <Box x={20} y={20} w={190} h={60} t="Vixi in the chat" />
          <Box x={20} y={100} w={190} h={60} t="Your coding agents" s={["Claude Code, Codex"]} />
          <Arrow d="M212 50H247" /><Arrow d="M212 130H247" />
          <Box x={250} y={20} w={190} h={140} t="Shopify engine" s={["Risk check", "Approval", "Change history"]} tone="m" />
          <Arrow d="M442 90H477" />
          <Box x={480} y={50} w={180} h={80} t="Your store" s={["Shopify Admin API"]} tone="k" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;How did the store do this week compared with last week?&rdquo;</li>
          <li>&ldquo;Which products are about to run out?&rdquo;</li>
          <li>&ldquo;Run a 20% weekend sale on our ten best sellers, ending Sunday night.&rdquo;</li>
          <li>&ldquo;Refund the shipping on order #1042.&rdquo;</li>
          <li>&ldquo;Write alt text for every product image that&apos;s missing it.&rdquo;</li>
          <li>&ldquo;Undo the price changes you made this morning.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <p>Open Connections, choose Shopify and enter your store&apos;s address. There are two ways to connect:</p>
        <ul>
          <li><strong>Install the Vixi app</strong> on your store, where the server has a Shopify app set up.</li>
          <li><strong>Paste an Admin API token</strong> from a custom app you created in your store&apos;s admin. This works on any server.</li>
        </ul>
        <p>You can connect more than one store and choose a default. Vixi checks each store&apos;s connection and tells you when access was removed or a permission is missing.</p>
      </Sec>

      <Sec page={P} id="areas">
        <Table label="What Vixi covers in your store" min={560} head={["Area", "Examples"]} rows={[
          ["Catalog", "Products, variants, prices, collections and media"],
          ["Orders and fulfillment", "Find and update orders, refunds, returns, shipping"],
          ["Inventory", "Stock levels, low stock, adjustments across locations"],
          ["Customers", "Customer records, segments, win-back lists"],
          ["Marketing", "Discount codes, automatic discounts, campaign content"],
          ["Content", "Pages, blog posts, menus, files and themes"],
          ["Markets, languages and SEO", "Markets, translations, titles, descriptions, alt text, redirects"],
          ["Analytics", "Sales, orders and products over a period"],
          ["Bulk work", "Reading large exports, and changing many items in batches"],
          ["Automation and apps", "Store automations and installed apps"],
        ]} />
        <p>For a quick picture, Vixi can pull a store overview in one step: products, customers, orders and sales for the last 7 days, unfulfilled orders, low-stock items, the live theme and locations. When Vixi isn&apos;t sure of a field in Shopify&apos;s API, it checks Shopify&apos;s API documentation and schema first, or tells you it couldn&apos;t.</p>
      </Sec>

      <Sec page={P} id="playbooks">
        <p>Some jobs take several steps. Vixi has a playbook for each of these, and it starts with a one-line plan and the defaults it assumed so you can adjust them:</p>
        <ul>
          <li>Low stock and a reorder list</li>
          <li>Win back customers who stopped buying</li>
          <li>A weekly performance report</li>
          <li>Reprice many products at once, with a way back</li>
          <li>SEO and alt-text cleanup</li>
          <li>Refund handling</li>
          <li>A weekend sale on best sellers</li>
        </ul>
        <p>Vixi prefers changes that undo themselves, such as a discount with an end date, over editing many prices. It ends every job with what changed, how it checked, and how to undo it.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <p>Each store has its own approval mode, separate from your chat&apos;s approval mode. Store approvals are enforced on the server, so they apply in every chat, in scheduled runs and to coding agents.</p>
        <Table label="Store approval modes" min={600} head={["Mode", "What asks first"]} rows={[
          ["Ask for every change", "Every write waits for your approval."],
          ["Ask for what shoppers see or money moves (default)", "Prices, products, discounts, orders, customers, themes and payments ask first. Notes, tags and drafts don't."],
          ["Don't ask", "Changes run right away and are recorded in History so you can restore them."],
        ]} />
        <p><strong>Always confirm money moves</strong> makes high-risk changes ask even in Don&apos;t ask. It is off by default, and recommended. High-risk changes are:</p>
        <ul>
          <li>Moving money: refunds, captures, marking orders paid, cancelling orders, gift cards and store credit.</li>
          <li>Deleting products, customers, orders, themes, locations, markets or discounts.</li>
          <li>Bulk changes to many items, and large inventory changes.</li>
        </ul>
        <p>A change Vixi doesn&apos;t recognise is treated as something shoppers can see. An approval card names the change, for example &ldquo;Refund $24.00 on order #1042&rdquo;, and you also get a notification. If nobody answers within a few minutes, the change doesn&apos;t happen.</p>
      </Sec>

      <Sec page={P} id="history">
        <p>Every change is recorded in the store&apos;s <strong>History</strong>, with who made it: Vixi, a coding agent or you. For most common changes, such as product, price, inventory, discount, page and menu edits, the state before and after is saved.</p>
        <ul>
          <li>Restore one change, or go back to a point in the history, which restores every later change, newest first.</li>
          <li>Before restoring, Vixi checks that nothing changed since. A restore is itself a change and goes through approval.</li>
          <li>Something created can usually be restored by deleting it. A deleted order, product or customer is recorded but can&apos;t be recreated with the same ID.</li>
        </ul>
      </Sec>

      <Sec page={P} id="coding-agents">
        <p>For theme code, apps and scripts, you can connect your own Claude Code or Codex to a store. You create a token for the store in Vixi and add it to your coding agent as an MCP server. The token is shown once and works only for that store.</p>
        <p>While an agent is connected, Vixi can hand it long coding work and then checks the result itself before reporting back. If no agent is connected, Vixi does the work itself. A coding agent&apos;s changes go through the same approvals and the same History, labelled with its name. High-risk changes from a coding agent always ask, whatever the store&apos;s mode.</p>
        <p>More on coding agents in <Link href="/docs/coding">Coding</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Large exports run as Shopify bulk reads. Bulk writes aren&apos;t supported; Vixi changes many items in batches instead.</li>
          <li>Vixi can only do what the store&apos;s granted permissions allow. A missing permission is reported, not worked around.</li>
          <li>Changes without a saved before-state are still recorded, and History says they can&apos;t be restored automatically.</li>
        </ul>
        <Note title="Shopify and payments">
          <p>Store work, such as refunding a customer, uses your store&apos;s Shopify access and its own approvals. Buying something for yourself is different and always needs approval on your device; see <Link href="/docs/payments">Payments</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
