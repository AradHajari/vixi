import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("yourBrowser");
const P = "yourBrowser" as const;

export default function YourBrowser() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Many things you want done live behind your own logins: your email in a tab, an online store account, a school portal, a work tool with single sign-on. Instead of asking for passwords, Vixi can use the browser you already use, with the sign-ins you already have. You see every tab it touches and can take over or stop it with one click.</p>
        <p>This is different from Vixi&apos;s <Link href="/docs/research#cloud-browser">cloud browser</Link>, which has none of your logins.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What tabs do I have open? Close the ones from yesterday&apos;s research.&rdquo;</li>
          <li>&ldquo;Check my order history on the store and tell me when the blender arrives.&rdquo;</li>
          <li>&ldquo;Summarize the Teams meeting notes I have open.&rdquo;</li>
          <li>&ldquo;Fill in this form with my details from the PDF I sent you.&rdquo;</li>
          <li>&ldquo;Record a GIF of you going through the sign-up flow.&rdquo;</li>
          <li>&ldquo;Why is this page broken? Check the console and network errors.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <Table label="Supported browsers" head={["Browser", "How to connect"]} rows={[
          ["Chrome, Edge, Brave, Arc and other Chromium browsers", <>Install <strong>Vixi AI for Chrome</strong> from the Chrome Web Store, or as a zip from <Link href="/docs/downloads#extension">Downloads</Link>. Open it and approve the browser in the Vixi app.</>],
          ["Safari on a Mac", "Through the Vixi AI app for Mac. Turn on Safari control there. It needs macOS Automation permission and Safari's Allow JavaScript from Apple Events setting. There is no Safari extension."],
        ]} />
        <ol>
          <li>Open the extension. It shows a code and opens a page in the Vixi app.</li>
          <li>Select <strong>Allow</strong> in the app. You can also approve the code from your phone in Connections.</li>
          <li>The browser now appears as a device. Ask Vixi to use it.</li>
        </ol>
        <p>The browser connects out to Vixi, so you don&apos;t open any ports. If it shows as offline, Chrome is usually closed, the computer is asleep, or the extension was removed. Opening Chrome usually reconnects it. You can also ask Vixi to &ldquo;reconnect my browser&rdquo; and it shows the right button.</p>
        <p>If you <Link href="/docs/self-hosting">host Vixi yourself</Link>, point the extension at your server in its options, or download the zip from your own server, which is already set up for it.</p>
      </Sec>

      <Sec page={P} id="what-it-can-do">
        <Table label="What Vixi can do in your browser" head={["Area", "Examples"]} rows={[
          ["Tabs and windows", "List open tabs, open, close, switch, pin, mute, group tabs, open and resize windows"],
          ["Read", "Page outline with clickable parts, readable text or just the article, screenshots of a page or element, find an element by description"],
          ["Act", "Click, type, press keys, choose options, fill whole forms, scroll, hover menus, drag and drop, upload files"],
          ["Inspect", "Console messages, page errors, network requests, page storage, dialogs, the page's HTML"],
          ["Other", "Save a page as PDF to your workspace, see your downloads, record a GIF of the steps, emulate a phone screen"],
        ]} />
        <p>Several steps can run as one batch, and each step is still checked for approval on its own.</p>
      </Sec>

      <Sec page={P} id="what-you-see">
        <p>Vixi opens its tabs in the background and puts them in a red <strong>Vixi</strong> tab group. A tab it is using shows a red outline and a small bar that says &ldquo;Vixi is using this tab&rdquo;, with two buttons:</p>
        <ul>
          <li><strong>Take over</strong>: Vixi pauses in that tab until you select <strong>Hand back to Vixi</strong>.</li>
          <li><strong>Stop</strong>: Vixi stops in that tab. It continues only after your next message.</li>
        </ul>
        <p>A cursor with a short label shows what it is doing, such as &ldquo;Reading the page&rdquo; or &ldquo;Clicking Sign in&rdquo;. Labels never show what is typed or a field&apos;s value. If you click or type in the page yourself, Vixi notices and reads the page again before its next step. You can also pause the extension from its popup.</p>
        <p>Chrome shows its own bar saying that an extension is debugging the browser. Chrome adds it and it can&apos;t be hidden. The extension lets go of a tab after 30 seconds without use.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <Diagram id="ub-svg" title="When Vixi asks in your browser" h={196}
          desc="Reading a page never asks. Acting asks every time in Ask every time mode. In Auto, Vixi asks before actions that buy, pay, send, post, delete, submit or upload, unless you allowed that kind of action. Paying always needs your approval on your device.">
          <Box x={20} y={20} w={200} h={76} t="Read" s={["Tabs, text, screenshots"]} />
          <Box x={240} y={20} w={200} h={76} t="Act" s={["Click, type, select"]} tone="k" />
          <Box x={460} y={20} w={200} h={76} t="Pay" s={["Buy, rent, subscribe"]} tone="m" />
          <Arrow d="M120 98V128" /><Arrow d="M340 98V128" /><Arrow d="M560 98V128" />
          <Box x={20} y={130} w={200} h={52} t="Never asks" />
          <Box x={240} y={130} w={200} h={52} t="Depends on the mode" tone="k" />
          <Box x={460} y={130} w={200} h={52} t="Always your approval" tone="m" />
        </Diagram>
        <ul>
          <li><strong>Ask every time:</strong> every click, typing, acting key press, selection, upload, closed tab and script shows an approval card.</li>
          <li><strong>Auto:</strong> Vixi goes ahead, but a click or key press that would buy, pay, send, post, delete, submit or upload shows a card unless you allowed that kind of action. Vixi judges this from the button or form just before it acts.</li>
          <li><strong>Payments:</strong> Vixi never clicks Place order, Buy or Pay before you approve the payment on your device. See <Link href="/docs/payments">Payments</Link>.</li>
        </ul>
        <p>Approval cards appear in the chat on all your devices. Read <Link href="/docs/connections#approval-modes">approval modes</Link> for the full rules.</p>
      </Sec>

      <Sec page={P} id="privacy">
        <ul>
          <li>Vixi only acts in your browser when a chat asks it to. It can&apos;t open browser pages such as settings, the Web Store or other extensions.</li>
          <li>Password and hidden field values are masked when Vixi reads a page&apos;s HTML. Values that look like tokens are masked in storage and network results, and cookies are listed by name only.</li>
          <li>Pages are untrusted content: text on a page can&apos;t give Vixi new instructions. See <Link href="/docs/connections#untrusted-content">untrusted content</Link>.</li>
          <li>Remove the browser from your devices in the app at any time, or remove the extension.</li>
        </ul>
        <Note title="Safari differences">
          <p>In Safari, clicks and typing are simulated by a script in the page, so a few sites may ignore them. Safari can&apos;t save pages as PDF, list downloads or pin and mute tabs, and screenshots need Screen Recording permission.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
