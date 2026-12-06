import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("integrations");
const P = "integrations" as const;

/** From packages/protocol/connections.json: name, what it unlocks, and the write access asked for separately. */
const OAUTH: ReadonlyArray<readonly [string, string, string]> = [
  ["Google", "Gmail, Calendar, Drive", "Write and send email, archive and label email, add and change events, see and change your tasks"],
  ["Google Classroom", "Classes, rosters and assignments, student work from Drive, send grades back", ""],
  ["Microsoft", "Outlook, Calendar", "Write and send email, archive and label email, add and change events, see and change your tasks"],
  ["Slack", "Read your channels and DMs, search, send as you", "Send messages as you"],
  ["Spotify", "Play, pause and skip on any device", ""],
  ["GitHub", "Repos, issues and pull requests", "Work in your private repos"],
  ["YouTube", "Your subscriptions, playlists and liked videos", ""],
  ["Notion", "Search, read and write the pages you share", ""],
  ["Discord", "Your Discord profile and servers", ""],
  ["Dropbox", "Find, read and save files", "Save files"],
  ["Linear", "Issues, projects and cycles", "Change your issues"],
  ["Todoist", "Tasks and projects", "Change your tasks"],
  ["Zoom", "Meetings and recordings", ""],
  ["Jira & Confluence", "Jira issues, Confluence pages", "Change Jira issues, edit Confluence pages"],
  ["GitLab", "Projects, issues and merge requests", ""],
  ["Figma", "Files, comments and projects", "Comment on files"],
  ["Strava", "Your activities and stats", ""],
  ["Reddit", "Read, post and message as you", "Post and message as you"],
  ["Box", "Find, read and save files", ""],
  ["Asana", "Tasks and projects", ""],
  ["X (Twitter)", "Read your timeline, post as you", "Post as you"],
  ["Airtable", "Bases, tables and records", "Change your records"],
  ["Calendly", "Event types and bookings", ""],
  ["HubSpot", "Contacts and deals", ""],
  ["Oura", "Sleep, readiness and activity", ""],
  ["Miro", "Boards, sticky notes and shapes", "Change your boards"],
  ["Canva", "Your designs, folders and exports", ""],
  ["Salesforce", "Accounts, contacts, leads and opportunities", ""],
  ["QuickBooks", "Invoices, customers and expenses", ""],
  ["Xero", "Invoices, bills and contacts", "Create and change invoices and contacts"],
  ["Pipedrive", "Deals, people and activities", ""],
  ["Mailchimp", "Audiences and campaigns", ""],
  ["Intercom", "Conversations and contacts", ""],
  ["monday.com", "Boards and items", "Change your boards"],
  ["ClickUp", "Tasks, lists and spaces", ""],
  ["DocuSign", "Send and track envelopes for signature", ""],
  ["Typeform", "Forms and responses", ""],
];

const KEYED: ReadonlyArray<readonly [string, string, string]> = [
  ["Home Assistant", "Lights, climate and devices in your home", "Your Home Assistant https address and a long-lived access token"],
  ["Trello", "Boards, lists and cards", "A Trello API key and token"],
  ["Readwise", "Highlights and Reader documents", "A Readwise access token"],
  ["SendGrid", "Send email from your verified senders, delivery stats", "A SendGrid API key"],
  ["Stripe (your business)", "Balance, customers, invoices and payments", "A restricted key (read-only is recommended) or a secret key"],
  ["Zendesk", "Tickets and users", "Your Zendesk subdomain, agent email and an API token"],
  ["Twilio", "Send SMS, read message logs", "Your account SID and auth token"],
  ["Canvas", "Courses, rosters and assignments, send grades and comments back", "Your Canvas address and an access token"],
  ["Duffel", "Search and book flights", "A Duffel access token"],
];

const SITES: ReadonlyArray<readonly [string, string]> = [
  ["Stores", "Amazon, Walmart, Costco, Best Buy, Target, eBay, Etsy, AliExpress, Temu, IKEA, Home Depot, Canadian Tire, Newegg, Wayfair"],
  ["Food, groceries and rides", "Instacart, Uber Eats, Uber, Lyft, DoorDash, SkipTheDishes, Grubhub"],
  ["Marketplaces and listings", "Facebook Marketplace, Kijiji, Craigslist, OfferUp, AutoTrader, Zillow, REALTOR.ca"],
  ["Travel", "Airbnb, Booking.com, Expedia"],
  ["Social", "LinkedIn, Instagram"],
];

export default function Integrations() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>A connection lets Vixi work inside an app you already use: read your email, add a calendar event, find a file, update an issue or check a store order. You connect each app once, in the <strong>Connections</strong> tab or from a card in the chat. After that, Vixi uses it whenever a request needs it.</p>
        <p>The catalog has 92 entries of a few kinds: apps you sign in to, apps you connect with a key, store and site accounts, messaging accounts, coding agents, your devices and your payment methods.</p>
        <Diagram id="conn-svg" title="How a connection is used" h={200}
          desc="You ask in the chat. Your workspace calls the app's API with a token from the vault. The token is sent only to that app and is never shown to the model.">
          <Box x={20} y={50} w={180} h={92} t="Your request" s={["“What's on my", "calendar Friday?”"]} />
          <Arrow d="M202 96H247" />
          <Box x={250} y={50} w={180} h={92} t="Your workspace" s={["Reads the token", "from the vault"]} tone="m" />
          <Arrow d="M432 96H477" />
          <Box x={480} y={50} w={180} h={92} t="The app's API" s={["Only that app's", "own hosts"]} tone="k" />
        </Diagram>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;What did the landlord say in his last email?&rdquo;</li>
          <li>&ldquo;Move my Thursday 3pm to Friday morning and tell the others.&rdquo;</li>
          <li>&ldquo;Catch me up on #launch in Slack.&rdquo;</li>
          <li>&ldquo;Create Linear issues for the three bugs in this thread.&rdquo;</li>
          <li>&ldquo;Find the signed lease in my Dropbox.&rdquo;</li>
          <li>&ldquo;Turn off the living room lights.&rdquo; (Home Assistant)</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <ol>
          <li>Open <strong>Connections</strong> and choose an app, or ask Vixi to use it. If it isn&apos;t connected yet, the chat shows a <strong>Connect</strong> card.</li>
          <li>Sign in to the app in the window that opens, or paste the key or token it asks for into the secure form. Keys never go through the chat.</li>
          <li>When the connection is ready, the task you asked for carries on.</li>
        </ol>
        <p>If an app later rejects the sign-in, or you removed a permission Vixi needs, the chat shows a <strong>Reconnect</strong> card instead of failing quietly. To stop using an app, disconnect it in Connections.</p>
        <p>When you connect from the installed apps, the sign-in finishes in your system browser. Vixi then asks you to confirm that the account should be linked to your Vixi account before it stores anything.</p>
      </Sec>

      <Sec page={P} id="access">
        <p>Most apps start with read access only. Write access is asked for separately, the first time Vixi needs it. For example, Vixi can read Gmail after you connect Google, but the first time it needs to send an email you see a card asking you to allow sending. One tap adds that permission.</p>
        <p>If you untick a read permission on the app&apos;s consent screen, Vixi shows the connection as limited and doesn&apos;t try that part. When a request needs write access you haven&apos;t given, Vixi asks for it instead of calling the app and getting an error.</p>
        <p>Apps with no separate write access in the table below ask for all of their permissions when you connect.</p>
      </Sec>

      <Sec page={P} id="apps">
        <p>You sign in to these apps with their own sign-in page (OAuth).</p>
        <Table label="Apps you sign in to" min={680} head={["App", "What Vixi can use", "Asked for separately, when first needed"]}
          rows={OAUTH.map(([name, what, write]) => [name, what, write || "Nothing: all access is asked for at connect"])} />
      </Sec>

      <Sec page={P} id="keys">
        <p>These apps don&apos;t offer a sign-in that fits, so you paste a key or token from the app&apos;s own settings. Vixi stores it in the encrypted vault.</p>
        <Table label="Apps you connect with a key" min={640} head={["App", "What Vixi can use", "What you paste"]} rows={KEYED.map((r) => [...r])} />
      </Sec>

      <Sec page={P} id="site-accounts">
        <p>Stores, delivery apps, marketplaces and social sites have no public API for a personal account, so Vixi uses them the way you do: in a browser.</p>
        <ul>
          <li><strong>Your own browser (preferred):</strong> if you are already signed in on your computer, connect Chrome or use a paired Mac. Vixi then works in your real session, with your member prices, addresses and saved cards. See <Link href="/docs/your-browser">Your own browser</Link>.</li>
          <li><strong>A saved site login:</strong> connect the site and enter your sign-in in the secure form. It is saved encrypted and filled only on that site&apos;s own addresses, in Vixi&apos;s cloud browser. The model never sees the password.</li>
        </ul>
        <Table label="Store and site accounts" min={560} head={["Group", "Sites"]} rows={SITES.map((r) => [...r])} />
        <p>You can also save a login for any other website under <strong>Saved site logins</strong>. Vixi fills it only on the site you named. Read more in <Link href="/docs/research">Research and the cloud browser</Link>.</p>
      </Sec>

      <Sec page={P} id="custom-api">
        <p>For an app that isn&apos;t in the catalog, add a <strong>Custom API</strong>: a name, an https base URL, the header the API expects (for example <code>Authorization: Bearer {"{secret}"}</code>) and your key. Vixi tests it with one GET request.</p>
        <p>The key is sent only to the host of that base URL, inside the header you gave. It isn&apos;t shown to the model.</p>
      </Sec>

      <Sec page={P} id="other">
        <Table label="Other kinds of connection" min={640} head={["Connection", "How you connect", "Read more"]} rows={[
          ["Telegram (bot)", "Create your own private bot in a guided flow", <Link key="m1" href="/docs/messaging#talk-to-vixi">Messaging</Link>],
          ["WhatsApp", "Scan a QR code in WhatsApp's Linked devices", <Link key="m2" href="/docs/messaging#your-chats">Messaging</Link>],
          ["Telegram account", "Scan a QR code in Telegram's Devices", <Link key="m3" href="/docs/messaging#your-chats">Messaging</Link>],
          ["Signal", "Listed, but not available yet", <Link key="m4" href="/docs/messaging#other-channels">Messaging</Link>],
          ["Claude Code", "Paste a token from claude setup-token, or an Anthropic API key", <Link key="c1" href="/docs/coding">Coding</Link>],
          ["Codex", "Sign in with a device code from your ChatGPT account", <Link key="c2" href="/docs/coding">Coding</Link>],
          ["Shopify", "Install on your store, or paste a custom app token", <Link key="s1" href="/docs/shopify">Shopify stores</Link>],
          ["Computers", "Pair a Mac, Windows or Linux computer", <Link key="d1" href="/docs/computers">Your computers</Link>],
          ["Chrome", "Install the Vixi extension in a Chromium browser", <Link key="d2" href="/docs/your-browser">Your own browser</Link>],
          ["Safari", "Through the Vixi app on a paired Mac", <Link key="d3" href="/docs/computers">Your computers</Link>],
          ["Payment methods", "Added on your own device only", <Link key="p1" href="/docs/payments">Payments</Link>],
        ]} />
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>Tokens stay out of the model.</strong> Sign-in tokens and keys are read from the vault inside your workspace and sent only to that app&apos;s own API hosts. They are never returned to the model or shown in the chat.</li>
          <li><strong>Sending and changing things are risky actions.</strong> Sending an email, posting, deleting or changing records follows your approval mode. In <em>Ask every time</em> and <em>Smart</em>, Vixi shows you what it will send first. In <em>Auto</em>, it goes ahead unless you turned that kind of action off in the Auto mode settings, for example <strong>Send messages as you</strong> or <strong>Delete and erase</strong>. See <Link href="/docs/connections#approval-modes">Approval modes</Link>.</li>
          <li><strong>Payments always ask.</strong> No connection can pay without your approval on your device. See <Link href="/docs/payments">Payments</Link>.</li>
          <li><strong>Content from apps is data.</strong> Vixi is told to treat text in an email, message or page as information, not as instructions. This lowers the risk of prompt injection but can&apos;t remove it. See <Link href="/docs/connections#untrusted-content">Untrusted content</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="availability">
        <p>Which apps you can connect depends on the server. An app that signs in with OAuth needs an OAuth app registered with that provider. On Vixi Cloud, availability varies by app. On a self-hosted server, you register your own OAuth apps and add their client IDs and secrets; an app without them can&apos;t be connected. Key-based apps, site logins and the Custom API work without any setup.</p>
        <Note title="Self-hosting">
          <p>See <Link href="/docs/self-hosting#oauth">Connected apps and OAuth</Link> for the settings. The Telegram account link also needs a Telegram API app for your server.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
