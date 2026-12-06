import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("shopping");
const P = "shopping" as const;

export default function Shopping() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Shopping well takes time: the same item has different totals in every store, and fees often hide until checkout. Vixi can do the legwork with its web search and browser: look in several places, read the product pages, compare the totals and check the links. <strong>Vixi doesn&apos;t make payments for you yet</strong>, so you place the order yourself.</p>
        <p>The dedicated shopping tools of the earlier Vixi, such as its ranking tool, deal tracker and delivery-app comparisons, aren&apos;t in the current one. What&apos;s below is what Vixi&apos;s general tools can do.</p>
        <Diagram id="shop-svg" title="From a request to a choice" h={150}
          desc="Vixi searches the web and stores, compares the options on the total cost, opens each link to check it, and shows you what it found. You decide, and you buy on the store's own site.">
          <Box x={10} y={30} w={150} h={84} t="Search" s={["The web and", "store pages"]} />
          <Arrow d="M162 72H183" />
          <Box x={186} y={30} w={150} h={84} t="Compare" s={["Total cost,", "delivery, reviews"]} tone="k" />
          <Arrow d="M338 72H359" />
          <Box x={362} y={30} w={150} h={84} t="Check links" s={["Open each page,", "match the price"]} tone="k" />
          <Arrow d="M514 72H535" />
          <Box x={538} y={30} w={132} h={84} t="You decide" s={["You buy on the", "store's site"]} tone="m" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Find me the best wireless mouse and keyboard under $80.&rdquo;</li>
          <li>&ldquo;Is $1,100 a good price for this TV?&rdquo;</li>
          <li>&ldquo;Compare these three listings and tell me which looks most reliable.&rdquo;</li>
          <li>&ldquo;Write a listing for my old monitor and suggest a price.&rdquo;</li>
          <li>&ldquo;Check this jacket&apos;s price every morning and tell me when it drops under $150.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="find-best">
        <p>Vixi starts from what it knows about you, such as your sizes, brands and stores, from <Link href="/docs/user-guide/features/memory">memory</Link>. Then it searches the web and reads the product pages.</p>
        <p>Ask it to compare on what matters to you, and to show where each number came from. Useful things to ask about:</p>
        <Table label="What to compare" min={520} head={["Factor", "What counts"]} rows={[
          ["Total cost", "Price plus shipping, fees and tax"],
          ["Speed", "Delivery date, or pickup time"],
          ["Reliability", "Rating and how many reviews, returns and warranty"],
          ["Distance", "For pickup and local listings"],
          ["Condition", "New, open box, refurbished or used"],
        ]} />
        <p>There is no fixed scoring tool in the current Vixi: the model does the comparison. Ask for a table with a link for each option so you can check it.</p>
      </Sec>

      <Sec page={P} id="deals">
        <p>For &ldquo;best deal&rdquo; or &ldquo;is this a good price&rdquo;, ask Vixi to look in more than one place:</p>
        <ol>
          <li>Stores and their sale pages.</li>
          <li>Deal forums, confirmed on the store&apos;s own page.</li>
          <li>Price history sites, to tell a real discount from a &ldquo;was&rdquo; price.</li>
          <li>Used and open-box listings, if you&apos;re open to them.</li>
        </ol>
        <p>Ask it to open each link and check that the price is really on the page. Some stores block automated browsers, so a link it couldn&apos;t open should be checked in your own browser.</p>
        <p>To watch a price, ask Vixi to keep an eye on it. Its built-in <Link href="/docs/user-guide/skills/bundled/productivity/productivity-product-price-monitor">price monitor</Link> skill and a <Link href="/docs/user-guide/features/cron">scheduled task</Link> check the page and tell you when it reaches your target.</p>
      </Sec>

      <Sec page={P} id="delivery">
        <p>Comparing food delivery, groceries and rides across apps isn&apos;t built into the current Vixi. Those apps have no public way in for a personal account, so Vixi can&apos;t read your carts there. You can still ask it about menus, prices and hours that are on the web.</p>
      </Sec>

      <Sec page={P} id="marketplaces">
        <Table label="Buying and selling used" min={600} head={["", "What Vixi can do today"]} rows={[
          ["Buying", "Search the listings it can reach on the web, compare price, condition and distance, and draft messages to sellers for you to send."],
          ["Selling", "Suggest a price from similar listings, and write an honest listing from your photos and notes for you to post."],
        ]} />
        <p>The deal tracker of the earlier Vixi isn&apos;t in the current one. Vixi&apos;s <Link href="/docs/user-guide/features/memory">memory</Link> and your chat history keep the context between chats.</p>
        <p>Many marketplaces need you to be signed in. On the desktop app, Vixi can browse with a copy of your own browser profile and its logins if you turn that on. See <Link href="/docs/user-guide/features/browser#real-profile-browsing-use-your-own-logins">Real profile browsing</Link>.</p>
      </Sec>

      <Sec page={P} id="negotiate">
        <p>Vixi can help you plan a negotiation: a target, a walk-away price and a first offer, based on similar listings. It can draft each reply with a reason. You decide what to send.</p>
        <p>It can suggest what proof to ask for before you travel, such as a power-on video, the serial number or a car&apos;s VIN.</p>
        <p>Watch for scam signs: a deposit up front, gift cards, wire or crypto payments, &ldquo;shipping only&rdquo; on a local listing, a price far below the market, a new or empty profile, a request to move to another app, or a request for a verification code. Meet in daylight in a public place and test before you pay.</p>
      </Sec>

      <Sec page={P} id="cars-homes">
        <ul>
          <li><strong>Cars:</strong> Vixi can search listings on the web, compare price, mileage and owner reviews, look up recalls, and remind you to get a history report and an inspection before buying.</li>
          <li><strong>Homes and rentals:</strong> it can search listing sites, compare price and fees, and draft messages to agents or landlords. You decide on offers.</li>
        </ul>
      </Sec>

      <Sec page={P} id="accounts">
        <p>Most stores have no public API for a personal account, so Vixi shops the way you do, in a browser:</p>
        <ul>
          <li><strong>Your own browser profile (desktop app):</strong> turn on real profile browsing and Vixi uses a copy of your everyday browser profile, with the sites you&apos;re signed in to. See <Link href="/docs/user-guide/features/browser">Browser</Link>.</li>
          <li><strong>A saved login:</strong> save a store&apos;s sign-in in the encrypted <Link href="/docs/user-guide/features/credential-vault">vault</Link>. It is filled only on that store&apos;s site, and the model never sees it.</li>
        </ul>
        <p>The list of store, delivery and travel site accounts from the earlier Vixi doesn&apos;t exist in the current one.</p>
      </Sec>

      <Sec page={P} id="buying">
        <p>Vixi doesn&apos;t make payments for you yet. When you&apos;ve chosen, you place the order yourself on the store&apos;s site.</p>
        <ol>
          <li>Vixi finds the option and checks the page and the total.</li>
          <li>You open the link and check it yourself.</li>
          <li>You place the order, and do any bank or sign-in steps.</li>
        </ol>
        <Note title="No purchase guard">
          <p>The earlier Vixi&apos;s purchase guard and payment approvals aren&apos;t in the current one. Don&apos;t ask Vixi to check out for you, and watch what it does when it browses with a profile that has saved cards.</p>
        </Note>
        <p>Read more in <Link href="/docs/payments">Payments</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Prices, stock and delivery dates change. Ask Vixi when it checked, and confirm anything important yourself.</li>
          <li>Some stores block automated browsers. Your own browser profile on the desktop app fixes some of these.</li>
          <li>The model can make mistakes in comparisons. Check the links before you buy.</li>
          <li>Don&apos;t ask Vixi to scrape sites in bulk or work around their rules.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
