import Link from "@vixi/ui/components/i18n/link";
import { IMAGES, IMAGE_PREFIX, IMAGE_TAG, INSTALL_COMMAND, RELEASES_URL, REPO_URL } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Ext, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("downloads");
const P = "downloads" as const;

export default function DocsDownloads() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="server">
        <p>Install the self-hosted server with one command, or download <code>docker-compose.yml</code> from the <Ext href={`${RELEASES_URL}/latest`}>latest release</Ext>. The source is on <Ext href={REPO_URL}>GitHub</Ext>. The <Link href="/docs/self-hosting">self-hosting guide</Link> explains what you need and how to set it up.</p>
        <Code label="Copy install command">{INSTALL_COMMAND}</Code>
      </Sec>
      <Sec page={P} id="images">
        <p>The self-hosted stack uses three Vixi images from GitHub Container Registry, next to standard images for Postgres, LiteLLM, Traefik and Sablier. Every release tags its version, and <code>{IMAGE_TAG}</code> moves with new releases. Set <code>VIXI_VERSION</code> in <code>.env</code> to pin one.</p>
        <Table label="Container images" head={["Image", "Use"]} min={620} rows={IMAGES.map(([n, what]) => [<code key={n}>{`${IMAGE_PREFIX}${n}:${IMAGE_TAG}`}</code>, what])} />
      </Sec>
      <Sec page={P} id="apps">
        <p>Get the apps from the <Link href="/downloads">Download page</Link>. Every file is also on <Ext href={`${RELEASES_URL}/latest`}>GitHub Releases</Ext>.</p>
        <Table label="Apps" head={["System", "Current download"]} rows={[
          ["macOS 13 or later", "Apple silicon, .dmg"],
          ["Windows 10 or later", "64-bit .exe installer. Not code-signed yet."],
          ["Linux", "AppImage for x86_64 or arm64"],
          ["Android", "APK. Not on Google Play yet."],
          ["iPhone", "App Store release coming soon. Use the web app at app.tavix.dev until then."],
        ]} />
      </Sec>
      <Sec page={P} id="extension">
        <p>There is no Vixi browser extension. Vixi drives a real browser of its own, and on your computer it can also work in your own Chrome, Brave or Edge, where you are signed in, when you allow it. A Cloud Vixi can use your Chrome while you share it from the Vixi desktop app. See <Link href="/docs/your-browser">Your own browser</Link> and the <Link href="/docs/user-guide/features/browser">browser reference</Link>.</p>
      </Sec>
      <Sec page={P} id="cli">
        <p>Vixi also runs in a terminal. The command-line install puts Vixi on this computer, with the <code>hermes</code> command. On macOS, Linux or WSL:</p>
        <Code label="Copy command-line install command">curl -fsSL https://tavix.dev/install.sh | bash</Code>
        <p>On Windows, in PowerShell:</p>
        <Code label="Copy Windows install command">irm https://tavix.dev/install.ps1 | iex</Code>
        <p>Then run <code>hermes setup</code> to choose a model provider and paste your key, and <code>hermes</code> to start a chat. <code>hermes update</code> moves to the latest release. See the <Link href="/docs/reference/cli-commands">command reference</Link>.</p>
      </Sec>
      <Sec page={P} id="which-server">
        <Diagram id="dl-svg" title="Where each app connects" h={210}
          desc="The desktop, phone and web apps connect to your Vixi Cloud when you sign in with your Vixi account, or to a Vixi you host yourself when you enter its address.">
          <Box x={20} y={32} w={250} h={144} t="Vixi apps" s={["Desktop, phone,", "web"]} tone="k" />
          <Arrow d="M272 68H447" /><Label x={360} y={56} mid>Vixi account</Label>
          <Box x={450} y={32} w={210} h={64} t="Vixi Cloud" s={["Your private instance"]} />
          <Arrow d="M272 142H447" /><Label x={360} y={130} mid>Your address</Label>
          <Box x={450} y={112} w={210} h={64} t="Your server" s={["Self-hosted"]} tone="m" />
        </Diagram>
        <p>When you sign in with your Vixi account, the apps find your Vixi Cloud and connect to it. To use a Vixi you host yourself, enter its address instead. The desktop app can keep several connections, including a Vixi on the computer itself, and switch between them in Settings. Switching deletes nothing.</p>
        <Table label="Connecting each app to your Vixi" head={["App", "How to connect"]} min={600} rows={[
          ["Web app", "Open app.tavix.dev and sign in. On your own server, open the app address of your domain."],
          ["Desktop (macOS, Windows, Linux)", "On first run, choose Connect to Vixi Cloud, Run on this computer, or Connect to another Vixi and enter its address."],
          ["Phone (Android)", "Sign in with your Vixi account, or enter your server's address."],
          ["Chat apps (Telegram, Slack and more)", <>Connect them in your Vixi&apos;s settings. See the <Link key="m" href="/docs/user-guide/messaging">messaging reference</Link>.</>],
          ["Command line", <span key="n">Runs Vixi on that computer: <code>hermes</code></span>],
        ]} />
        <p>To build from source, clone <Ext href={REPO_URL}>AradHajari/vixi</Ext> and see <Link href="/docs/contributing">Source and contributing</Link>.</p>
      </Sec>
    </DocPage>
  );
}
