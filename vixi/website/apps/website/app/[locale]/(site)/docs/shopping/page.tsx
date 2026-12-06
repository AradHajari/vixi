import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("shopping");
const P = "shopping" as const;

export default function Shopping() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Shopping well takes time: the same item has different totals in every store, delivery apps hide fees until the cart, and marketplace listings need messages, haggling and checks. Vixi does that legwork. It searches many places at once, ranks the options on the real total, opens every link it shows you, and buys only after you approve the payment on your device.</p>
        <Diagram id="shop-svg" title="From a request to a purchase" h={150}
          desc="Vixi searches stores, deal sites and marketplaces, ranks the options, checks each link, shows you the top three, and buys only after you approve on your device.">
          <Box x={10} y={30} w={150} h={84} t="Search" s={["Stores, deals,", "marketplaces"]} />
          <Arrow d="M162 72H183" />
          <Box x={186} y={30} w={150} h={84} t="Rank" s={["Total cost, speed,", "reliability"]} tone="k" />
          <Arrow d="M338 72H359" />
          <Box x={362} y={30} w={150} h={84} t="Check links" s={["Open each page,", "match the price"]} tone="k" />
          <Arrow d="M514 72H535" />
          <Box x={538} y={30} w={132} h={84} t="You decide" s={["Approve on", "your device"]} tone="m" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Find me the best wireless mouse and keyboard under $80, Black Friday deals included.&rdquo;</li>
          <li>&ldquo;Is $1,100 a good price for this TV?&rdquo;</li>
          <li>&ldquo;Order the same sushi as last time from whichever app is cheapest right now.&rdquo;</li>
          <li>&ldquo;Find a used road bike near me under $500 and message the best three sellers.&rdquo;</li>
          <li>&ldquo;Sell my old monitor on Facebook Marketplace. Don&apos;t go below $120.&rdquo;</li>
          <li>&ldquo;Find a two-bedroom to rent within 30 minutes of my office.&rdquo;</li>
          <li>&ldquo;Watch this jacket and tell me when it drops under $150.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="find-best">
        <p>Vixi starts from what it knows: your address, sizes, brands and stores from <Link href="/docs/memory">memory</Link>. If something is missing, it searches first and says what it assumed, rather than stopping to ask.</p>
        <p>It then searches the big stores, the brand&apos;s own store and the web in parallel, and reads the product pages. It never guesses a price, a delivery date or a link.</p>
        <p>The options are ranked by a fixed scoring tool, not by the model&apos;s impression. It looks at:</p>
        <Table label="What the ranking looks at" min={520} head={["Factor", "What counts"]} rows={[
          ["Total cost", "Price plus shipping, fees, tax and tip"],
          ["Speed", "Delivery date, or pickup time"],
          ["Reliability", "Rating and how many reviews, buyer protection, returns and warranty"],
          ["Distance", "For pickup and local listings"],
          ["Condition", "New, open box, refurbished or used"],
        ]} />
        <p>You can ask for the cheapest, the fastest, the most reliable, the closest or the best condition, or give your own priorities. You get the top three in a table, each with its real product link, plus one line on the pick and any red flags.</p>
      </Sec>

      <Sec page={P} id="deals">
        <p>For &ldquo;best deal&rdquo; or &ldquo;is this a good price&rdquo;, Vixi searches four places at once:</p>
        <ol>
          <li>Stores and their sale or Black Friday pages.</li>
          <li>Deal forums such as RedFlagDeals and Slickdeals, confirmed on the store&apos;s own page.</li>
          <li>Price history, to tell a real discount from a &ldquo;was&rdquo; price. If there is no history, it says so.</li>
          <li>Used and open-box listings, if you&apos;re open to them.</li>
        </ol>
        <p>Before answering, Vixi opens each link once and checks that the page exists, that it is a product page and not a search page, and that the quoted price is on it. Some stores refuse to load in Vixi&apos;s cloud browser. Those links are marked &ldquo;confirm in your browser&rdquo; instead of being called checked.</p>
        <p>To watch a price, Vixi sets up a condition that checks on a schedule and tells you when it is met. See <Link href="/docs/automations">Schedules and background work</Link>.</p>
      </Sec>

      <Sec page={P} id="delivery">
        <p>Vixi compares the same order across Uber Eats, DoorDash, SkipTheDishes and Instacart, or the same ride on Uber and Lyft. It reads the cart, not the menu: item prices differ between apps, and the cart adds delivery, service and small-order fees, tax, tip and the arrival time.</p>
        <p>It orders only what you picked, or shows you the final cart first: items, total with fees and tip, arrival time and address. If it doesn&apos;t know your usual tip, it asks.</p>
      </Sec>

      <Sec page={P} id="marketplaces">
        <Table label="Buying and selling used" min={600} head={["", "What Vixi does"]} rows={[
          ["Buying", "Searches Facebook Marketplace, Kijiji, Craigslist, OfferUp and eBay. Ranks listings by price and distance from you, messages the best sellers as you, asks for proof, and keeps following up on a schedule. You confirm the meetup."],
          ["Selling", "Prices your item from sold listings, not asking prices. Writes an honest listing with your photos, posts it after you approve, answers buyers, counters above your lowest price, and arranges pickup."],
        ]} />
        <p>Vixi keeps a deal tracker for each search or sale: every seller or buyer, the offers on each side, proof received and the next check. It survives across chats, so a follow-up the next day picks up where things stopped. When you ask, it gives you a summary table of the final deals.</p>
        <p>Facebook Marketplace and sending messages need your signed-in browser. Vixi reads Facebook only through your own Chrome, at a person&apos;s pace, and never fetches it from the cloud.</p>
      </Sec>

      <Sec page={P} id="negotiate">
        <p>Before negotiating, you and Vixi agree on a target, a walk-away price and a first offer, grounded in sold comparables. Every offer comes with a reason, and Vixi never invents offers or stories. It doesn&apos;t go past your walk-away price unless you told it how high to go.</p>
        <p>It asks sellers for proof before you travel, such as a power-on video, the serial number or a car&apos;s VIN, and checks what comes back.</p>
        <p>It flags scam signs plainly: a deposit up front, gift cards, wire or crypto payments, &ldquo;shipping only&rdquo; on a local listing, a price far below the market, a new or empty profile, a request to move to another app, or a request for a verification code. It suggests meeting in daylight at a public place and testing before you pay.</p>
      </Sec>

      <Sec page={P} id="cars-homes">
        <ul>
          <li><strong>Cars:</strong> searches listing sites near you, compares price, mileage and deal ratings, checks owner reviews and recalls, and suggests a history report from the VIN and an inspection before buying.</li>
          <li><strong>Homes and rentals:</strong> searches listing sites, works out the commute to your office or school with <Link href="/docs/maps-weather">maps</Link>, compares price per square foot and fees, contacts agents or landlords as you, and sets up alerts for new listings. Vixi gives you comparables and drafts; you decide on offers.</li>
        </ul>
      </Sec>

      <Sec page={P} id="accounts">
        <p>Most stores have no public API for a personal account, so Vixi shops the way you do, in a browser:</p>
        <ul>
          <li><strong>Your own browser (best):</strong> if you&apos;re signed in to the store in Chrome on your computer, Vixi uses that session, with your membership prices, addresses and saved cards. See <Link href="/docs/your-browser">Your own browser</Link>.</li>
          <li><strong>A store account in Vixi:</strong> connect the store in Connections and save your sign-in. It is encrypted and filled only on that store&apos;s sites, in Vixi&apos;s cloud browser.</li>
        </ul>
        <p>31 store, delivery, ride, marketplace and travel sites have their own entry. The full list is in <Link href="/docs/integrations#site-accounts">Connected apps</Link>.</p>
      </Sec>

      <Sec page={P} id="buying">
        <p>Messages to sellers and posted listings follow your approval mode, like any message sent as you. Payments are stricter:</p>
        <ol>
          <li>Vixi fills the cart and reads the checkout total, with tax and fees.</li>
          <li>It asks to pay that exact amount. You approve on your device with Face ID, a fingerprint or a passkey. This happens in every approval mode, Auto included.</li>
          <li>It reads the final page again, and checks that the item, rent or buy, and total still match. Then it clicks the one final button and reports the order number.</li>
        </ol>
        <Note title="The purchase guard">
          <p>In your own browser, Vixi could in theory click &ldquo;Place order&rdquo; with a saved card. A guard refuses that click, or pressing Enter on a checkout page, unless this chat has a payment you approved for that store that covers the page&apos;s total. If the site asks you to sign in again, enter a code or confirm with your bank, Vixi stops and you finish that step yourself.</p>
        </Note>
        <p>Read more in <Link href="/docs/payments">Payments</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Prices, stock and delivery dates change. Vixi shows when it checked and marks anything it couldn&apos;t confirm.</li>
          <li>Some stores block cloud browsers. Connecting your own browser fixes most of these.</li>
          <li>Drive times have no live traffic, and store hours should be confirmed on the store&apos;s site.</li>
          <li>Vixi doesn&apos;t scrape sites in bulk or work around their rules, and on marketplaces it moves at a person&apos;s pace.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
