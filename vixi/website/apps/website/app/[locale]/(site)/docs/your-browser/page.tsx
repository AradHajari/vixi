import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("yourBrowser");
const P = "yourBrowser" as const;

export default function YourBrowser() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Many things you want done live behind your own logins: an online store account, a school portal, a work tool. Vixi&apos;s browser can use them in a few ways: a saved login it fills without seeing the password, a copy of your everyday browser profile, or a Chrome you already have open. There is no browser extension to install.</p>
        <p>By default, Vixi&apos;s browser is a clean Chromium with none of your logins. It runs where your Vixi runs. Read the full <Link href="/docs/user-guide/features/browser">browser reference</Link>.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;Check my order history on the store and tell me when the blender arrives.&rdquo;</li>
          <li>&ldquo;Sign in to GitHub and star this repo.&rdquo;</li>
          <li>&ldquo;Fill in this form with my details from the PDF I sent you.&rdquo;</li>
          <li>&ldquo;Take a screenshot of the pricing page.&rdquo;</li>
          <li>&ldquo;Why is this page broken? Check the console errors.&rdquo;</li>
          <li>&ldquo;Open the dev server in the preview and click through the sign-up flow.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <Table label="Ways to use your logins" head={["Way", "How to set it up"]} rows={[
          ["Saved logins", <>Save a login in Settings, <strong>Passwords &amp; Logins</strong>, or when Vixi first reaches a site&apos;s sign-in page. Vixi fills it on that site only. Logins from 1Password or Bitwarden work too.</>],
          ["Your real browser profile (Chrome, Edge, Brave)", "Turn on Use My Real Browser Profile in Capabilities, Tools, Browser, or set browser.use_real_profile: true. Vixi copies your active profile's logins and cookies into its own folder and runs your browser on that copy. Your live profile is never opened."],
          ["Your open browser", "From the command line, /browser connect attaches Vixi to a Chrome, Brave, Chromium or Edge started with a debugging port."],
          ["The desktop app's preview", "Vixi can open a page in the preview pane beside the chat and click, type and scroll there while you watch."],
        ]} />
        <ol>
          <li>Pick the way that fits. A saved login is the simplest.</li>
          <li>Turn it on, or let Vixi ask for the login when it first needs it.</li>
          <li>Ask Vixi to use the site.</li>
        </ol>
        <p><code>/browser connect</code> is a command-line command. It doesn&apos;t work from the apps or a messaging chat. Your real profile is copied again when a new browser session starts, so logins you add in your own browser show up for Vixi too.</p>
        <p>The browser runs where Vixi runs. A <Link href="/docs/cloud">Vixi Cloud</Link> instance has its own browser. It can also use your own signed-in Chrome while you share it from the desktop app. In the Vixi desktop app, open Settings, then Gateways, then Vixi Cloud, choose <strong>Your Chrome</strong> or <strong>This computer</strong> under <strong>Your computer</strong>, and select <strong>Start sharing</strong>. A bar in the app shows what Vixi last did, and <strong>Stop</strong> ends sharing at once. On a Linux server with the <Link href="/docs/user-guide/features/bot-screen">Bot Screen</Link> set up, you can watch Vixi&apos;s browser and sign in yourself.</p>
      </Sec>

      <Sec page={P} id="what-it-can-do">
        <Table label="What Vixi can do in its browser" head={["Area", "Examples"]} rows={[
          ["Pages and tabs", "Open pages and tabs, wait for them to load, read the address and title"],
          ["Read", "The page's text and structure, and screenshots of the page"],
          ["Act", "Click, type, fill inputs, press keys, scroll, and answer alert and confirm dialogs"],
          ["Inspect", "Run JavaScript in the page, and send any Chrome DevTools command, for the console, network or cookies"],
          ["Fill", "Saved logins, cards, addresses and two-factor codes, without the values entering the chat"],
        ]} />
        <p>Most of this runs through one tool, <code>browser_exec</code>, which runs short Python scripts with browser helpers. Several steps can run as one call.</p>
      </Sec>

      <Sec page={P} id="what-you-see">
        <p>By default the browser runs in the background, with no window. To watch it, turn on headed mode (<code>browser.headed: true</code>), or let Vixi use the desktop app&apos;s preview pane, where it marks the parts of the page it works on.</p>
        <ul>
          <li><strong>Take over</strong>: in headed mode or the preview, the page is a normal window you can use. On a server with the <Link href="/docs/user-guide/features/bot-screen">Bot Screen</Link> set up, you can take over Vixi&apos;s browser and hand it back.</li>
          <li><strong>Stop</strong>: press Stop in the app, or send <code>/stop</code> in a chat.</li>
        </ul>
        <p>When Vixi attaches to your open browser through its debugging port, other programs on your computer can reach that port too. Close that browser when you are done.</p>
        <p>Turning off real-profile browsing deletes Vixi&apos;s copy of your profile the next time the browser is used.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <Diagram id="ub-svg" title="When Vixi asks in its browser" h={196}
          desc="Reading a page never asks. Clicking, typing and filling forms run as you asked, without a card for each step. Filling a saved card always asks for your approval first.">
          <Box x={20} y={20} w={200} h={76} t="Read" s={["Pages, text, screenshots"]} />
          <Box x={240} y={20} w={200} h={76} t="Act" s={["Click, type, fill"]} tone="k" />
          <Box x={460} y={20} w={200} h={76} t="Fill a card" s={["A saved card"]} tone="m" />
          <Arrow d="M120 98V128" /><Arrow d="M340 98V128" /><Arrow d="M560 98V128" />
          <Box x={20} y={130} w={200} h={52} t="Never asks" />
          <Box x={240} y={130} w={200} h={52} t="Runs as you asked" tone="k" />
          <Box x={460} y={130} w={200} h={52} t="Always your approval" tone="m" />
        </Diagram>
        <ul>
          <li><strong>Reading and acting:</strong> browser steps don&apos;t show a card for each click. If you want Vixi to check with you before it submits, sends or buys something, say so in your request.</li>
          <li><strong>Cards:</strong> every time Vixi fills a saved card, it asks you first, with the same prompt as a dangerous command. Runs with nobody present are refused, so a page can&apos;t make a scheduled task spend.</li>
          <li><strong>Closing your browser:</strong> if Vixi needs your browser closed to copy your profile, it asks before closing it.</li>
        </ul>
        <p>Approvals appear in the app or chat where you are talking to Vixi. Read <Link href="/docs/connections#approval-modes">approval modes</Link> for the full rules.</p>
      </Sec>

      <Sec page={P} id="privacy">
        <ul>
          <li>Real-profile browsing is off by default. A page Vixi visits runs with your real logins, so turn it on only when you want Vixi acting as you.</li>
          <li>Saved passwords are encrypted on the machine that runs Vixi and filled only on the exact site they were saved for. The model never sees them. The site you sign in to still gets the password, the same as when you type it.</li>
          <li>Pages are untrusted content: text on a page can&apos;t give Vixi new instructions. See <Link href="/docs/connections#untrusted-content">untrusted content</Link>.</li>
          <li>Remove saved logins in Settings, Passwords &amp; Logins, at any time.</li>
        </ul>
        <Note title="Safari and Firefox">
          <p>Vixi can&apos;t use Safari or Firefox. Real-profile browsing needs Chrome, Edge, Brave or Chromium as your default browser. With another default, Vixi uses a fresh browser without your logins and tells you why.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
