import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("multiDevice");
const P = "multiDevice" as const;

export default function MultiDevice() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="how-devices-connect">
        <p>Every device connects outbound to the edge, so you don&apos;t open a port on your computer. Each paired computer or browser has its own Ed25519 key. It gets access tokens that last 15 minutes, and its refresh token changes each time it is used.</p>
        <Diagram id="hub-svg" title="Devices around the edge" h={340}
          desc="The edge is at the center. A phone and a web app are screens. A computer provides folders, a shell and allowed apps. A Chrome extension provides tabs. The workspace runs the agent. All of them connect outbound to the edge.">
          <Box x={255} y={130} w={170} h={80} t="Edge" s={["Live connections"]} tone="m" />
          <Box x={20} y={20} w={170} h={76} t="Phone" s={["Chats and approvals"]} />
          <Box x={490} y={20} w={170} h={76} t="Web app" s={["Chats and approvals"]} />
          <Box x={20} y={244} w={170} h={76} t="Computer" s={["Files, shell, apps"]} tone="k" />
          <Box x={255} y={254} w={170} h={66} t="Workspace" s={["The agent"]} tone="k" />
          <Box x={490} y={244} w={170} h={76} t="Chrome extension" s={["Your tabs"]} tone="k" />
          <Arrow d="M192 84 252 138" /><Arrow d="M488 84 428 138" /><Arrow d="M192 256 252 202" /><Arrow d="M340 251V214" /><Arrow d="M488 256 428 202" />
        </Diagram>
        <p>The agent normally runs in your workspace on the server. It can also run on an eligible computer. Another eligible computer can run a helper. Phones and browsers never run the agent.</p>
      </Sec>
      <Sec page={P} id="pair">
        <p>On a Mac, PC or Linux desktop, install the Vixi AI app and sign in. The app includes the connector. On a server with no screen, install the connector and sign in from the terminal:</p>
        <Code label="Copy connector commands">{`vixi-node login --server https://your-server.example
vixi-node workspaces add ~/projects
vixi-node run`}</Code>
        <p><code>login</code> prints a code. Approve it in the app under Devices. Use <code>--server</code> only if you self-host. You can also revoke a device in the app.</p>
        <Table label="Common vixi-node commands" head={["Command", "What it does"]} rows={[
          [<code key="l">vixi-node login [--server URL]</code>, "Pair this computer and show a one-time approval code"],
          [<code key="w">vixi-node workspaces add &lt;dir&gt;</code>, "Allow Vixi to read and run commands inside a folder"],
          [<code key="s">vixi-node status</code>, "Show pairing state, connection, allowed folders and local coders"],
          [<code key="d">vixi-node doctor</code>, "Check DNS, TLS, clock, auth token, WebSocket and helper status"],
          [<code key="r">vixi-node control resume</code>, "Re-enable computer control after an Emergency stop"],
          [<code key="o">vixi-node logout</code>, "Revoke this computer and remove local tokens"],
        ]} />
      </Sec>
      <Sec page={P} id="workspaces">
        <p>File tools work only in the folders you add. The connector resolves links before it checks a path. Shell limits depend on the operating system:</p>
        <Table label="Shell limits by system" head={["System", "Shell protection"]} rows={[
          ["macOS", "A Seatbelt sandbox limits files to allowed, temporary, system and toolchain folders. If the sandbox can't start, the command fails."],
          ["Linux", "Landlock limits files in a similar way. Bubblewrap is the fallback. If neither is available, paths are only checked."],
          ["Windows", "Paths are only checked. There is no operating system sandbox for the connector's shell commands."],
        ]} />
        <Note title="Where only paths are checked">
          <p>On Windows, and on Linux without a sandbox, a command starts in an allowed folder and obvious outside paths are refused. The program it starts can still open other files. Results show <code>confinement: &quot;checked&quot;</code>. Use the file tools when you need a strict folder limit.</p>
        </Note>
        <p>To approve each command at the computer, run <code>vixi-node policy --require-local-approval on</code>.</p>
      </Sec>
      <Sec page={P} id="computer-use">
        <p>With computer use, Vixi can see and control apps on a computer&apos;s screen. It uses the open-source <code>cua-driver</code>, which reads the accessibility tree and screenshots, with a deny-by-default list of allowed apps. On a Mac it can&apos;t do anything until you:</p>
        <ol>
          <li>Give the app <strong>Accessibility</strong> and <strong>Screen Recording</strong> permission in macOS System Settings.</li>
          <li>Choose at least one app Vixi may use. System Settings, password managers such as Passwords and Keychain Access, and Vixi itself are never allowed.</li>
        </ol>
        <p>On Windows and Linux, the desktop app bundles the same driver and needs a desktop session. System password prompts, keyrings, password managers, security settings and Vixi itself are never allowed there. Terminals, file managers, settings and task managers always ask. If a computer can&apos;t support screen control, it offers files and commands only.</p>
        <p>By default, the Mac asks before each action that changes something, such as a click or typing. A request that gets no answer within 60 seconds is denied. If the Vixi AI app isn&apos;t responding, the request is denied right away. You can turn these local approvals off.</p>
        <p>Vixi won&apos;t type into a field it recognizes as secret, such as a password or card number. It can miss a field it hasn&apos;t read. A session ends after 8 hours, or after 30 minutes without use. <strong>Emergency stop</strong> ends it immediately.</p>
      </Sec>
      <Sec page={P} id="your-browser">
        <p>Your own browser is separate from Vixi&apos;s cloud browser, which doesn&apos;t have your logins. The <code>user_browser_*</code> tools can read and use your open tabs, including sites where you are signed in.</p>
        <Table label="Supported browsers" head={["Browser", "How it connects"]} rows={[
          ["Chrome, Edge, Brave, Arc", "The Vixi AI for Chrome extension pairs as its own device and uses Chrome's debugger. Chrome shows a bar while it is in use."],
          ["Safari on a Mac", "The connector uses Apple Events. It is off by default. It needs Automation permission and Safari's Allow JavaScript from Apple Events setting. Screenshots also need Screen Recording."],
        ]} />
        <p>There is no Safari extension. In Safari, clicks and typing are simulated by a script on the page, so some sites may ignore them.</p>
      </Sec>
      <Sec page={P} id="routing">
        <Diagram id="route-svg" title="Routing and approval for a device action" h={356}
          desc="The agent chooses a device tool. The workspace checks the approval mode and fixed limits. If it needs to ask, a card appears on your screens. An allowed action goes through the edge to the device, which applies its own limits before it runs. A refused action stops.">
          <Box x={20} y={20} w={170} h={76} t="Agent" s={["Picks a tool and device"]} />
          <Arrow d="M192 58H252" />
          <Box x={255} y={20} w={170} h={76} t="Workspace check" s={["Mode and fixed limits"]} tone="k" />
          <Arrow d="M427 58H487" /><Label x={457} y={48} mid>Ask</Label>
          <Box x={490} y={20} w={170} h={76} t="Approval card" s={["On your screens"]} tone="m" />
          <Arrow d="M340 98V137" /><Label x={330} y={124} end>Allowed</Label>
          <Arrow d="M575 98V178H429" /><Label x={585} y={142}>Allowed</Label>
          <Box x={255} y={140} w={170} h={76} t="Edge" s={["Routes to the device"]} />
          <Arrow d="M340 218V257" />
          <Box x={255} y={260} w={170} h={76} t="Device check" s={["Folders, apps, asks"]} tone="k" />
          <Arrow d="M427 298H487" /><Label x={457} y={288} mid>OK</Label>
          <Box x={490} y={260} w={170} h={76} t="Run" s={["The result goes back"]} tone="m" />
          <Arrow d="M253 298H193" /><Label x={223} y={288} mid>No</Label>
          <Box x={20} y={260} w={170} h={76} t="Refused" s={["The agent sees why"]} />
        </Diagram>
        <Table label="Device tools" head={["Tool", "Where it runs", "What it does"]} rows={[
          [<code key="a">nodes_list</code>, "Workspace", "Lists your devices and what they can do"],
          [<code key="b">node_run</code>, "Computer", "Runs a shell command"],
          [<code key="c">node_read_file</code>, "Computer", "Reads a file in an allowed folder"],
          [<span key="d"><code>node_write_file</code>, <code>node_put_file</code></span>, "Computer", "Writes or copies a file to an allowed folder"],
          [<code key="e">node_list_files</code>, "Computer", "Lists an allowed folder"],
          [<code key="f">computer_use</code>, "Computer", "Sees and controls allowed apps"],
          [<code key="g">user_browser_*</code>, "Your browser", "Reads and controls tabs"],
        ]} min={600} />
      </Sec>
      <Sec page={P} id="approvals">
        <p>The workspace&apos;s approval mode and the device&apos;s own limits are separate. Allowing an action in chat doesn&apos;t widen the folders or apps allowed on a device. Payments always need your approval with Face ID, a fingerprint or a passkey.</p>
        <p>In some modes, an unanswered card can be <strong>approved automatically</strong> after a short wait. See <Link href="/docs/connections#answer-timer">the answer timer</Link> for its limits and how to turn it off.</p>
      </Sec>
    </DocPage>
  );
}
