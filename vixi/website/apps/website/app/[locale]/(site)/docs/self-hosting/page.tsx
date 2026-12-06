import Link from "@vixi/ui/components/i18n/link";
import { INSTALL_COMMAND, LOCAL_URL, repoFile } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Tabs } from "@/components/docs/tabs";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("selfHosting");
const P = "selfHosting" as const;
const c = (s: string) => <code key={s}>{s}</code>;

const KEYS: ReadonlyArray<readonly [name: string, env: string, value: string]> = [
  ["OpenAI", "OPENAI_API_KEY", "your-openai-key"],
  ["Anthropic", "ANTHROPIC_API_KEY", "your-anthropic-key"],
  ["Gemini", "GEMINI_API_KEY", "your-gemini-key"],
  ["OpenRouter", "OPENROUTER_API_KEY", "your-openrouter-key"],
];

export default function SelfHosting() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="before-you-start">
        <p>You need a Linux server, or a Mac for testing, with Docker and <strong>Docker Compose 2.24 or later</strong>. Use a dedicated server if you can. Anyone who controls Docker on the server can read its data and secrets.</p>
        <Table label="Suggested server sizes" head={["Use", "CPU", "Memory", "Free disk"]} rows={[
          ["Try the core services", "2 cores", "8 GB", "40 GB"],
          ["One person, with files and browser tools", "4 cores", "16 GB", "80 GB"],
          ["A small group", "8 cores", "32 GB", "160 GB or more"],
        ]} />
        <p>These sizes are planning estimates, not tested limits. Busy workspaces, large files, backups and local models need more. If you use Ollama, add the memory, storage and GPU your chosen model needs.</p>
      </Sec>
      <Sec page={P} id="install">
        <p>Run one command. The script asks for a domain and a model key, and you can skip either:</p>
        <Code label="Copy install command">{INSTALL_COMMAND}</Code>
        <p>You can download and read the script before you run it. It checks Docker, downloads the release to <code>~/vixi</code>, generates new secrets and saves them in <code>.env</code>. Then it downloads the images, starts Vixi and checks that it works. If you run it again, it keeps your existing <code>.env</code>. It doesn&apos;t install Docker or change your firewall.</p>
        <p>To install without prompts, for example with a domain:</p>
        <Code label="Copy install command with a domain">{`${INSTALL_COMMAND} -s -- --non-interactive --domain vixi.example.com`}</Code>
        <p>Add <code>--profiles none</code> to install only the core services. By default, the script adds the <code>files</code> and <code>browser</code> profiles.</p>
      </Sec>
      <Sec page={P} id="setup">
        <ol>
          <li>When it finishes, the installer prints a link such as <code>{LOCAL_URL}/#setup=…</code>. Open it. The part after <code>#setup=</code> is your <code>SETUP_TOKEN</code>.</li>
          <li>The setup page reads the token and removes it from the address bar. You can also paste the token into the page.</li>
          <li>Create the owner account, choose who can sign up and, if you want, add a model key.</li>
        </ol>
        <Note title="Keep the setup link private"><p>Until an owner account exists, anyone with the token can create it. Setup doesn&apos;t work without <code>SETUP_TOKEN</code>. After that, setup stays closed unless the owner deletes the last account. Opening it again still needs the token.</p></Note>
        <Table label="Sign-up options" head={["Setting", "Who can create an account"]} rows={[
          [c("single-user"), "Nobody after the owner"],
          [c("invite-only"), "People the owner invites. If email is set up, they must prove they own the address."],
          [c("open"), "Anyone who can reach the server"],
        ]} />
      </Sec>
      <Sec page={P} id="services">
        <Diagram id="compose-svg" title="Docker Compose services and networks" h={510}
          desc="Caddy is the public entry point and reaches web, control and edge. Control and edge use Redis, and control and the model proxy use Postgres, on an internal data network. Only the Docker proxy has the Docker socket. Workspaces use a separate network and reach selected routes through the gateway. The optional file service has no internet access.">
          <Box x={250} y={10} w={180} h={54} t="Your browser or app" />
          <Arrow d="M340 66V107" />
          <Box x={10} y={84} w={660} h={132} t="Front network" tone="z" />
          <Box x={250} y={110} w={180} h={34} t="Caddy" tone="m" />
          <Arrow d="M248 127H120V159" /><Arrow d="M340 146V159" /><Arrow d="M432 127H560V159" />
          <Box x={45} y={162} w={150} h={42} t="Web" />
          <Box x={265} y={162} w={150} h={42} t="Edge" tone="k" />
          <Box x={485} y={162} w={150} h={42} t="Control" tone="k" />
          <Box x={10} y={236} w={210} h={130} t="Docker network, internal" tone="z" />
          <Box x={30} y={270} w={170} h={74} t="Docker proxy" s={["Only service with", "the Docker socket"]} />
          <Box x={235} y={236} w={210} h={130} t="Data network, internal" tone="z" />
          <Box x={255} y={270} w={170} h={74} t="Data" s={["Postgres", "Redis"]} />
          <Box x={460} y={236} w={210} h={130} t="App network" tone="z" />
          <Box x={570} y={270} w={90} h={74} t="Gateway" tone="k" />
          <Box x={474} y={270} w={88} h={74} t="Models" s={["LiteLLM"]} />
          <Box x={10} y={386} w={435} h={110} t="Sandbox network" tone="z" />
          <Box x={30} y={420} w={395} h={60} t="Workspaces" s={["One container per person"]} tone="m" />
          <Arrow d="M427 450H452V376H595V347" />
          <Box x={460} y={386} w={210} h={110} t="Files network, internal" tone="z" />
          <Box x={480} y={420} w={170} h={60} t="Files" s={["Optional"]} />
          <Arrow d="M640 347V417" />
        </Diagram>
        <p>Dashed boxes show Docker networks. Some services are on more than one. By default, only Caddy opens a port on the server. <strong>Internal</strong> networks have no direct internet access. Workspaces can use the internet and can reach only selected Vixi routes through the gateway.</p>
        <Table label="Compose services" head={["Service", "Job"]} rows={[
          [c("caddy"), "Receives web traffic and handles HTTPS if you set a domain"],
          [c("web"), "Serves the web app"],
          [c("control"), "Runs accounts, setup, the vault and workspaces, and updates its database when it starts"],
          [c("edge"), "Keeps live connections open"],
          [c("docker-proxy"), "Allows a short list of Docker actions and installs each workspace's nftables firewall. Control never has direct access to the Docker socket."],
          [c("canary"), "Internal probe target checked by doctor and every workspace start to prove sandboxes cannot reach internal services"],
          [c("gateway"), "Gives workspaces access to selected control, edge, model and file routes"],
          [c("model-proxy"), "Runs LiteLLM and connects to your model provider"],
          [c("postgres"), "Stores data in Postgres 16 with pgvector"],
          [c("redis"), "Passes messages between services and tracks online devices"],
        ]} />
        <p>There are three optional profiles:</p>
        <ul>
          <li><code>files</code> adds document and media tools. Its image is about 4 GB.</li>
          <li><code>browser</code> prepares the read-only browser and developer tools volumes.</li>
          <li><code>ollama</code> adds a local model server.</li>
        </ul>
        <p>The main settings come from <code>.env</code>. Compose sets the fixed values itself, including <code>SELF_HOSTED=true</code>, <code>EDITION=self-hosted</code>, <code>INSTANCE_DRIVER=container</code>, <code>BLOB_DRIVER=fs</code> and <code>PAYMENTS_PROCESSOR=none</code>.</p>
        <Table label="Main settings" head={["Setting", "Purpose"]} rows={[
          [<span key="u"><code>PUBLIC_URL</code>, <code>VIXI_DOMAIN</code></span>, "Public address and optional domain"],
          [c("SETUP_TOKEN"), "Lets you create the owner account"],
          [<span key="j"><code>JWT_PRIVATE_KEY</code>, <code>JWT_PUBLIC_KEYS</code></span>, "Sign and check access tokens. Control gets only the private key. Edge gets only the public key."],
          [<span key="s"><code>JWT_SECRET</code>, <code>EDGE_SHARED_SECRET</code></span>, "Secrets used by the server"],
          [c("VAULT_MASTER_KEY"), "Protects saved secrets. Keep a secure backup."],
          [<span key="l"><code>LITELLM_MASTER_KEY</code>, <code>LITELLM_SALT_KEY</code></span>, "Protect the model proxy and the model settings it stores"],
          [<span key="p"><code>VIXI_HTTP_PORT</code>, <code>VIXI_TRUSTED_PROXIES</code></span>, "Local port (default 8080), and the proxies in front of Caddy whose visitor addresses Vixi trusts"],
          [<span key="e"><code>RESEND_API_KEY</code>, <code>EMAIL_FROM</code></span>, "Optional Resend credentials for magic sign-in codes and email invites"],
          [c("SANDBOX_BLOCK"), "Optional extra IPs or CIDRs (such as your server's public IP) blocked from workspaces"],
        ]} />
        <p>The installer generates these secrets. Don&apos;t commit <code>.env</code> or share it. The <Link href="/docs/configuration">configuration reference</Link> lists every setting.</p>
      </Sec>
      <Sec page={P} id="model-keys">
        <p>You need one model provider. Enter its key during installation, on the setup page or later in the owner&apos;s server settings. If you enter a key in the app, control stores it in the encrypted vault and applies it to LiteLLM, and checks it again each time control starts. A key saved in the app is used instead of the one in <code>.env</code>. The provider you saved last answers chats.</p>
        <p>You can also set one of these in <code>.env</code>:</p>
        <Tabs label="Model provider" items={[
          ...KEYS.map(([name, env, value]) => ({ name, body: <><Code lang=".env" label={`Copy ${name} setting`}>{`${env}=${value}`}</Code><p>Replace the example value with your key. Your provider account is charged for usage.</p></> })),
          { name: "Ollama", body: <><Code lang=".env" label="Copy Ollama setting">{"OLLAMA_BASE_URL=http://host.docker.internal:11434\nOLLAMA_MODEL=your-model"}</Code><p>Ollama needs both settings. This address is for Ollama on the same computer, outside Docker. Ollama must accept connections from Docker, but don&apos;t make it public. If you used the <code>ollama</code> profile, use <code>http://ollama:11434</code>. Download a model before your first chat, and choose one that supports tool calls.</p></> },
        ]} />
        <p>Then restart the services:</p>
        <Code label="Copy restart command">cd ~/vixi && ./vixi-ctl.sh up</Code>
        <p>Image generation and meaning-based memory search also need an OpenAI or Gemini key. <Link href="/docs/models">Models</Link> explains which provider answers and the default model of each.</p>
      </Sec>
      <Sec page={P} id="https">
        <p>Without a domain, Vixi is available at <code>{LOCAL_URL}</code>, and only from that computer. To make it public:</p>
        <ol>
          <li>Point the domain&apos;s DNS record to your server.</li>
          <li>Allow TCP ports 80 and 443. UDP port 443 is optional and is used for HTTP/3.</li>
          <li>Install with <code>--domain vixi.example.com</code>.</li>
        </ol>
        <p>Caddy gets and renews the HTTPS certificate. If another reverse proxy (Nginx, Traefik, Cloudflare Tunnel) handles HTTPS, install with <code>--public-url https://vixi.example.com</code>, set <code>VIXI_TRUSTED_PROXIES</code> to your proxy&apos;s CIDR, and forward HTTP plus WebSocket upgrades (<code>/ws/*</code>, <code>/edge/*</code>) to <code>127.0.0.1:8080</code>. Caddy then listens only on <code>127.0.0.1</code>. Don&apos;t serve Vixi over the internet without HTTPS.</p>
        <p>These options apply to a new <code>.env</code>. Running the installer again doesn&apos;t change an existing one.</p>
      </Sec>
      <Sec page={P} id="oauth">
        <p>OAuth is optional. Email and password sign-in works without it. Eight common providers are wired directly in <code>docker-compose.yml</code>: <code>GOOGLE</code>, <code>MICROSOFT</code>, <code>GITHUB</code>, <code>SLACK</code>, <code>NOTION</code>, <code>LINEAR</code>, <code>SPOTIFY</code> and <code>DROPBOX</code>. Set the provider&apos;s redirect URL to:</p>
        <Code lang="Text" label="Copy redirect URLs">{`https://vixi.example.com/v1/oauth/callback/<provider>
https://vixi.example.com/v1/auth/oauth/google/callback   # also needed for Google sign-in`}</Code>
        <p>Add the client ID and secret to <code>.env</code> and run <code>./vixi-ctl.sh up</code>:</p>
        <Code lang=".env" label="Copy OAuth settings">{`GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
MICROSOFT_CLIENT_ID=
MICROSOFT_CLIENT_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
SLACK_CLIENT_ID=
SLACK_CLIENT_SECRET=`}</Code>
        <p>Control also supports other OAuth providers, such as GitLab, Atlassian, Figma, Discord, HubSpot, Salesforce and Xero. Pass their settings with an <Link href="/docs/configuration#override">override file</Link>. Providers can limit permissions or require a review. To send magic sign-in codes or invites by email, set <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code>.</p>
      </Sec>
      <Sec page={P} id="platforms">
        <p>The deployment kit&apos;s <code>templates</code> folder has guides for Coolify and Dokploy, which use the same Compose file. <strong>Railway can&apos;t run Vixi&apos;s workspaces</strong> because it doesn&apos;t give apps access to Docker. On a computer with Docker, this command creates the settings without starting Vixi:</p>
        <Code label="Copy settings command">{`${INSTALL_COMMAND} -s -- --env-only --public-url https://vixi.example.com`}</Code>
        <p>Add the values from <code>.env</code> to your platform as secrets. Vixi starts a container for each person, so the server needs a Docker socket for the policy proxy. A platform without one can&apos;t run workspaces by itself.</p>
      </Sec>
      <Sec page={P} id="isolation">
        <Note title="Limits of standard Docker isolation">
          <p>Workspaces run as standard Docker containers by default. Containers <strong>share the server&apos;s Linux kernel</strong>. A flaw in the kernel or Docker could let code in a workspace reach the server or another person&apos;s data. Docker alone isn&apos;t a strong security boundary between people who don&apos;t trust each other.</p>
          <p>Each workspace has its own firewall. Before it starts, Vixi tests it with real connections, and the workspace doesn&apos;t start if the test fails. It blocks Vixi&apos;s internal services, other workspaces, private network addresses and cloud metadata. Workspaces can still reach the public internet, including your server&apos;s own public address unless you block it, so code in a workspace can send out any data it can read.</p>
        </Note>
        <p>The default setup reduces the risk with separate networks, limited container permissions and the Docker policy proxy. The proxy needs the Docker socket and is a trusted part of the server. To block your server&apos;s public address too, add it to <code>SANDBOX_BLOCK</code>. Run <code>./vixi-ctl.sh doctor</code> to test isolation on your server. Use a server with no cloud role, or limit access to its metadata. The <Ext href={repoFile("deploy/docs/SECURITY-MODEL.md")}>security guide</Ext> explains what is blocked and what isn&apos;t. Open sign-up lets strangers run code on your server. Avoid it unless you have planned for that risk.</p>
        <p>On Linux, you can use <strong>gVisor</strong> (<code>runsc</code>). It puts another layer between a workspace and the server&apos;s kernel. It needs Linux 5.16 or newer. It is optional, may affect speed and compatibility, and doesn&apos;t remove all risk.</p>
        <ol>
          <li>Install gVisor and set up <code>runsc</code> as a Docker runtime. <strong>Make it Docker&apos;s default runtime if you want it to run workspaces.</strong> The <code>--gvisor</code> option doesn&apos;t do this for you.</li>
          <li>Use <code>--gvisor</code> when you first install Vixi. This option adjusts Vixi&apos;s network and process-limit settings for gVisor. Workspaces then use Docker&apos;s default bridge, so don&apos;t run other containers there.</li>
          <li>Start a chat. Then use <code>docker inspect</code> to check that the workspace container uses <code>runsc</code>.</li>
        </ol>
        <p>Changing Docker&apos;s default runtime affects other new containers on the server, so test this first. The <Ext href={repoFile("deploy/docs/GVISOR.md")}>gVisor guide</Ext> has the full steps, including for an existing install.</p>
      </Sec>
      <Sec page={P} id="operate">
        <p>Run these commands from the install folder:</p>
        <Table label="vixi-ctl commands" head={["Command", "What it does"]} rows={[
          [c("./vixi-ctl.sh up"), "Starts all services"],
          [c("./vixi-ctl.sh down"), "Stops all services and workspaces, and keeps the data"],
          [c("./vixi-ctl.sh status"), "Shows what is running"],
          [c("./vixi-ctl.sh logs control"), "Follows one service's logs"],
          [c("./vixi-ctl.sh backup"), "Saves both databases, files, people's workspaces and .env"],
          [c("./vixi-ctl.sh upgrade"), "Makes a backup, downloads the release again and restarts. Add a version to change releases."],
          [c("./vixi-ctl.sh doctor"), "Checks Docker, settings, signing keys, service health and live sandbox firewall isolation"],
        ]} />
        <p>Vixi stops briefly during a backup so the saved data matches. An upgrade stops if its backup fails. Control updates its database when the new version starts.</p>
        <Note title="Backups contain every secret"><p>Encrypt backups and keep a copy on another system. Test restoring one on a separate server before you need it. Follow the <Ext href={repoFile("deploy/docs/BACKUP.md")}>backup and restore guide</Ext>. To go back to an older version after an upgrade, you may also need to restore the database backup.</p></Note>
        <p>Day-to-day commands, upgrades and fixes for common problems are in <Link href="/docs/operations">Operations and troubleshooting</Link>. For apps and other ways to get Vixi, see <Link href="/docs/downloads">Apps and downloads</Link>.</p>
      </Sec>
    </DocPage>
  );
}
