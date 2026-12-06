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

export default function Configuration() {
  return (
    <DocPage page={P}>
      <p>A self-hosted server reads its settings from one file, <code>.env</code>, in the install folder (<code>~/vixi</code>, or <code>/opt/vixi</code> as root). The installer writes it with unique secrets and your answers. Running the installer again keeps what is there, including lines you added. This page lists the settings you can change, their defaults and what they do.</p>
      <p>Settings for one person&apos;s Vixi, such as tools, memory, approvals or chat apps, live in that Vixi&apos;s own settings, not here. See the <Link href="/docs/user-guide/configuration">agent configuration reference</Link>.</p>

      <Sec page={P} id="how-to-change">
        <ol>
          <li>Open <code>.env</code> in the install folder. Only your user can read it, and it should stay that way.</li>
          <li>Change or add the line, for example <code>VIXI_ALLOWED_EMAILS=you@example.com,@team.example</code>.</li>
          <li>Apply it:</li>
        </ol>
        <Code label="Copy apply command">cd ~/vixi && docker compose up -d</Code>
        <p>Docker Compose recreates only the services whose settings changed. Run <code>docker compose ps</code> afterwards to check that everything is running. The header of the release&apos;s <Ext href={repoFile("vixi/cloud/selfhost/docker-compose.yml")}>docker-compose.yml</Ext> lists the same settings with short comments.</p>
        <Note title="Back up .env"><p>Without <code>VIXI_ENCRYPTION_KEY</code> and <code>LITELLM_SALT_KEY</code>, stored secrets and model keys can&apos;t be decrypted. Keep a copy of <code>.env</code> somewhere safe, such as a password manager.</p></Note>
      </Sec>

      <Sec page={P} id="install">
        {table("Install and images", [
          [c("VIXI_VERSION"), c("latest"), <>Release tag of the Vixi images. Set it, for example to <code>v0.23.7</code>, to stay on one release.</>],
          [c("VIXI_AGENT_RUNTIME"), "Set by the installer", <>The Docker runtime for agents. The installer sets <code>runsc</code> when Docker has gVisor. Empty means Docker&apos;s default, <code>runc</code>.</>],
          [c("VIXI_TLS"), c("letsencrypt"), <>How the installer gets certificates. <code>internal</code> creates a private certificate authority instead, for a private network or a test machine.</>],
        ])}
      </Sec>

      <Sec page={P} id="address">
        {table("Address and network", [
          [c("VIXI_DOMAIN"), "None, required", <>Your domain. Accounts live at <code>app.</code>, the model proxy at <code>models.</code> and each person&apos;s Vixi at <code>&lt;name&gt;.</code> under it. One wildcard DNS record must point at the server.</>],
          [c("ACME_EMAIL"), "Your email", "The email for your Let's Encrypt account."],
          [c("VIXI_ALLOWED_EMAILS"), "Your email", <>Who may sign up: addresses such as <code>you@example.com</code> or whole domains such as <code>@example.com</code>, separated by commas.</>],
        ])}
        <p>See <Link href="/docs/self-hosting#https">Domain and HTTPS</Link> for how to set up a domain.</p>
      </Sec>

      <Sec page={P} id="models">
        {table("Model providers", [
          [c("VIXI_MODEL_API_KEY"), "None, required", "Your model provider's API key. Only the model proxy sees it."],
          [c("VIXI_MODEL_BEST"), c("anthropic/claude-sonnet-5-5"), "The LiteLLM model id behind the Best choice."],
          [c("VIXI_MODEL_FAST"), c("anthropic/claude-haiku-5-5"), "The LiteLLM model id behind the Fast choice."],
          [c("VIXI_MODEL_API_BASE"), "Empty", <>An OpenAI-compatible endpoint, for <code>openai/</code> model ids.</>],
          [c("VIXI_DAILY_USD"), c("10"), "The most each person may spend on models in one day, in US dollars."],
        ])}
        <p>You need one provider. The installer picks the Best and Fast models for the provider you name. <Link href="/docs/models">Models</Link> explains the choices.</p>
      </Sec>

      <Sec page={P} id="email">
        {table("Email", [
          [c("RESEND_API_KEY"), "Empty", "A Resend key. With it, Vixi can email sign-up confirmations and sign-in codes."],
          [c("EMAIL_FROM"), <code key="f">{"Vixi <vixi@your domain>"}</code>, "The sender address for those emails."],
        ])}
        <p>Without email, the sign-up confirmation link is written to the log: <code>docker compose logs accounts-web</code>.</p>
      </Sec>

      <Sec page={P} id="oauth">
        <p>Google sign-in is the only OAuth setting of the server. Create an OAuth client with Google and set its redirect address to <code>https://app.&lt;VIXI_DOMAIN&gt;/api/auth/callback/google</code>.</p>
        {table("OAuth apps in docker-compose.yml", [
          [cs("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"), "Empty", "Google sign-in on the accounts page"],
        ])}
        <p>Without a client ID, people sign in with email and password, or a passkey. The apps each person connects to their own Vixi, such as Gmail, GitHub or Telegram, are set up in that Vixi, not here. See <Link href="/docs/integrations">Connected apps</Link>.</p>
      </Sec>

      <Sec page={P} id="override">
        <p>To pass a setting that isn&apos;t in <code>docker-compose.yml</code>, or to change a service, create <code>docker-compose.override.yml</code> in the install folder:</p>
        <Code lang="YAML" label="Copy override example">{`services:
  accounts-web:
    environment:
      LOG_LEVEL: debug`}</Code>
        <p>Docker Compose reads this file by itself. Run <code>docker compose up -d</code> to apply it.</p>
        <Code label="Copy check command">docker compose config --quiet</Code>
        <p>That command checks the combined configuration without changing anything. With <code>VIXI_TLS=internal</code>, the installer writes this file itself, so add your changes to it rather than replacing it.</p>
      </Sec>

      <Sec page={P} id="limits">
        {table("Agent limits", [
          [c("VIXI_AGENT_MEMORY_MB"), c("2048"), "Most memory one person's Vixi may use, in megabytes."],
          [c("VIXI_AGENT_CPUS"), c("1"), "CPU limit of one person's Vixi."],
          [c("VIXI_AGENT_SESSION_DURATION"), c("30m"), "How long a Vixi stays awake after its last request before it sleeps."],
        ])}
        <p>Raise the limits if people run large builds or many browser tabs. A shorter idle time saves memory on a small server.</p>
      </Sec>

      <Sec page={P} id="advanced">
        <p>Most servers never set these. They keep safe defaults.</p>
        {table("Advanced settings", [
          [c("LOG_LEVEL"), c("info"), <>How much the accounts service logs. <code>debug</code> shows more.</>],
          [c("TRAEFIK_LOG_LEVEL"), c("INFO"), "How much Traefik logs."],
          [c("VIXI_AGENT_CA_BUNDLE_HOST_PATH"), "Set by the installer", <>With <code>VIXI_TLS=internal</code>: the private certificate authority that agents trust.</>],
        ])}
      </Sec>

      <Sec page={P} id="secrets">
        <p>The installer generates these. Don&apos;t change them on a running server: sign-ins, stored secrets and the database would stop working.</p>
        <Table label="Generated secrets" head={["Setting", "Used for"]} min={560} rows={[
          [c("POSTGRES_PASSWORD"), "The database"],
          [c("LITELLM_DB_PASSWORD"), "The model proxy's own database"],
          [c("BETTER_AUTH_SECRET"), "Sign-in sessions"],
          [c("VIXI_ENCRYPTION_KEY"), "Encrypts secrets stored by the accounts service"],
          [c("LITELLM_MASTER_KEY"), "The model proxy's admin key. Agents get their own keys, never this one."],
          [c("LITELLM_SALT_KEY"), "Encrypts the model keys the proxy stores"],
        ]} />
        <p>Self-hosted servers have no billing: every account uses your provider key through the model proxy, within <code>VIXI_DAILY_USD</code> a day.</p>
      </Sec>
    </DocPage>
  );
}
