import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("multiDevice");
const P = "multiDevice" as const;

export default function MultiDevice() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="how-devices-connect">
        <p>You have one Vixi, and every app is a window onto it. The desktop app, the mobile app and the web app all connect to the same agent: on Vixi Cloud, your own instance at its own address; otherwise, the gateway on your computer or server. On Vixi Cloud, you sign in with your Vixi account at <a href="https://app.tavix.dev">app.tavix.dev</a>, and your instance accepts only your account.</p>
        <Diagram id="hub-svg" title="Your apps around your Vixi" h={340}
          desc="Your Vixi is at the center. A phone and the web app are windows onto it. The desktop app connects to a Vixi on this computer or in the cloud. Chat apps and the terminal connect to it too. All of them share its chats, memory and settings.">
          <Box x={255} y={130} w={170} h={80} t="Your Vixi" s={["One agent, one memory"]} tone="m" />
          <Box x={20} y={20} w={170} h={76} t="Phone" s={["Chats and approvals"]} />
          <Box x={490} y={20} w={170} h={76} t="Web app" s={["Chats and approvals"]} />
          <Box x={20} y={244} w={170} h={76} t="Desktop app" s={["Local or Cloud Vixi"]} tone="k" />
          <Box x={255} y={254} w={170} h={66} t="Chat apps" s={["Telegram, Slack, more"]} tone="k" />
          <Box x={490} y={244} w={170} h={76} t="Terminal" s={["The hermes CLI"]} tone="k" />
          <Arrow d="M192 84 252 138" /><Arrow d="M488 84 428 138" /><Arrow d="M192 256 252 202" /><Arrow d="M340 251V214" /><Arrow d="M488 256 428 202" />
        </Diagram>
        <p>The agent runs in one place: your Cloud instance, your computer or your server. Phones and browsers never run it. A Vixi on your computer and your Cloud Vixi are separate agents, each with its own chats and memory. The desktop app can keep both connected and switch between them.</p>
      </Sec>
      <Sec page={P} id="pair">
        <p>There is no pairing step and no separate connector. On a Mac, PC or Linux desktop, install the Vixi app and choose <strong>Run on this computer</strong> or <strong>Connect to Vixi Cloud</strong>. On a server with no screen, install the command-line version and set it up from the terminal:</p>
        <Code label="Copy install commands">{`curl -fsSL https://tavix.dev/install.sh | bash
hermes setup
hermes gateway install`}</Code>
        <p>On Windows, install with <code>irm https://tavix.dev/install.ps1 | iex</code> in PowerShell. To reach a Vixi on your own server from the apps, see <Link href="/docs/self-host">Self-host</Link> and the <Link href="/docs/user-guide/multi-connection-desktop">desktop connections reference</Link>.</p>
        <Table label="Common hermes commands" head={["Command", "What it does"]} rows={[
          [<code key="l">hermes setup</code>, "Choose a model provider and other settings"],
          [<code key="w">hermes gateway setup</code>, "Set up messaging channels such as Telegram"],
          [<code key="s">hermes gateway install</code>, "Run the gateway as a background service"],
          [<code key="d">hermes gateway status</code>, "Show whether the gateway is running"],
          [<code key="r">hermes doctor</code>, "Find problems with the setup and its dependencies"],
          [<code key="o">hermes update</code>, "Update to the latest release"],
        ]} />
      </Sec>
      <Sec page={P} id="workspaces">
        <p>Vixi&apos;s terminal runs where you choose: on the machine itself, in a container, or on another machine over SSH. File writes have their own limits, whichever you choose:</p>
        <Table label="Where commands run" head={["Terminal", "Shell protection"]} rows={[
          ["local (default)", "Commands run as your user on the machine that runs Vixi. Dangerous patterns follow your approval mode."],
          ["docker", "Commands run in a container with hardened settings. Dangerous-command checks are skipped, because the container is the boundary."],
          ["ssh", "Commands run on another machine you name, as that machine's user. Dangerous-command checks still apply."],
        ]} />
        <Note title="Limiting file writes">
          <p>File writes to credential stores such as <code>~/.ssh</code> and to Vixi&apos;s own secret files are always blocked. Set <code>HERMES_WRITE_SAFE_ROOT</code> to keep Vixi&apos;s file writes inside the folders you list. It doesn&apos;t limit what a shell command can touch. Use a container for that.</p>
        </Note>
        <p>To be asked before every command that matches a dangerous pattern, use <strong>Manual</strong> approvals. See the <Link href="/docs/user-guide/security">security reference</Link>.</p>
      </Sec>
      <Sec page={P} id="computer-use">
        <p>With computer use, Vixi can see and control apps on a computer&apos;s screen. It uses the open-source <code>cua-driver</code>, which reads each window&apos;s accessibility tree and screenshots and acts in the background. On a Mac it can&apos;t do anything until you:</p>
        <ol>
          <li>Give the CuaDriver helper <strong>Accessibility</strong> and <strong>Screen Recording</strong> permission in macOS System Settings.</li>
          <li>Turn on the Computer Use tools in the app, or with <code>hermes tools</code>.</li>
        </ol>
        <p>On Windows there is nothing to grant. On Linux it needs a desktop session with a display. Computer use acts on the machine that runs Vixi, never on the computer you are looking at it from. If your desktop app is connected to Vixi Cloud, computer use doesn&apos;t reach your laptop.</p>
        <p>Every click, keystroke, drag and scroll goes through the same approval check as a dangerous command. Where nobody can answer, such as in a scheduled task, the action is refused.</p>
        <p>Some key combinations are always blocked, such as emptying the trash, locking the screen and logging out. Vixi is told never to type passwords or click permission dialogs. Read more in the <Link href="/docs/user-guide/features/computer-use">computer use reference</Link>.</p>
      </Sec>
      <Sec page={P} id="your-browser">
        <p>Vixi&apos;s browser is a clean Chromium by default, with none of your logins. It can use your logins through saved logins, a copy of your real browser profile, or a browser you already have open.</p>
        <Table label="Supported browsers" head={["Browser", "How it connects"]} rows={[
          ["Chrome, Edge, Brave, Chromium", "Real-profile browsing copies your active profile for Vixi's own use. /browser connect attaches to an open browser through its debugging port."],
          ["Safari, Firefox", "Not supported. Vixi uses its own Chromium instead."],
        ]} />
        <p>There is no browser extension. The browser runs where Vixi runs, so a Cloud Vixi&apos;s browser is in your instance. It uses the Chrome on your computer only while you share it from the desktop app, under Settings, Gateways, Vixi Cloud. See <Link href="/docs/your-browser">Your own browser</Link>.</p>
      </Sec>
      <Sec page={P} id="routing">
        <Diagram id="route-svg" title="Approval and limits for a tool call" h={356}
          desc="The agent chooses a tool. The approval check applies your mode and the always-blocked list. If it needs to ask, an approval appears in your app or chat. An allowed call goes to the terminal backend, which applies the protected-path limits before it runs. A refused call stops.">
          <Box x={20} y={20} w={170} h={76} t="Agent" s={["Picks a tool"]} />
          <Arrow d="M192 58H252" />
          <Box x={255} y={20} w={170} h={76} t="Approval check" s={["Mode and blocklist"]} tone="k" />
          <Arrow d="M427 58H487" /><Label x={457} y={48} mid>Ask</Label>
          <Box x={490} y={20} w={170} h={76} t="Approval" s={["In your app or chat"]} tone="m" />
          <Arrow d="M340 98V137" /><Label x={330} y={124} end>Allowed</Label>
          <Arrow d="M575 98V178H429" /><Label x={585} y={142}>Allowed</Label>
          <Box x={255} y={140} w={170} h={76} t="Terminal backend" s={["Local, Docker or SSH"]} />
          <Arrow d="M340 218V257" />
          <Box x={255} y={260} w={170} h={76} t="Path limits" s={["Protected files"]} tone="k" />
          <Arrow d="M427 298H487" /><Label x={457} y={288} mid>OK</Label>
          <Box x={490} y={260} w={170} h={76} t="Run" s={["The result goes back"]} tone="m" />
          <Arrow d="M253 298H193" /><Label x={223} y={288} mid>No</Label>
          <Box x={20} y={260} w={170} h={76} t="Refused" s={["The agent sees why"]} />
        </Diagram>
        <Table label="Where tools run" head={["Tool", "Where it runs", "What it does"]} rows={[
          [<code key="a">terminal</code>, "Vixi's terminal backend", "Runs a shell command"],
          [<code key="b">read_file</code>, "Where Vixi works", "Reads a file"],
          [<code key="c">search_files</code>, "Where Vixi works", "Finds files and searches inside them"],
          [<span key="d"><code>write_file</code>, <code>patch</code></span>, "Where Vixi works", "Writes or edits a file"],
          [<code key="e">execute_code</code>, "Where Vixi works", "Runs a Python script that can call Vixi's tools"],
          [<code key="f">computer_use</code>, "The machine that runs Vixi", "Sees and controls apps"],
          [<code key="g">browser_exec</code>, "Vixi's browser", "Reads and controls pages"],
        ]} min={600} />
      </Sec>
      <Sec page={P} id="approvals">
        <p>One approval mode covers every app you use with the same Vixi. An approval appears in the app or chat where you are talking to Vixi, including your phone. Messaging chats answer with yes or no, or <code>/approve</code> and <code>/deny</code>.</p>
        <p>An approval nobody answers is <strong>denied</strong> after 5 minutes by default, never approved. See <Link href="/docs/connections#answer-timer">the answer timer</Link> for how to change it.</p>
      </Sec>
    </DocPage>
  );
}
