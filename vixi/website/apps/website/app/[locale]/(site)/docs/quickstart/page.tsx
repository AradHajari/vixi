import Link from "@vixi/ui/components/i18n/link";
import { INSTALL_COMMAND } from "@/components/docs/constants";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("quickstart");
const P = "quickstart" as const;

export default function Quickstart() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="before">
        <p>This page takes you from no account to a Vixi that can use your apps, your browser and your computer. Each step is optional after the first two: add the parts you need, when you need them.</p>
        <p>Running your own server instead? Install it first with the <Link href="/docs/self-hosting">self-hosting guide</Link>, then come back to step 2 and use your server&apos;s address.</p>
      </Sec>

      <Sec page={P} id="sign-up">
        <ol>
          <li>Go to <Link href="/signup">Create your Vixi</Link>.</li>
          <li>Continue with Apple or Google, or use your email with a password or a one-time code.</li>
          <li>Vixi sets up your private workspace while you wait. The first start takes a little longer than later ones.</li>
        </ol>
      </Sec>

      <Sec page={P} id="first-chat">
        <p>Type what you want done, the way you would ask a person. Vixi answers live and shows each step it takes, like searching the web or reading a page. Some things to try:</p>
        <ul>
          <li>&quot;Find three well-reviewed Italian restaurants near me that are open after 9 pm.&quot;</li>
          <li>&quot;Read this PDF and give me the five decisions I need to make.&quot; (attach the file)</li>
          <li>&quot;Make a spreadsheet comparing these four laptops on price, weight and battery life.&quot;</li>
          <li>&quot;Every weekday at 8, send me the weather and my first meeting.&quot;</li>
        </ul>
        <p>While it works you can type again to steer it, or press <strong>Stop</strong> (<kbd>Esc</kbd> on a computer). See <Link href="/docs/chat">Chat and steering</Link>.</p>
      </Sec>

      <Sec page={P} id="connect-apps">
        <p>Open <strong>Connections</strong> in the app and connect the accounts you want Vixi to use, such as Google, Microsoft, Slack, GitHub or Notion. Most open the provider&apos;s own sign-in page, so Vixi never sees your password. For many apps, reading is on from the start, and Vixi asks you the first time it needs to do more, like send an email. You can see and change this under <strong>What Vixi can do</strong> on each connection.</p>
        <p>See <Link href="/docs/integrations">Connected apps</Link> for the full list.</p>
      </Sec>

      <Sec page={P} id="add-devices">
        <Table label="Devices you can add" head={["Device", "What Vixi gets", "How"]} min={640} rows={[
          ["Your phone", "Chat, approvals and notifications on the go", <Link key="a" href="/downloads">Download the Android app</Link>],
          ["Your computer", "Files, terminal and apps in the folders and apps you allow", <>Install the desktop app and sign in. See <Link key="c" href="/docs/computers">Your computers</Link>.</>],
          ["Your browser", "Your open tabs and the sites you are signed in to", <>Add Vixi AI for Chrome. See <Link key="b" href="/docs/your-browser">Your own browser</Link>.</>],
        ]} />
        <p>Every device you sign in on appears under <strong>Devices</strong>, where you can remove it.</p>
      </Sec>

      <Sec page={P} id="approvals">
        <p>Choose how often Vixi asks before risky steps. You can change it in Settings or for one chat:</p>
        <ul>
          <li><strong>Ask every time:</strong> Vixi asks before each risky action.</li>
          <li><strong>Smart:</strong> a safety check allows clear cases and asks you about the rest.</li>
          <li><strong>Auto:</strong> Vixi asks only about the actions you keep turned on in Settings → Auto mode.</li>
        </ul>
        <p>Payments always need your approval on your device, whatever the mode. Read <Link href="/docs/connections#approval-modes">Approvals and secrets</Link> for the details.</p>
      </Sec>

      <Sec page={P} id="next">
        <ul>
          <li>Learn the words used across these docs: <Link href="/docs/concepts">Core concepts</Link>.</li>
          <li>See everything Vixi can do: <Link href="/docs/what-is-vixi#capabilities">the capability list</Link>.</li>
          <li>Tell Vixi about yourself so it can help better: <Link href="/docs/memory">Memory</Link>.</li>
          <li>Have a question: <Link href="/docs/faq">FAQ</Link>.</li>
        </ul>
        <Note title="Self-hosting in one command">
          <p>On a server with Docker, this installs Vixi and prints a private link to create the owner account:</p>
          <Code label="Copy install command">{INSTALL_COMMAND}</Code>
          <p>Read <Link href="/docs/self-hosting">Self-hosting</Link> before you make the server public.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
