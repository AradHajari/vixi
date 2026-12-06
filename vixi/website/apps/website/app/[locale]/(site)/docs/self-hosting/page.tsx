import Link from "@vixi/ui/components/i18n/link";
import { INSTALL_COMMAND, RELEASES_URL } from "@/components/docs/constants";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { Tabs } from "@/components/docs/tabs";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("selfHosting");
const P = "selfHosting" as const;
const c = (s: string) => <code key={s}>{s}</code>;

/** The installer's provider choices and the Best and Fast models it picks for each. */
const KEYS: ReadonlyArray<readonly [name: string, best: string, fast: string]> = [
  ["Anthropic", "anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5"],
  ["OpenAI", "openai/gpt-5", "openai/gpt-5-mini"],
  ["Gemini", "gemini/gemini-2.5-pro", "gemini/gemini-2.5-flash"],
  ["OpenRouter", "openrouter/anthropic/claude-sonnet-4.5", "openrouter/anthropic/claude-haiku-4.5"],
];

export default function SelfHosting() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="before-you-start">
        <p>Self-hosting runs the same stack as Vixi Cloud on a server you control: sign-in, one Vixi per person and the model proxy. You use it with the same desktop, phone and web apps, and your data never reaches Vixi AI.</p>
        <p>You need a Linux server with Docker Engine and the <strong>Docker Compose plugin 2.24 or later</strong>, ports 80 and 443 open, a model provider API key, and a domain with one wildcard DNS record (<code>*.vixi.example.com</code>) pointing at the server. No domain yet? The installer offers <code>&lt;your-ip&gt;.sslip.io</code> for a first try. Use a dedicated server if you can. Anyone who controls Docker on the server can read its data and secrets.</p>
        <Table label="Suggested server sizes" head={["Use", "CPU", "Memory", "Free disk"]} rows={[
          ["Just you", "2 cores", "4 GB", "40 GB"],
          ["A few people", "4 cores", "8 GB", "80 GB"],
          ["A small group", "8 cores", "16 GB", "160 GB or more"],
        ]} />
        <p>These sizes are planning estimates, not tested limits. Each person&apos;s Vixi may use up to 2 GB of memory and one CPU by default, and it sleeps when idle, so only the people using Vixi at the same time count.</p>
      </Sec>
      <Sec page={P} id="install">
        <p>Run one command on the server. The script asks for your domain, your email and a model provider key:</p>
        <Code label="Copy install command">{INSTALL_COMMAND}</Code>
        <p>You can download and read the script before you run it. It checks Docker and Compose, turns on bridge filtering for the agent firewall, generates new secrets and saves them with your answers in <code>.env</code> (only you can read it). Then it downloads the compose file from the same release, pulls the images, starts Vixi and checks that it answers. It installs to <code>~/vixi</code>, or <code>/opt/vixi</code> as root. If you run it again, it keeps your secrets and settings. It doesn&apos;t install Docker.</p>
        <p>To install without prompts, pass the answers as environment variables:</p>
        <Code label="Copy install command with settings">{`curl -fsSL ${RELEASES_URL}/latest/download/install.sh | VIXI_NONINTERACTIVE=1 VIXI_DOMAIN=vixi.example.com VIXI_EMAIL=you@example.com VIXI_MODEL_PROVIDER=anthropic VIXI_MODEL_API_KEY=your-key sh`}</Code>
        <p>Prefer to do it by hand? Download <code>docker-compose.yml</code> from the <Ext href={`${RELEASES_URL}/latest`}>latest release</Ext>. Its header lists every setting for <code>.env</code>. Then run <code>docker compose up -d</code> in the same folder.</p>
      </Sec>
      <Sec page={P} id="setup">
        <ol>
          <li>When it finishes, the installer prints your sign-up address, <code>https://app.vixi.example.com/sign-up</code>. Open it.</li>
          <li>Sign up with the email you gave the installer, then confirm it with the link Vixi sends.</li>
          <li>Sign in. Vixi creates your own agent at <code>https://&lt;name&gt;.vixi.example.com</code> and opens it.</li>
        </ol>
        <Note title="Without an email service"><p>Unless you set <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code>, Vixi can&apos;t send email. The confirmation link is written to the log instead: <code>docker compose logs accounts-web</code>. The installer prints the exact command.</p></Note>
        <p>Only the addresses in <code>VIXI_ALLOWED_EMAILS</code> can sign up. The installer sets it to your email. To let others in, change it in <code>.env</code> and run <code>docker compose up -d</code>:</p>
        <Table label="Sign-up options" head={["Setting", "Who can create an account"]} rows={[
          [c("you@example.com"), "Only that address"],
          [c("@example.com"), "Anyone with an address at that domain"],
          [c("you@example.com,@team.example"), "Several of these, separated by commas"],
        ]} />
      </Sec>
      <Sec page={P} id="services">
        <Diagram id="compose-svg" title="Docker Compose services and networks" h={510}
          desc="Traefik is the public entry point. It routes the app address to the accounts service, the models address to LiteLLM and each person's address to their agent, asking Sablier to wake it first. The provisioner holds the Docker socket and creates the agents. Postgres is on an internal data network. Agents share one firewalled bridge and can reach only Traefik and LiteLLM there.">
          <Box x={250} y={10} w={180} h={54} t="Your browser or app" />
          <Arrow d="M340 66V107" />
          <Box x={10} y={84} w={660} h={132} t="Edge network" tone="z" />
          <Box x={250} y={110} w={180} h={34} t="Traefik" tone="m" />
          <Arrow d="M248 127H120V159" /><Arrow d="M340 146V159" /><Arrow d="M432 127H560V159" />
          <Box x={45} y={162} w={150} h={42} t="Accounts" />
          <Box x={265} y={162} w={150} h={42} t="Agents" tone="k" />
          <Box x={485} y={162} w={150} h={42} t="LiteLLM" tone="k" />
          <Box x={10} y={236} w={210} h={130} t="Docker socket" tone="z" />
          <Box x={30} y={270} w={170} h={74} t="Provisioner" s={["Creates one agent", "per person"]} />
          <Box x={235} y={236} w={210} h={130} t="Data network, internal" tone="z" />
          <Box x={255} y={270} w={170} h={74} t="Data" s={["Postgres 16"]} />
          <Box x={460} y={236} w={210} h={130} t="Agents network" tone="z" />
          <Box x={570} y={270} w={90} h={74} t="Traefik" tone="k" />
          <Box x={474} y={270} w={88} h={74} t="Models" s={["LiteLLM"]} />
          <Box x={10} y={386} w={435} h={110} t="Agents bridge, firewalled" tone="z" />
          <Box x={30} y={420} w={395} h={60} t="Agents" s={["One container per person"]} tone="m" />
          <Arrow d="M427 450H452V376H595V347" />
          <Box x={460} y={386} w={210} h={110} t="Edge network" tone="z" />
          <Box x={480} y={420} w={170} h={60} t="Sablier" s={["Wakes agents"]} />
          <Arrow d="M640 347V417" />
        </Diagram>
        <p>Dashed boxes show Docker networks. Some services are on more than one. Only Traefik opens ports on the server, 80 and 443. The <strong>internal</strong> data network has no internet access. Agents can use the internet, and on their bridge they can reach only Traefik and the model proxy.</p>
        <Table label="Compose services" head={["Service", "Job"]} rows={[
          [c("traefik"), "Receives web traffic, gets HTTPS certificates from Let's Encrypt and routes each address"],
          [c("accounts-web"), "Sign-up, sign-in, accounts and the Vixi API at app.<your domain>"],
          [c("migrate"), "Updates the database when the stack starts, then exits"],
          [c("provisioner"), "Creates, updates and removes one agent container and volume per person. It is the only service that can change containers."],
          [c("agent-image"), "Not a service: keeps the agent image in docker compose pull"],
          [c("litellm"), "The model proxy. It holds your provider key, so agents never see it."],
          [c("sablier"), "Stops an idle agent and starts it again on the next request"],
          [c("agent-firewall"), "Keeps agents from reaching each other, the server and the internal services"],
          [c("postgres"), "Stores accounts and the model proxy's data in Postgres 16"],
        ]} />
        <p>Each person&apos;s Vixi is its own container:</p>
        <ul>
          <li>It is created on first sign-in at <code>https://&lt;name&gt;.vixi.example.com</code>, with its own volume, <code>vixi-agent-&lt;name&gt;-data</code>.</li>
          <li>It accepts sign-ins only from its owner&apos;s account.</li>
          <li>It sleeps after 30 idle minutes (<code>VIXI_AGENT_SESSION_DURATION</code>) and wakes on the next request.</li>
        </ul>
        <p>Your settings live in <code>.env</code>. The compose file sets everything else itself.</p>
        <Table label="Main settings" head={["Setting", "Purpose"]} rows={[
          [c("VIXI_DOMAIN"), "Your domain. Accounts live at app., the model proxy at models., and each agent at <name>."],
          [c("ACME_EMAIL"), "Your email for Let's Encrypt"],
          [c("VIXI_ALLOWED_EMAILS"), "Who may sign up"],
          [<span key="m"><code>VIXI_MODEL_API_KEY</code>, <code>VIXI_MODEL_BEST</code>, <code>VIXI_MODEL_FAST</code></span>, "Your provider key and the models behind the Best and Fast choices"],
          [<span key="e"><code>VIXI_ENCRYPTION_KEY</code>, <code>LITELLM_SALT_KEY</code></span>, "Encrypt stored secrets. Never change them once the stack has run."],
          [<span key="s"><code>POSTGRES_PASSWORD</code>, <code>BETTER_AUTH_SECRET</code>, <code>LITELLM_MASTER_KEY</code></span>, "Secrets used by the server"],
          [<span key="r"><code>RESEND_API_KEY</code>, <code>EMAIL_FROM</code></span>, "Optional Resend credentials for sign-up and sign-in emails"],
          [<span key="a"><code>VIXI_AGENT_MEMORY_MB</code>, <code>VIXI_AGENT_CPUS</code></span>, "Optional limits for each agent (2048 MB and one CPU by default)"],
        ]} />
        <p>The installer generates the secrets. Don&apos;t commit <code>.env</code> or share it. The <Link href="/docs/configuration">configuration reference</Link> lists every setting.</p>
      </Sec>
      <Sec page={P} id="model-keys">
        <p>You need one model provider. The installer asks which one and for its key, and picks two models for it: <strong>Best</strong> and <strong>Fast</strong>. The model proxy holds the key and every person&apos;s Vixi uses those two models through it.</p>
        <p>To change provider or models later, edit these lines in <code>.env</code>:</p>
        <Tabs label="Model provider" items={[
          ...KEYS.map(([name, best, fast]) => ({ name, body: <><Code lang=".env" label={`Copy ${name} settings`}>{`VIXI_MODEL_API_KEY=your-${name.toLowerCase()}-key\nVIXI_MODEL_BEST=${best}\nVIXI_MODEL_FAST=${fast}`}</Code><p>Replace the example key with yours. Your provider account is charged for usage.</p></> })),
          { name: "Other", body: <><Code lang=".env" label="Copy endpoint settings">{"VIXI_MODEL_API_BASE=https://your-endpoint.example.com/v1\nVIXI_MODEL_BEST=openai/your-model\nVIXI_MODEL_FAST=openai/your-small-model"}</Code><p>Any OpenAI-compatible endpoint the server can reach works, with <code>openai/</code> model ids. Choose models that support tool calls.</p></> },
        ]} />
        <p>Then restart the services:</p>
        <Code label="Copy restart command">cd ~/vixi && docker compose up -d</Code>
        <p>Each person can also add their own provider key in their Vixi&apos;s settings. <Link href="/docs/models">Models</Link> explains the choices, and the <Link href="/docs/integrations/providers">provider reference</Link> lists every provider Vixi supports.</p>
      </Sec>
      <Sec page={P} id="https">
        <p>Traefik gets a Let&apos;s Encrypt certificate for each address through the HTTP challenge, so it needs no access to your DNS provider. For that to work:</p>
        <ol>
          <li>Point a wildcard DNS record, <code>*.vixi.example.com</code>, at your server.</li>
          <li>Allow TCP ports 80 and 443.</li>
          <li>Give the installer that domain. Your accounts are then at <code>app.vixi.example.com</code>.</li>
        </ol>
        <p>The stack runs its own Traefik on ports 80 and 443, so don&apos;t run another web server on them. For a private network or a test machine, install with <code>VIXI_TLS=internal</code>: the installer creates a private certificate authority, and you trust its <code>certs/ca.pem</code> on your devices.</p>
        <p>Running the installer again keeps your existing settings. Values you pass in the environment replace the stored ones.</p>
      </Sec>
      <Sec page={P} id="oauth">
        <p>OAuth is optional. Email and password sign-in works without it. To add Google sign-in, create an OAuth client with Google, set its redirect URL to:</p>
        <Code lang="Text" label="Copy redirect URL">{"https://app.vixi.example.com/api/auth/callback/google"}</Code>
        <p>Add the client ID and secret to <code>.env</code> and run <code>docker compose up -d</code>:</p>
        <Code lang=".env" label="Copy OAuth settings">{`GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=`}</Code>
        <p>Apps that Vixi works in, such as Gmail or GitHub, and chat apps such as Telegram or Slack, are connected by each person in their own Vixi&apos;s settings, not here. See <Link href="/docs/integrations">Connected apps</Link> and the <Link href="/docs/user-guide/messaging">messaging reference</Link>.</p>
      </Sec>
      <Sec page={P} id="platforms">
        <p>There are no Coolify or Dokploy templates. Vixi starts a container for each person, so the provisioner needs the Docker socket, Traefik needs ports 80 and 443, and the agent firewall needs the host&apos;s network. A platform that doesn&apos;t give you those can&apos;t run the stack. <strong>Railway can&apos;t run it</strong>, for example. To write the settings without starting Vixi:</p>
        <Code label="Copy settings command">{`curl -fsSL ${RELEASES_URL}/latest/download/install.sh | VIXI_NO_START=1 sh`}</Code>
        <p>The files are then in the install folder, ready for <code>docker compose up -d</code>.</p>
      </Sec>
      <Sec page={P} id="isolation">
        <Note title="Limits of standard Docker isolation">
          <p>Agents run as standard Docker containers unless you install gVisor. Containers <strong>share the server&apos;s Linux kernel</strong>. A flaw in the kernel or Docker could let code in an agent reach the server or another person&apos;s data. Docker alone isn&apos;t a strong security boundary between people who don&apos;t trust each other.</p>
          <p>The agent firewall keeps agents from reaching each other, the server itself and the internal services. It doesn&apos;t limit traffic that leaves the bridge: agents can reach the public internet, and other machines on your network or your cloud&apos;s metadata address unless your own firewall blocks them. So code in an agent can send out any data it can read.</p>
        </Note>
        <p>Agents also run with limited permissions, no new privileges and their own memory and CPU limits. Only the provisioner has full Docker access, so it is a trusted part of the server. Use a server with no cloud role, or limit access to its metadata. Only let people you trust sign up: each person&apos;s Vixi can run code on your server.</p>
        <p>On Linux, you can use <strong>gVisor</strong> (<code>runsc</code>). It gives every agent its own kernel, between it and the server&apos;s. It is optional, may affect speed and compatibility, and doesn&apos;t remove all risk.</p>
        <ol>
          <li>Install gVisor and register <code>runsc</code> as a Docker runtime. See the <Ext href="https://gvisor.dev/docs/user_guide/install/">gVisor install guide</Ext>.</li>
          <li>Run the installer again. When Docker has <code>runsc</code>, it sets <code>VIXI_AGENT_RUNTIME=runsc</code> and agents use it from then on.</li>
          <li>Start a chat. Then use <code>docker inspect</code> to check that your agent container uses <code>runsc</code>.</li>
        </ol>
        <p>The installer warns you when gVisor is missing. Docker&apos;s default runtime doesn&apos;t change, so other containers on the server are not affected.</p>
      </Sec>
      <Sec page={P} id="operate">
        <p>Run these commands from the install folder:</p>
        <Table label="Docker Compose commands" head={["Command", "What it does"]} rows={[
          [c("docker compose up -d"), "Starts all services, or applies changed settings"],
          [c("docker compose down"), "Stops the services and keeps the data"],
          [c("docker compose ps"), "Shows what is running"],
          [c("docker compose logs -f accounts-web"), "Follows one service's logs"],
          [c("docker compose pull && docker compose up -d"), "Updates to the latest images. The provisioner then recreates each agent on the new image and keeps its volume."],
          [c("sh install.sh"), "Checks the setup again and applies new settings you pass in the environment"],
        ]} />
        <p>New versions are on <Ext href={`${RELEASES_URL}/latest`}>GitHub Releases</Ext>. Set <code>VIXI_VERSION</code> in <code>.env</code> to stay on one release.</p>
        <Note title="Back up your data"><p>Self-hosted Vixi doesn&apos;t back itself up, and Vixi AI can&apos;t restore it for you. Back up the <code>vixi-postgres</code> volume, every <code>vixi-agent-&lt;name&gt;-data</code> volume and <code>.env</code>. The backup holds every secret, so encrypt it and keep a copy on another system. Test restoring it before you need it.</p></Note>
        <p>Day-to-day commands and fixes for common problems are in <Link href="/docs/operations">Operations and troubleshooting</Link>. For apps and other ways to get Vixi, see <Link href="/docs/downloads">Apps and downloads</Link>.</p>
      </Sec>
    </DocPage>
  );
}
