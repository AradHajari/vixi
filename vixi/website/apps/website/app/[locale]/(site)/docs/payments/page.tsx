import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("payments");
const P = "payments" as const;

export default function Payments() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p><strong>Vixi doesn&apos;t make payments for you yet.</strong> The payment approvals, saved cards and spending limits of the earlier Vixi aren&apos;t in the current one. Vixi can still do the work around a purchase: research the options, compare prices and check the links. Then you place the order yourself, on the store&apos;s own site.</p>
        <Diagram id="pay-svg" title="How buying works today" h={160}
          desc="Vixi finds and compares the options. You choose one. You pay on the store's own site. Vixi can follow up with reminders, or find the order in your email if you connected it. Your card number never reaches Vixi.">
          <Box x={10} y={34} w={150} h={88} t="Vixi finds" s={["Options, prices", "and links"]} />
          <Arrow d="M162 78H183" />
          <Box x={186} y={34} w={150} h={88} t="You choose" s={["The option", "you want"]} tone="m" />
          <Arrow d="M338 78H359" />
          <Box x={362} y={34} w={150} h={88} t="You pay" s={["On the store's", "own site"]} tone="k" />
          <Arrow d="M514 78H535" />
          <Box x={538} y={34} w={132} h={88} t="Follow-up" s={["Reminders,", "order emails"]} />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Compare these three laptops and tell me which is the best value.&rdquo;</li>
          <li>&ldquo;Find the cheapest flights from Toronto to London next Friday.&rdquo;</li>
          <li>&ldquo;Is $1,100 a good price for this TV?&rdquo;</li>
          <li>&ldquo;Find the order confirmation for my headphones in my email.&rdquo;</li>
          <li>&ldquo;Remind me two days before the return window closes.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="approve">
        <p>There is no payment approval in the current Vixi, because Vixi doesn&apos;t pay. The approvals Vixi has today cover risky commands, with the Manual, Smart and Off modes. See <Link href="/docs/security#approvals">Risky actions and approvals</Link>.</p>
      </Sec>

      <Sec page={P} id="ways-to-pay">
        <Table label="Ways to pay" min={640} head={["Way to pay", "In the current Vixi", "What to do instead"]} rows={[
          ["A card saved in Vixi", "Not available", "Pay on the store's own site."],
          ["A Duffel balance, for flights", "Not available", "Book with the airline or a travel site."],
          ["Your store account's saved card", "Not available", "Vixi finds what to buy; you place the order."],
        ]} />
        <p>The one thing you pay Vixi AI for is a Vixi Cloud plan, billed by Stripe at app.tavix.dev. You enter your card only in Stripe&apos;s secure forms, and it never reaches our servers, your Vixi or the model. See <Link href="/pricing">Pricing</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <p>There are no spending limits, because Vixi doesn&apos;t spend for you.</p>
        <p>On Vixi Cloud, your plan includes a monthly allowance of model usage. You can see how much you&apos;ve used at app.tavix.dev.</p>
      </Sec>

      <Sec page={P} id="flights">
        <p>Flight booking through Duffel isn&apos;t in the current Vixi. Vixi can search the web for flights and compare airlines, times, stops and prices, and you book the one you pick yourself. See <Link href="/docs/user-guide/features/web-search">Web search</Link> and <Link href="/docs/user-guide/features/browser">Browser</Link>.</p>
      </Sec>

      <Sec page={P} id="after">
        <ul>
          <li>Vixi can remind you about a delivery or a return window with a <Link href="/docs/user-guide/features/cron">scheduled task</Link>.</li>
          <li>If you connect your email, it can find receipts and order confirmations.</li>
          <li>Refunds come from the merchant. Vixi can help you write the request.</li>
          <li>There is no payment history in Vixi, because it doesn&apos;t pay.</li>
        </ul>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>Your plan&apos;s card stays with Stripe.</strong> It never reaches our servers, your Vixi or the model.</li>
          <li><strong>Risky commands still ask.</strong> Your approval mode applies to everything Vixi runs.</li>
          <li><strong>Saved logins stay hidden.</strong> Website passwords are filled into the page without the model seeing them.</li>
          <li><strong>Before anything changes.</strong> If Vixi AI adds payments, the privacy policy and terms will be updated before it&apos;s available.</li>
        </ul>
        <p>Read how the protections fit together in the <Link href="/docs/security">Security model</Link>.</p>
      </Sec>

      <Sec page={P} id="availability">
        <p>Payments by Vixi aren&apos;t available on any plan or server yet.</p>
        <Note title="Self-hosting">
          <p>A self-hosted server has no payments either. Your model provider bills you directly for the key you use.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
