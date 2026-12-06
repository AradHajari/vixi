import type { ReactNode } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { repoFile } from "@/components/docs/constants";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("configuration");
const P = "configuration" as const;
const c = (s: string) => <code key={s}>{s}</code>;
const cs = (...names: string[]) => <span key={names[0]}>{names.map((n, i) => <span key={n}>{i ? ", " : ""}<code>{n}</code></span>)}</span>;
type Row = [name: ReactNode, def: ReactNode, what: ReactNode];
const table = (label: string, rows: Row[]) => <Table label={label} head={["Setting", "Default", "What it does"]} min={680} rows={rows} />;

const EXTRA_OAUTH = ["DISCORD", "TODOIST", "ZOOM", "ATLASSIAN", "GITLAB", "FIGMA", "STRAVA", "REDDIT", "BOX", "ASANA", "X", "AIRTABLE", "CALENDLY",
  "HUBSPOT", "OURA", "MIRO", "CANVA", "SALESFORCE", "QUICKBOOKS", "XERO", "PIPEDRIVE", "MAILCHIMP", "INTERCOM", "MONDAY", "CLICKUP", "DOCUSIGN", "TYPEFORM", "SHOPIFY"];

export default function Configuration() {
  return (
    <DocPage page={P}>
      <p>A self-hosted server reads its settings from one file, <code>.env</code>, in the install folder (<code>~/vixi</code> unless you chose another). The installer writes it once with unique secrets and never changes it again. This page lists every setting you can change, its default and what it does.</p>

      <Sec page={P} id="how-to-change">
        <ol>
          <li>Open <code>.env</code> in the install folder. Only your user can read it, and it should stay that way.</li>
          <li>Change or add the line, for example <code>OPENAI_MODEL=your-model</code>.</li>
          <li>Apply it:</li>
        </ol>
        <Code label="Copy apply command">cd ~/vixi && ./vixi-ctl.sh up</Code>
        <p>Docker Compose recreates only the services whose settings changed. Run <code>./vixi-ctl.sh doctor</code> afterwards to check that everything is healthy. The kit&apos;s <Ext href={repoFile("deploy/.env.example")}>.env.example</Ext> lists the same settings with short comments. Don&apos;t copy it over your <code>.env</code>: it has no secrets.</p>
        <Note title="Back up .env"><p>Without <code>VAULT_MASTER_KEY</code> and <code>LITELLM_SALT_KEY</code>, saved connections and model keys can&apos;t be decrypted. Keep a copy of <code>.env</code> somewhere safe. <code>./vixi-ctl.sh backup</code> includes it.</p></Note>
      </Sec>

      <Sec page={P} id="install">
        {table("Install and images", [
          [c("COMPOSE_PROJECT_NAME"), c("vixi"), "Name of this install in Docker. Its volumes and networks start with it."],
          [c("COMPOSE_FILE"), c("docker-compose.yml"), <>The Compose files to combine, separated by <code>:</code>. With a domain, the installer adds <code>docker-compose.tls.yml</code>. With <code>--gvisor</code>, it adds <code>docker-compose.gvisor.yml</code>.</>],
          [c("COMPOSE_PROFILES"), c("files,browser"), <>Optional parts: <code>files</code> (document and media tools), <code>browser</code> (browser and coding tool volumes) and <code>ollama</code> (a local model server). Empty means core services only.</>],
          [c("VIXI_VERSION"), c("v0.2.1"), <>Release tag of every Vixi image. Change it with <code>./vixi-ctl.sh upgrade &lt;version&gt;</code>, not by hand.</>],
          [c("VIXI_REGISTRY"), c("ghcr.io/aradhajari"), "Where the images come from. Change it only if you build and host your own images."],
          [c("VIXI_USER_IMAGE_RE"), "Generated", "The only image a workspace may run. The Docker policy proxy refuses any other."],
          [cs("HERMES_BROWSER_VOLUME", "HERMES_DEVTOOLS_VOLUME"), "Set with the browser profile", "Names of the read-only browser and coding tool volumes. They include the version, and upgrade renames them."],
        ])}
      </Sec>

      <Sec page={P} id="address">
        {table("Address and network", [
          [c("PUBLIC_URL"), c("http://localhost:8080"), "The address people and apps use. Links in emails and OAuth callbacks are built from it."],
          [c("VIXI_DOMAIN"), "Empty", "The domain, when you use one."],
          [c("VIXI_SITE_ADDRESS"), c(":80"), <>What Caddy serves. <code>:80</code> means plain HTTP, for this computer only or behind your own HTTPS proxy. A domain name turns on automatic HTTPS.</>],
          [c("VIXI_HTTP_PORT"), c("8080"), <>Local port when there is no domain. It listens on <code>127.0.0.1</code> only.</>],
          [c("VIXI_TRUSTED_PROXIES"), c("127.0.0.1/32"), "Proxies in front of Caddy whose forwarded visitor address Vixi trusts, as addresses or ranges. Rate limits and sign-in records use that address."],
          [c("SANDBOX_BLOCK"), "Empty", <>Extra IPv4 ranges that workspaces can&apos;t reach, separated by commas. Add your server&apos;s public address here, for example <code>203.0.113.10/32</code>.</>],
          [c("DOCKER0_ADDRESS"), c("172.17.0.1"), "gVisor layout only: the address of Docker's default bridge, where the gateway's ports are published."],
          [c("DOCKER_SOCKET_PATH"), c("/var/run/docker.sock"), "The Docker socket that only the Docker policy proxy mounts."],
        ])}
        <p>See <Link href="/docs/self-hosting#https">Domain and HTTPS</Link> for how to set up a domain or your own proxy.</p>
      </Sec>

      <Sec page={P} id="models">
        {table("Model providers", [
          [cs("OPENAI_API_KEY", "OPENAI_MODEL"), "Empty", "An OpenAI key, and an optional chat model to use instead of the default."],
          [cs("ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"), "Empty", "An Anthropic key and optional chat model."],
          [cs("GEMINI_API_KEY", "GEMINI_MODEL"), "Empty", "A Google Gemini key and optional chat model."],
          [cs("OPENROUTER_API_KEY", "OPENROUTER_MODEL"), "Empty", "An OpenRouter key and optional chat model."],
          [cs("OLLAMA_BASE_URL", "OLLAMA_MODEL"), "Empty", <>An Ollama server and the model to use. Ollama needs both. With the <code>ollama</code> profile, the URL is <code>http://ollama:11434</code>.</>],
        ])}
        <p>You only need one provider. A key the owner saves in the app is used instead of the one here. <Link href="/docs/models">Models</Link> explains which provider answers, the default model of each and what embeddings and images need.</p>
      </Sec>

      <Sec page={P} id="email">
        {table("Email", [
          [c("RESEND_API_KEY"), "Empty", "A Resend key. With it, Vixi can email sign-in codes, invitations and password resets."],
          [c("EMAIL_FROM"), "Empty", "The sender address for those emails."],
        ])}
        <p>Without email, people sign in with their password. In <code>invite-only</code> mode, invited people must prove they own their address only when email is set up.</p>
      </Sec>

      <Sec page={P} id="oauth">
        <p>Each connected app that uses OAuth needs a client ID and secret from an OAuth app you create with that provider. Set its redirect address to <code>&lt;PUBLIC_URL&gt;/v1/oauth/callback/&lt;provider&gt;</code>. Google sign-in also uses <code>&lt;PUBLIC_URL&gt;/v1/auth/oauth/google/callback</code>.</p>
        {table("OAuth apps in docker-compose.yml", [
          [cs("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"), "Empty", "Google: Gmail, Calendar, Drive and more, plus Google sign-in"],
          [cs("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"), "Empty", "Microsoft 365"],
          [cs("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"), "Empty", "GitHub"],
          [cs("SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"), "Empty", "Slack"],
          [cs("NOTION_CLIENT_ID", "NOTION_CLIENT_SECRET"), "Empty", "Notion"],
          [cs("LINEAR_CLIENT_ID", "LINEAR_CLIENT_SECRET"), "Empty", "Linear"],
          [cs("SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"), "Empty", "Spotify"],
          [cs("DROPBOX_CLIENT_ID", "DROPBOX_CLIENT_SECRET"), "Empty", "Dropbox"],
        ])}
        <p>Control also reads <code>&lt;NAME&gt;_CLIENT_ID</code> and <code>&lt;NAME&gt;_CLIENT_SECRET</code> for these providers. They aren&apos;t in the Compose file, so pass them with an override file (next section):</p>
        <p className="!font-mono !text-[13.5px]" dir="ltr">{EXTRA_OAUTH.join(", ")}</p>
        <p>Without a client ID, that app can&apos;t be connected on your server. Connections that use a token, a QR code or a paired device don&apos;t need any of this. See <Link href="/docs/integrations">Connected apps</Link>.</p>
      </Sec>

      <Sec page={P} id="override">
        <p>To pass a setting that isn&apos;t in <code>docker-compose.yml</code>, or to change a service, create <code>compose.override.yml</code> in the install folder:</p>
        <Code lang="YAML" label="Copy override example">{`services:
  control:
    environment:
      GITLAB_CLIENT_ID: your-client-id
      GITLAB_CLIENT_SECRET: your-client-secret`}</Code>
        <p>Because <code>.env</code> sets <code>COMPOSE_FILE</code>, Docker Compose doesn&apos;t pick the file up on its own. Add it at the end of the list, then run <code>./vixi-ctl.sh up</code>:</p>
        <Code lang=".env" label="Copy COMPOSE_FILE example">COMPOSE_FILE=docker-compose.yml:compose.override.yml</Code>
        <p>With a domain, keep the TLS file in the list: <code>docker-compose.yml:docker-compose.tls.yml:compose.override.yml</code>. Upgrades don&apos;t touch your override file.</p>
      </Sec>

      <Sec page={P} id="limits">
        {table("Workspace limits", [
          [c("INSTANCE_MEMORY_BYTES"), "1.5 GiB", "Most memory one workspace may use."],
          [c("INSTANCE_MEMORY_RESERVE_BYTES"), "768 MiB", "Memory set aside for each awake workspace when Vixi decides whether another one fits."],
          [c("INSTANCE_NANO_CPUS"), "2 CPUs", <>CPU limit of one workspace, in billionths of a CPU (<code>2000000000</code>).</>],
          [c("WORKER_MEMORY_HEADROOM_BYTES"), "2 GiB", "Memory always kept free for the system and Vixi's own services."],
          [c("MAX_AWAKE_INSTANCES"), c("10"), "How many workspaces can be awake at once before others wait in line."],
        ])}
        <p>Values are plain numbers of bytes in <code>.env</code>. Raise the limits if people run large builds or many browser tabs. Lower <code>MAX_AWAKE_INSTANCES</code> on a small server.</p>
      </Sec>

      <Sec page={P} id="advanced">
        <p>Control reads these too. They keep safe defaults, so most servers never set them. Pass them to <code>control</code> with an override file.</p>
        {table("Advanced control settings", [
          [c("LOG_LEVEL"), c("info"), <>How much control logs. <code>debug</code> shows more.</>],
          [cs("RATE_LIMIT_AUTH_MAX", "RATE_LIMIT_WINDOW"), "20 per minute", "Sign-in requests allowed from one address."],
          [cs("LOGIN_FAIL_MAX", "LOGIN_FAIL_WINDOW_SEC"), "10 in 900 s", "Failed password attempts for one account before password sign-in pauses. Emailed codes still work."],
          [c("MAX_CONCURRENT_WAKING"), c("3"), "Workspaces started from the waiting line at the same time."],
          [c("BLOB_MAX_BYTES"), "20 MiB", "Largest single upload that control stores."],
        ])}
      </Sec>

      <Sec page={P} id="secrets">
        <p>The installer generates these. Don&apos;t change them on a running server: tokens, saved secrets and the database would stop working.</p>
        <Table label="Generated secrets" head={["Setting", "Used for"]} min={560} rows={[
          [cs("POSTGRES_DB", "POSTGRES_PASSWORD"), "The database. Its name also makes this install's ID unique."],
          [c("VIXI_ENV_ID"), "Labels this install's workspaces and volumes, so two installs on one Docker host never touch each other's."],
          [c("REDIS_PASSWORD"), "Redis"],
          [c("SETUP_TOKEN"), <>Creating the owner account. See <Link href="/docs/self-hosting#setup">setup</Link>.</>],
          [c("JWT_SECRET"), "Server-side signing"],
          [cs("JWT_PRIVATE_KEY", "JWT_PUBLIC_KEYS"), "An Ed25519 pair. Control signs access tokens with the private half; the edge only gets the public half."],
          [c("VAULT_MASTER_KEY"), "Encrypts the vault and saved model keys"],
          [c("EDGE_SHARED_SECRET"), "Calls between the edge and control"],
          [c("FILES_TOKEN_SECRET"), "Access to the file service"],
          [c("DOCKER_PROXY_TOKEN"), "Control's access to the Docker policy proxy"],
          [cs("LITELLM_MASTER_KEY", "LITELLM_SALT_KEY"), "The model proxy and the encryption of the model settings it stores"],
        ]} />
        <p>Compose also fixes some settings that you shouldn&apos;t change, such as <code>SELF_HOSTED=true</code>, <code>PAYMENTS_PROCESSOR=none</code> and <code>PUSH_PROVIDER=off</code>. So payments and phone push notifications are off on a self-hosted server.</p>
      </Sec>
    </DocPage>
  );
}
