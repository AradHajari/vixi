import Link from "@vixi/ui/components/i18n/link";
import { CHROME_STORE_URL, CHROME_ZIP } from "@vixi/ui/lib/downloads";
import { IMAGES, IMAGE_PREFIX, IMAGE_TAG, INSTALL_COMMAND, REPO_URL } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Code, DocPage, Ext, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("downloads");
const P = "downloads" as const;

export default function DocsDownloads() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="server">
        <p>Install the server with one command, or get the source from <Ext href={REPO_URL}>GitHub</Ext>. The <Link href="/docs/self-hosting">self-hosting guide</Link> explains what you need and how to set it up.</p>
        <Code label="Copy install command">{INSTALL_COMMAND}</Code>
      </Sec>
      <Sec page={P} id="images">
        <p>All seven multi-arch container images (<code>linux/amd64</code> and <code>linux/arm64</code>) are on GitHub Container Registry. Pin <code>{IMAGE_TAG}</code> for this release rather than <code>latest</code>, which moves with new releases.</p>
        <Table label="Container images" head={["Image", "Use"]} min={620} rows={IMAGES.map(([n, what]) => [<code key={n}>{`${IMAGE_PREFIX}${n}:${IMAGE_TAG}`}</code>, what])} />
      </Sec>
      <Sec page={P} id="apps">
        <p>Get the apps from the <Link href="/downloads">Download page</Link>. It shows current file sizes and installation steps.</p>
        <Table label="Apps" head={["System", "Current download"]} rows={[
          ["macOS", "Apple silicon. Not notarized."],
          ["Windows 11", "Installer. Not code-signed."],
          ["Linux", "AppImage for glibc 2.39 or later, or a .deb package"],
          ["Android 12 or later", "Beta APK. Not installed from Google Play."],
          ["iPhone", "Development test builds only. No public download yet."],
        ]} />
      </Sec>
      <Sec page={P} id="extension">
        <p>Add <Ext href={CHROME_STORE_URL}>Vixi AI for Chrome</Ext> from the Chrome Web Store. It also works in Edge, Brave and Arc.</p>
        <p>To install it manually, download the <a href={CHROME_ZIP} download>unpacked extension (.zip)</a> and extract it. Open <code>chrome://extensions</code>, turn on Developer mode, select <strong>Load unpacked</strong> and choose the extracted folder. Download a new copy to update it. Safari uses the Vixi AI app for Mac and has no extension.</p>
      </Sec>
      <Sec page={P} id="cli">
        <p>The desktop apps include the computer connector. For a server with no screen, follow <strong>Servers without a screen</strong> on the <Link href="/downloads#command-line">Download page</Link>. That command uses this site&apos;s <code>/install/node.sh</code> script. Then sign in:</p>
        <Code label="Copy connector sign-in command">vixi-node login</Code>
        <p>For your own server, add its address:</p>
        <Code label="Copy self-hosted sign-in command">vixi-node login --server https://vixi.example.com</Code>
      </Sec>
      <Sec page={P} id="which-server">
        <Diagram id="dl-svg" title="Where each client connects" h={210}
          desc="Every Vixi client connects to Vixi Cloud by default and can switch to a self-hosted server via /.well-known/vixi.json.">
          <Box x={20} y={32} w={250} h={144} t="All Vixi clients" s={["Web app, desktop, phone,", "browser extension, vixi-node"]} tone="k" />
          <Arrow d="M272 68H447" /><Label x={360} y={56} mid>Default</Label>
          <Box x={450} y={32} w={210} h={64} t="Vixi Cloud" s={["Managed hosting"]} />
          <Arrow d="M272 142H447" /><Label x={360} y={130} mid>/.well-known/vixi.json</Label>
          <Box x={450} y={112} w={210} h={64} t="Your server" s={["Self-hosted URL"]} tone="m" />
        </Diagram>
        <p>Installed apps and the browser extension connect to Vixi Cloud by default and can point at any self-hosted server. When you enter a server address, the client reads <code>https://&lt;your-domain&gt;/.well-known/vixi.json</code> and checks the addresses it names. It needs HTTPS, except for this device and private network addresses. It asks you to confirm that you trust the server, and each server keeps its own sign-in. Switching servers deletes nothing.</p>
        <Table label="Connecting each client to a self-hosted server" head={["Client", "How to connect"]} min={600} rows={[
          ["Web app", "Open your server URL directly (for example https://vixi.example.com or http://localhost:8080)."],
          ["Desktop (macOS, Windows, Linux)", "On the sign-in screen, choose Self-hosted server and enter your server URL."],
          ["Phone (Android, iOS)", "Tap the server selector on the sign-in screen and enter your server URL."],
          ["Browser extension", "Open extension Options → Server → Custom server and enter your server URL."],
          ["Computer connector (vixi-node)", <code key="n">vixi-node login --server https://vixi.example.com</code>],
        ]} />
        <p>To build from source, clone <Ext href={REPO_URL}>AradHajari/vixi</Ext> and see <Link href="/docs/contributing">Source and contributing</Link>.</p>
      </Sec>
    </DocPage>
  );
}
