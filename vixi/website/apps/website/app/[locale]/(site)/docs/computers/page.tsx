import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("computers");
const P = "computers" as const;

export default function Computers() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>With the desktop app, Vixi can run on your own Mac, Windows PC or Linux computer. Its terminal, file tools and computer use then work on that computer, with your files and apps. There is no separate connector to pair: the computer that runs Vixi is the one it works on. It asks before risky steps, as your approval mode says.</p>
        <p>If your Vixi runs in Vixi Cloud or on a server, its tools run there, not on your laptop. A Cloud Vixi can use this computer and your Chrome only while you share them from the desktop app, under Settings, Gateways, Vixi Cloud, <strong>Your computer</strong>. Clicks and typing still ask for your approval, and <strong>Stop</strong> in the app ends sharing at once. The desktop app can keep a Vixi on this computer and your Cloud Vixi side by side, and you switch between them.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What&apos;s taking up space in my Downloads folder? Suggest what to delete.&rdquo;</li>
          <li>&ldquo;Rename the photos in Trip 2026 by date taken.&rdquo;</li>
          <li>&ldquo;Run the tests in my project and fix what fails.&rdquo;</li>
          <li>&ldquo;Put the report you just made in my Documents folder.&rdquo;</li>
          <li>&ldquo;Open Numbers, make a chart from budget.numbers and export it as a PDF.&rdquo;</li>
          <li>&ldquo;Use Claude Code to add dark mode to the app.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="pair">
        <ol>
          <li>Install Vixi for Mac, Windows or Linux from <Link href="/downloads">Downloads</Link>.</li>
          <li>On first launch, choose <strong>Run on this computer</strong>. Vixi installs locally and walks you through choosing a model: your own provider key, or your Vixi account if your plan includes models.</li>
          <li>For computer use, turn on the <strong>Computer Use</strong> tools and give the permissions it asks for.</li>
        </ol>
        <p>On a server or a computer without a screen, install the command-line version instead. See <Link href="/docs/multi-device#pair">Set up a computer or server</Link>.</p>
        <p>Vixi&apos;s gateway on this computer keeps running after you quit the app. Stop it with <code>hermes gateway stop</code> or the gateway controls in Settings. You don&apos;t open any ports: the app talks to it on the same computer.</p>
      </Sec>

      <Sec page={P} id="files-shell">
        <p>Vixi reads and writes files and runs commands as your user on that computer, the same as a terminal you open. There is no folder allowlist. Long commands such as builds, tests and downloads keep running in the background and report back when they finish.</p>
        <Table label="Files and commands on your computer" head={["What", "Limits"]} rows={[
          ["Read a file", "Read in pages, with line numbers. A very long read stops at about 100,000 characters and continues from there. Word, Excel and notebook files can be read too."],
          ["Write and edit files", "Credential stores such as ~/.ssh and Vixi's own secret files are always blocked. Set HERMES_WRITE_SAFE_ROOT to keep writes inside folders you choose."],
          ["Run a command", "Commands that match a dangerous pattern follow your approval mode. Long commands run in the background and notify Vixi when they finish."],
          ["Folders", "Anything your user account can reach, unless you limit writes or run the terminal in a container."],
        ]} />
        <p>To keep commands away from your files, run Vixi&apos;s terminal in a Docker container or over SSH on another machine. Inside a container, dangerous-command checks are skipped, because the container is the boundary. See <Link href="/docs/multi-device#workspaces">Where commands run</Link>.</p>
        <p>With approvals <strong>Off</strong>, or <code>/yolo</code> for one session, every command runs without asking. A few commands are still always refused.</p>
      </Sec>

      <Sec page={P} id="computer-use">
        <p>With computer use, Vixi reads an app&apos;s window, clicks, types, drags, scrolls and presses keys. It works in the background through the open-source <code>cua-driver</code>, so your cursor doesn&apos;t move and your keyboard focus stays where it is. It works with any model that can use tools.</p>
        <Diagram id="cu-svg" title="What computer use needs" h={210}
          desc="Computer use needs the Vixi desktop app running Vixi on this computer, the system permissions for screen reading and control, and the Computer Use tools turned on. Then each action follows your approval mode.">
          <Box x={20} y={20} w={200} h={70} t="Vixi desktop app" s={["Running on this computer"]} />
          <Box x={240} y={20} w={200} h={70} t="Permissions" s={["Accessibility, screen"]} />
          <Box x={460} y={20} w={200} h={70} t="Computer Use" s={["Tools turned on"]} />
          <Arrow d="M120 92V112H340V128" /><Arrow d="M340 92V128" /><Arrow d="M560 92V112H340V128" />
          <Box x={200} y={130} w={280} h={64} t="Vixi can use the screen" s={["Actions follow your approvals"]} tone="m" />
        </Diagram>
        <Table label="Computer use by system" head={["System", "Setup"]} rows={[
          ["macOS", "Give the CuaDriver helper Accessibility and Screen Recording permission in System Settings, Privacy & Security. hermes computer-use doctor names anything missing."],
          ["Windows", "Nothing to grant at install. Driving a Windows computer over SSH needs the driver's autostart setup."],
          ["Linux", "A desktop session with a display (X11, or Wayland with XWayland) and the accessibility service (AT-SPI) turned on."],
        ]} />
        <p>The driver comes with the desktop app. If it&apos;s missing, turning on the Computer Use tools installs it, or run <code>hermes computer-use install</code>.</p>
        <p>Some key combinations are always blocked, such as emptying the trash, force-deleting, locking the screen and logging out. Vixi is told never to click permission dialogs or type passwords.</p>
      </Sec>

      <Sec page={P} id="watch">
        <p>When Vixi acts, a tinted cursor shows where each click or keystroke lands. It is on by default on Windows and on Linux with Wayland, and off on macOS and Linux with X11. Your real cursor never moves, so you can keep working. To stop Vixi, press Stop in the app. On a Linux server, you can set up the <Link href="/docs/user-guide/features/bot-screen">Bot Screen</Link>: a desktop of Vixi&apos;s own that you watch from the desktop app and can take over.</p>
      </Sec>

      <Sec page={P} id="run-here">
        <p>When you choose <strong>Run on this computer</strong>, the whole agent runs there: chats, memory, files and tools. It works while the computer is on. It doesn&apos;t move to the cloud when the computer sleeps.</p>
        <p>Your Cloud Vixi, if you have one, is a separate agent with its own chats and memory. You can save both under Settings, Gateways, and switch between them. For a Vixi that keeps working while your computer is off, use <Link href="/docs/cloud">Vixi Cloud</Link>.</p>
      </Sec>

      <Sec page={P} id="safety">
        <ul>
          <li><strong>Approvals:</strong> clicks, typing, drags, scrolls, key presses and switching apps go through the same approval check as dangerous commands. Use Manual if you want every action confirmed.</li>
          <li><strong>Nobody present:</strong> in scheduled tasks and other runs with nobody to answer, computer-use actions are refused, not approved.</li>
          <li><strong>Passwords:</strong> Vixi is told not to type passwords. Saved website logins are filled by Passwords &amp; Logins in the browser instead, and the model never sees them.</li>
          <li><strong>Blocked text:</strong> typing commands such as <code>curl | bash</code> or <code>sudo rm -rf /</code> into a window is refused.</li>
          <li><strong>Stop:</strong> press Stop in the app, or send <code>/stop</code> in a chat, to end the run.</li>
        </ul>
        <Note title="Websites go through the browser">
          <p>For websites, Vixi uses its browser tools, with <Link href="/docs/your-browser">your own logins</Link> when you allow it, not screen control.</p>
        </Note>
        <p>For coding on your computer, see <Link href="/docs/coding">Coding</Link>. For how your devices connect to one Vixi, see <Link href="/docs/multi-device">Devices and routing</Link>.</p>
      </Sec>
    </DocPage>
  );
}
