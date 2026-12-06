import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("payments");
const P = "payments" as const;

export default function Payments() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi can finish a task that ends in a purchase: an order, a ride, a food delivery, a flight or a ticket. Money is the one place where Vixi never decides alone. <strong>Every payment waits for your approval on your own device</strong>, with Face ID, a fingerprint or a passkey, in every approval mode, Auto included. This can&apos;t be turned off.</p>
        <Diagram id="pay-svg" title="How a payment goes through" h={160}
          desc="Vixi proposes a payment with the merchant and exact total. You approve it on your device. Only then does Vixi buy, through the way to pay you chose, and report the order number. Your card number never reaches Vixi's workspace.">
          <Box x={10} y={34} w={150} h={88} t="Vixi proposes" s={["Merchant and", "exact total"]} />
          <Arrow d="M162 78H183" />
          <Box x={186} y={34} w={150} h={88} t="You approve" s={["Face ID, fingerprint", "or passkey"]} tone="m" />
          <Arrow d="M338 78H359" />
          <Box x={362} y={34} w={150} h={88} t="Vixi buys" s={["Only the way", "you approved"]} tone="k" />
          <Arrow d="M514 78H535" />
          <Box x={538} y={34} w={132} h={88} t="Receipt" s={["Order number,", "amount paid"]} />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Order it.&rdquo; (after Vixi found the best option)</li>
          <li>&ldquo;Book me an Uber to the airport.&rdquo;</li>
          <li>&ldquo;Find the cheapest flight from Toronto to London next Friday and book it.&rdquo;</li>
          <li>&ldquo;Did the payment go through?&rdquo;</li>
          <li>&ldquo;The price went up. Cancel it.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="approve">
        <p>When Vixi is ready to buy, a payment card appears in the chat, and you get a notification on your devices. The card shows the merchant, what is being bought, the exact total with tax and fees, and how it will be paid.</p>
        <ul>
          <li><strong>Approve</strong> with Face ID or a fingerprint on your phone, or a passkey on the web. A password is never enough to approve a payment.</li>
          <li><strong>Decline</strong> and nothing is paid. Vixi can offer something cheaper.</li>
          <li>If you don&apos;t answer, the request expires after 15 minutes and nothing is paid.</li>
        </ul>
        <p>Your approval is tied to that merchant, that amount and that way to pay. Vixi can&apos;t reuse it for something else or spend more than you approved. If the price changes, it cancels the request and asks again.</p>
        <p>If you don&apos;t have a passkey yet, you can set one up from the approval itself, after confirming it&apos;s you. You stay signed in and the approval continues.</p>
      </Sec>

      <Sec page={P} id="ways-to-pay">
        <p>Each payment offers the ways to pay that work for that merchant. The best one is chosen for you, and you can switch on the card. You can change the order of preference in Settings, Payments.</p>
        <Table label="Ways to pay" min={640} head={["Way to pay", "When it's offered", "How it completes"]} rows={[
          ["A card saved in Vixi", "The seller accepts card network tokens", "The seller gets a one-time token limited to the approved amount, never your card number."],
          ["Your Duffel balance", "Flights, when your Duffel account is connected", "Vixi places the flight order through your Duffel account, and the server checks the order with Duffel."],
          ["The merchant's own saved card", "You have an account with a saved card at that store, app or airline", "Vixi places the order in your account, in your browser, and reports the order number."],
        ]} />
        <p>Cards are added on your own device, in a secure form from the payment processor. Vixi keeps only the brand, last four digits and expiry date. It never asks you for a card number, security code or bank login, and never types one.</p>
      </Sec>

      <Sec page={P} id="limits">
        <p>You set a per-purchase limit and a monthly limit in Settings, in your own currency. A payment in another currency is converted at that day&apos;s rate when Vixi proposes it.</p>
        <p>If a payment is over a limit, the card says which one and offers <strong>Raise limit and approve</strong>. One Face ID, fingerprint or passkey approves exactly that payment and exactly those new limits. The limits apply to every chat, Auto included.</p>
      </Sec>

      <Sec page={P} id="flights">
        <p>With a <Link href="/docs/integrations#keys">Duffel connection</Link>, Vixi can search flights and show you three to five options with the airline, times, stops, bags and exact total. To book, it needs each passenger&apos;s details exactly as on their passport, and it asks for anything missing rather than guessing.</p>
        <p>Before you approve, the server checks the offer with Duffel. The payment card shows the flights and passenger names, and they are part of what you approve. Changes and cancellations are done in your Duffel dashboard.</p>
      </Sec>

      <Sec page={P} id="after">
        <ul>
          <li>You get a receipt notification and email once the merchant has the order, not at approval.</li>
          <li>If Vixi can&apos;t complete an approved purchase, it cancels the payment. An approved payment that isn&apos;t used is closed automatically.</li>
          <li>Refunds come from the merchant. Vixi can help you ask for one.</li>
          <li>Your payment history is in the app.</li>
        </ul>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>No automatic approval.</strong> Your workspace can only propose a payment, report a finished one up to the approved amount, or cancel. It can&apos;t approve.</li>
          <li><strong>The purchase guard.</strong> In your own browser, a click on &ldquo;Place order&rdquo;, &ldquo;Buy now&rdquo; or a similar final button is refused unless you approved a payment in this chat for that store, the amount covers the page&apos;s total, and rent or buy matches. See <Link href="/docs/shopping#buying">How buying works</Link>.</li>
          <li><strong>You do the bank&apos;s steps.</strong> If a site asks you to sign in again, enter a code or confirm with your bank, Vixi stops and you finish that step.</li>
          <li><strong>One request per purchase.</strong> Vixi doesn&apos;t split a purchase to fit under a limit.</li>
        </ul>
        <p>Read how payments fit with the other approvals in <Link href="/docs/connections#payments">Approvals and secrets</Link>.</p>
      </Sec>

      <Sec page={P} id="availability">
        <p>Which ways to pay are available depends on your plan, region and server.</p>
        <Note title="Self-hosting">
          <p>A self-hosted server has no card processor by default, so you can&apos;t save cards in Vixi there. Buying through your own store accounts and Duffel still works, with the same approval on your device.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
