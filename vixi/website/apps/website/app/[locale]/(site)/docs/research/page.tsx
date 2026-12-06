import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("research");
const P = "research" as const;

export default function Research() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi can look things up on the web, read pages and PDFs, compare sources and answer with links to where each fact came from. When a site needs real clicks, such as a form, a search filter or a list that loads as you scroll, Vixi uses a real browser.</p>
        <p>That browser isn&apos;t signed in to your accounts. On your own computer, Vixi can use <Link href="/docs/your-browser">your own browser</Link> instead, where you are already signed in.</p>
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
          desc="A question goes to web search. Vixi reads the best pages directly. If a page needs scripts, clicks or forms, it opens a browser. If the page needs your own login, it can use your own browser.">
          <Box x={20} y={20} w={150} h={72} t="Your question" tone="m" />
          <Arrow d="M172 56H202" />
          <Box x={205} y={20} w={150} h={72} t="Web search" s={["Several queries"]} tone="k" />
          <Arrow d="M357 56H387" />
          <Box x={390} y={20} w={270} h={72} t="Read the best pages" s={["Pages and PDFs, with citations"]} tone="k" />
          <Arrow d="M460 94V133" /><Arrow d="M600 94V114H600V133" />
          <Box x={350} y={136} w={170} h={70} t="Browser" s={["Scripts, clicks, forms"]} />
          <Box x={535} y={136} w={125} h={70} t="Your browser" s={["Your logins"]} />
        </Diagram>
        <ol>
          <li>For a broad question, Vixi runs a few different searches with <code>web_search</code>.</li>
          <li>It reads the most promising pages itself with <code>web_extract</code>, not only the search snippets. PDFs work too.</li>
          <li>With the grounded-citations skill, Vixi ties each claim to a page it actually read, and says so when a source doesn&apos;t give a number instead of guessing.</li>
          <li>Claims carry links to their sources, and Vixi points out when sources disagree or look out of date.</li>
        </ol>
        <p>For a big research task with many long sources, Vixi can give each source to a <Link href="/docs/delegation">subagent</Link> so the main chat stays short. If you want something to keep, ask for a report and Vixi writes it as a document. See <Link href="/docs/files">Files and documents</Link>.</p>
      </Sec>

      <Sec page={P} id="cloud-browser">
        <p>The browser is a real Chromium that Vixi drives with code. It can open pages, read them, click, type, fill forms, take screenshots and download files. By default Vixi starts its own Chromium where it runs, with no key or setup. It can also use a cloud browser service such as Browserbase or Browser Use, with your own key.</p>
        <ul>
          <li>Each step shows in the chat, so you can see what it is doing.</li>
          <li>For a long list, Vixi collects results with code as it goes, then counts, removes duplicates and sorts them.</li>
          <li>Downloads are saved where Vixi runs, where it can read them or send them to you.</li>
        </ul>
      </Sec>

      <Sec page={P} id="take-over">
        <p>On your own computer, turn on a visible browser window (<code>browser.headed: true</code>) to watch Vixi work and step in yourself, for example to sign in, enter a 2FA code or solve a CAPTCHA. Then tell Vixi to carry on. Where the Bot Desktop screen runs, you can take over the bot&apos;s browser, sign in and hand it back the same way.</p>
        <p>With <code>/browser connect</code>, Vixi drives your own Chrome, Brave or Edge, so you see every step and can click in it yourself.</p>
        <Table label="How long the browser stays open" head={["Situation", "How long the page stays"]} rows={[
          ["After a turn ends", "Vixi's own browser closes after each reply, unless the visible window is on"],
          ["Nothing happening", "Idle browsers close after an inactivity timeout"],
        ]} />
      </Sec>

      <Sec page={P} id="sign-in">
        <p>When a site needs a login, Vixi can use:</p>
        <ol>
          <li><strong>A saved login.</strong> With <code>browser_vault</code>, Vixi fills a saved login, card or one-time code, only on the site it was saved for. The secret never enters the chat. It can also use 1Password or Bitwarden.</li>
          <li><strong>Your own browser</strong>, through <code>/browser connect</code>, with the sites you are already signed in to.</li>
          <li><strong>You.</strong> In a visible browser, you sign in yourself, including with Google or another single sign-on, then tell Vixi to carry on.</li>
          <li><strong>A new saved login.</strong> Vixi asks you for it in a separate prompt, not in the chat, and saves it in your credential vault.</li>
        </ol>
        <p>See the <Link href="/docs/user-guide/features/credential-vault">credential vault</Link> for how saved logins are stored.</p>
        <Note title="Don't paste passwords into the chat">
          <p>Passwords and codes belong in the vault prompt. Anything you paste into a message goes to your model provider and stays in the chat history.</p>
        </Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>The browser has no access to your accounts unless you sign in, connect your own browser or save a login.</li>
          <li>Some sites block automated browsers. The blocked-page-recovery skill tries other ways in, and Vixi tells you when it can&apos;t get through.</li>
          <li>Web pages are untrusted. Text on a page can try to give Vixi instructions, so risky commands still go through your approval mode. See <Link href="/docs/privacy-security">Security and privacy</Link>.</li>
          <li>Approvals check commands, not every click in a browser. For anything that spends money or sends as you, ask Vixi to stop and show you before the last step.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
