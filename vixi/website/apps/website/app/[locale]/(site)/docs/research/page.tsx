import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("research");
const P = "research" as const;

export default function Research() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi can look things up on the web, read pages and PDFs, compare sources and answer with links to where each fact came from. When a site needs real clicks, such as a form, a search filter or a list that loads as you scroll, Vixi uses its own browser in the cloud. You can watch that browser live and take over at any time.</p>
        <p>The cloud browser is not signed in to your accounts. For sites where you are already signed in, Vixi uses <Link href="/docs/your-browser">your own browser</Link> instead.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What changed in the new EU battery rules? Link the official text.&rdquo;</li>
          <li>&ldquo;Summarize this link and tell me what the critics say.&rdquo;</li>
          <li>&ldquo;Compare reviews of these two vacuum cleaners and pick one.&rdquo;</li>
          <li>&ldquo;Go to the city&apos;s site and find the form for a parking permit. Fill it in up to the payment step.&rdquo;</li>
          <li>&ldquo;Collect every product name and price on this page into a spreadsheet.&rdquo;</li>
          <li>&ldquo;Download the annual report PDF from their investor page.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="how-research-works">
        <Diagram id="research-svg" title="How Vixi chooses a way to read the web" h={222}
          desc="A question goes to web search. Vixi reads the best pages directly. If a page needs a login, scripts or clicks, it opens the cloud browser. If the page needs your own login, it uses your own browser.">
          <Box x={20} y={20} w={150} h={72} t="Your question" tone="m" />
          <Arrow d="M172 56H202" />
          <Box x={205} y={20} w={150} h={72} t="Web search" s={["Several queries"]} tone="k" />
          <Arrow d="M357 56H387" />
          <Box x={390} y={20} w={270} h={72} t="Read the best pages" s={["Pages and PDFs, with citations"]} tone="k" />
          <Arrow d="M460 94V133" /><Arrow d="M600 94V114H600V133" />
          <Box x={350} y={136} w={170} h={70} t="Cloud browser" s={["Scripts, clicks, forms"]} />
          <Box x={535} y={136} w={125} h={70} t="Your browser" s={["Your logins"]} />
        </Diagram>
        <ol>
          <li>For a broad question, Vixi runs a few different searches at once.</li>
          <li>It reads the most promising pages itself, not only the search snippets. PDFs work too. Very long pages are saved to a file so it can read the parts it skipped.</li>
          <li>Prices, specs, ratings and terms come only from pages it actually read. If a source doesn&apos;t say, Vixi says &ldquo;not stated&rdquo; instead of guessing.</li>
          <li>Claims carry links to their sources, and Vixi points out when sources disagree or look out of date.</li>
        </ol>
        <p>For a big research task with many long sources, Vixi can give each source to a <Link href="/docs/delegation">helper</Link> so the main chat stays short. If you want something to keep, ask for a report and Vixi writes it as a document. See <Link href="/docs/files">Files and documents</Link>.</p>
      </Sec>

      <Sec page={P} id="cloud-browser">
        <p>The cloud browser is a real Chromium browser running next to your workspace. Vixi can open tabs, read pages, click, type, fill forms, drag, take screenshots and download files. Downloads land in your workspace, where Vixi can read them or share them with you.</p>
        <ul>
          <li>Each step shows in the chat, and the pages appear in the <strong>Live</strong> pane with a labelled cursor so you can see what it is doing.</li>
          <li>For a long list, Vixi saves results to a file as it goes, then counts, removes duplicates and sorts them.</li>
          <li>A single browser step can run for up to 30 minutes.</li>
        </ul>
      </Sec>

      <Sec page={P} id="take-over">
        <p>Select <strong>Take over</strong> in the Live pane to click and type in the cloud browser yourself, then <strong>Hand back to Vixi</strong>. You can use the address bar and Back, Forward and Reload. While Vixi is acting in a tab you can watch but not type.</p>
        <p>Vixi can also hand a tab to you on purpose, for example to sign in, enter a 2FA code or solve a CAPTCHA. It leaves the page open with a short note, ends its turn, and continues when you select Done.</p>
        <Table label="How long tabs stay open" head={["Situation", "How long the page stays"]} rows={[
          ["After a turn ends", "About 10 minutes, so you can look at it or take over"],
          ["Vixi handed you the page", "Up to 30 minutes, or until you select Done"],
        ]} />
      </Sec>

      <Sec page={P} id="sign-in">
        <p>When a site needs a login, Vixi tries these in order:</p>
        <ol>
          <li><strong>A saved site login.</strong> Vixi fills the password only on the site it was saved for and refuses look-alike sites. It never sees the password.</li>
          <li><strong>Hand the page to you</strong> (the default). You sign in yourself, including with Google or another single sign-on, then select Done.</li>
          <li><strong>Save a login</strong>, only if you ask or the task repeats on a schedule. You type it into a secure sheet, not into the chat. It is stored in your encrypted <Link href="/docs/connections#vault">vault</Link>.</li>
          <li><strong>A 2FA code</strong> goes in through the same secure sheet, or from a saved authenticator.</li>
        </ol>
        <p>You can see and remove saved site logins in Connections under <strong>Saved site logins</strong>.</p>
        <Note title="Don't paste passwords into the chat">
          <p>Passwords and codes belong in the secure sheet. Vixi won&apos;t save, repeat or remember a password or recovery code you paste into a message.</p>
        </Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>The cloud browser has no access to your accounts unless you sign in during a handoff or save a login.</li>
          <li>Some sites block automated browsers or show extra checks. Vixi hands you the page when that happens.</li>
          <li>Web pages are untrusted. Text on a page can&apos;t give Vixi instructions. See <Link href="/docs/connections#untrusted-content">untrusted content</Link>.</li>
          <li>Buying, booking, sending or posting asks first unless your approval mode allows it. Paying always needs your approval on your device. See <Link href="/docs/payments">Payments</Link>.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
