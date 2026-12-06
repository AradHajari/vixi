import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("computers");
const P = "computers" as const;

export default function Computers() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi lives in the cloud, but a lot of your work lives on your own computer: project folders, documents, apps that only run there. Pair a Mac, Windows PC or Linux computer and Vixi can work with the files in folders you choose, run commands there, use your installed coding agents, and operate the apps on its screen. You decide which folders and apps it may use, and it asks before it changes things.</p>
        <p>You can pair several computers. Each chat chooses which ones Vixi may use, from the device menu under the message box.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What&apos;s taking up space in my Downloads folder? Suggest what to delete.&rdquo;</li>
          <li>&ldquo;Rename the photos in Trip 2026 by date taken.&rdquo;</li>
          <li>&ldquo;Run the tests in my project on my Mac and fix what fails.&rdquo;</li>
          <li>&ldquo;Put the report you just made in my Documents folder.&rdquo;</li>
          <li>&ldquo;Open Numbers, make a chart from budget.numbers and export it as a PDF.&rdquo;</li>
          <li>&ldquo;Use Claude Code on my laptop to add dark mode to the app.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="pair">
        <ol>
          <li>Install the Vixi AI app for Mac, Windows or Linux from <Link href="/docs/downloads#apps">Downloads</Link> and sign in.</li>
          <li>Choose <strong>Set up this computer</strong> (on a Mac, <strong>Set up this Mac</strong>). The app pairs the computer with your account.</li>
          <li>Add the folders Vixi may use under <strong>Folders Vixi may use</strong>.</li>
          <li>For screen control, give the permissions the app asks for and choose the apps Vixi may use.</li>
        </ol>
        <p>On a server or a computer without a screen, use the command-line connector instead. See <Link href="/docs/multi-device#pair">Pair a computer</Link>.</p>
        <p>The computer connects out to Vixi, so you don&apos;t open any ports. If it goes offline, wake it and open the Vixi AI app. The app restarts its helper, or shows <strong>Reconnect</strong> if the computer was signed out.</p>
      </Sec>

      <Sec page={P} id="files-shell">
        <p>In the folders you allow, Vixi can list, read and write files, copy files from the chat or the cloud to your computer, and run shell commands. Long commands such as builds, tests and downloads keep running in the background and report back when they finish.</p>
        <Table label="Files and commands on your computer" head={["What", "Limits"]} rows={[
          ["Read a file", "Up to 512 KB per read. Larger files are read in parts."],
          ["Copy a file to your computer", "Up to 200 MB per file. An existing file is kept, and the new one gets a new name unless you ask to replace it."],
          ["Run a command", "Moves to the background after 75 seconds by default. A command can run for up to 1 hour."],
          ["Folders", "Only the folders you added. Add more in the Vixi AI app."],
        ]} />
        <p>How strictly commands are held to those folders depends on the system: macOS and Linux use an operating system sandbox where available, and Windows checks paths only. See <Link href="/docs/multi-device#workspaces">Folders and shell limits</Link>.</p>
        <p>In Settings, <strong>Full access to this computer</strong> lets Vixi run any command and reach any file you can, including your keychain and SSH keys. It is off by default, each computer has its own switch, and the app asks you to confirm before it turns on.</p>
      </Sec>

      <Sec page={P} id="computer-use">
        <p>With computer use, Vixi reads an app&apos;s window, clicks, types, uses menus, drags, scrolls and handles Save and Open dialogs. It works in the background where it can, so you keep your own mouse and keyboard. After each action it checks that something actually changed, and it says so honestly when nothing did.</p>
        <Diagram id="cu-svg" title="What computer use needs" h={210}
          desc="Computer use needs the Vixi AI app with its helper, the system permissions for screen reading and control, and at least one app you allowed. Then each action passes the chat's approval and the computer's own approval before it runs.">
          <Box x={20} y={20} w={200} h={70} t="Vixi AI app" s={["Paired and running"]} />
          <Box x={240} y={20} w={200} h={70} t="Permissions" s={["Accessibility, screen"]} />
          <Box x={460} y={20} w={200} h={70} t="Allowed apps" s={["At least one"]} />
          <Arrow d="M120 92V112H340V128" /><Arrow d="M340 92V128" /><Arrow d="M560 92V112H340V128" />
          <Box x={200} y={130} w={280} h={64} t="Vixi can use the screen" s={["Each action is checked first"]} tone="m" />
        </Diagram>
        <Table label="Computer use by system" head={["System", "Setup"]} rows={[
          ["macOS", "Give Vixi AI Accessibility and Screen Recording permission in System Settings, Privacy & Security. The app opens the right panes for you."],
          ["Windows and Linux", "Uses the driver bundled with the desktop app, on a computer with a desktop session. Where screen control isn't available, Vixi says so and works with files and commands only."],
        ]} />
        <p>Some apps can never be allowed because they would let Vixi widen its own access or reach saved secrets: on a Mac, System Settings, Keychain Access, Passwords and Vixi itself; on Windows and Linux, system password prompts, keyrings, password managers, security settings and Vixi itself.</p>
        <p>Where the computer supports it, Vixi can open a separate desktop of its own, so it can work with apps in front without touching what you see.</p>
      </Sec>

      <Sec page={P} id="watch">
        <p>The <strong>Live</strong> pane in the chat shows the screen of a computer while Vixi uses it. Select <strong>Take over</strong> to pause Vixi and use the computer yourself. On a Mac, Live view needs Screen Recording permission and can be turned off in the app&apos;s settings.</p>
      </Sec>

      <Sec page={P} id="run-here">
        <p>With the desktop app, <strong>Run Vixi on this computer</strong> moves your agent from the cloud to the computer while it is on. Your chats look the same on every device. When the computer sleeps or you turn it off, the cloud picks up where it left off. It is on by default.</p>
        <p>If several of your computers are on, <strong>Prefer this computer</strong> chooses which one runs Vixi. The others can still run helpers.</p>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>Local approval:</strong> by default, the computer asks before each action that changes something, such as a click, typing or opening an app. No answer in 60 seconds counts as no. If the app isn&apos;t responding, the action is refused at once. You can turn local approval off.</li>
          <li><strong>Chat approval:</strong> commands and file changes also follow the chat&apos;s <Link href="/docs/connections#approval-modes">approval mode</Link>. Allowing something in chat never widens the folders or apps allowed on the computer.</li>
          <li><strong>Secret fields:</strong> Vixi won&apos;t type into a field it recognizes as a password, PIN, card number or code, and it doesn&apos;t show their values to the model. You type those yourself.</li>
          <li><strong>Sessions end:</strong> a screen-control session ends after 8 hours, or after 30 minutes without use.</li>
          <li><strong>Emergency stop</strong> in the menu bar or the app ends screen control at once, refuses every waiting request, and stays on until you resume it.</li>
        </ul>
        <Note title="Websites go through your browser">
          <p>For websites, Vixi uses <Link href="/docs/your-browser">your own browser</Link> or the <Link href="/docs/research#cloud-browser">cloud browser</Link>, not screen control.</p>
        </Note>
        <p>For coding on your computer, see <Link href="/docs/coding">Coding</Link>. For how tool calls are routed between devices, see <Link href="/docs/multi-device">Devices and routing</Link>.</p>
      </Sec>
    </DocPage>
  );
}
