import Link from "@vixi/ui/components/i18n/link";
import { RELEASES_URL } from "@/components/docs/constants";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("operations");
const P = "operations" as const;
const c = (s: string) => <code key={s}>{s}</code>;

export default function Operations() {
  return (
    <DocPage page={P}>
      <p>Once your server is running, Docker Compose looks after it. This page covers daily commands, backups, upgrades, and what to do when something goes wrong.</p>

      <Sec page={P} id="commands">
        <p>Run every command from the install folder (<code>~/vixi</code>, or <code>/opt/vixi</code> as root).</p>
        <Table label="Docker Compose commands" head={["Command", "What it does"]} min={600} rows={[
          [c("docker compose up -d"), "Starts everything, or applies changed settings"],
          [c("docker compose down"), "Stops the stack's services. Data is never deleted."],
          [c("docker compose ps"), "Lists the services and their health"],
          [c("docker compose logs -f [service]"), "Follows the logs"],
          [c("docker compose pull"), "Downloads newer images"],
          [c("docker ps --filter name=vixi-agent-"), "Lists the people's agents and whether they are awake"],
          [c("sh install.sh"), "Checks the setup again and keeps your settings"],
        ]} />
        <p>Each person&apos;s Vixi is its own container, <code>vixi-agent-&lt;name&gt;</code>, created by the provisioner rather than by Compose. It sleeps when idle and wakes on the next request.</p>
      </Sec>

      <Sec page={P} id="backup">
        <Code label="Copy backup command">{`docker compose exec -T postgres pg_dumpall -U vixi > vixi-db.sql
docker run --rm -v vixi-agent-<name>-data:/data:ro -v "$PWD":/backup alpine tar czf /backup/agent-<name>.tgz -C /data .`}</Code>
        <p>Self-hosted Vixi doesn&apos;t back itself up. The first command saves the database: accounts and the model proxy&apos;s data. The second saves one person&apos;s Vixi, with its chats, memory, files and settings. Run it for each <code>vixi-agent-&lt;name&gt;-data</code> volume, ideally while that Vixi is asleep. Keep <code>.env</code> with them.</p>
        <ul>
          <li>Each person can also save their whole Vixi in one file from the desktop app&apos;s <strong>Back up</strong>, or with <code>hermes backup</code>.</li>
          <li>The backup holds every secret. Encrypt it and keep a copy away from the server.</li>
          <li>Schedule it yourself, for example with cron. Vixi doesn&apos;t run backups on a timer here.</li>
        </ul>
        <p>To restore, load the database dump into a fresh install with the same <code>.env</code>, and unpack each agent archive into its volume before that person signs in. Try it on a spare machine before you need it. See <Link href="/docs/user-guide/backup-and-transfer">Backup and transfer</Link> for one Vixi.</p>
      </Sec>

      <Sec page={P} id="upgrade">
        <Code label="Copy upgrade command">docker compose pull && docker compose up -d</Code>
        <p>This moves to the newest images of the release in <code>VIXI_VERSION</code>, or the latest release when it isn&apos;t set.</p>
        <ol>
          <li>It downloads the new images first. Nothing stops while they download.</li>
          <li>It restarts the services whose images changed.</li>
          <li>The <code>migrate</code> step updates the database when the stack starts.</li>
          <li>The provisioner recreates each person&apos;s agent on the new image. Their volumes stay as they were.</li>
        </ol>
        <p>Read the release notes on <Ext href={RELEASES_URL}>GitHub Releases</Ext> first, and back up before a large upgrade. A new release can also change <code>docker-compose.yml</code>: run the installer again to get the new file. To go back, set <code>VIXI_VERSION</code> to the older release and restore the backup.</p>
      </Sec>

      <Sec page={P} id="doctor">
        <p>There is no single check command. These tell you the server is healthy:</p>
        <ul>
          <li><code>docker compose ps</code> shows every service running, and <code>accounts-web</code> as healthy.</li>
          <li><code>curl https://app.vixi.example.com/api/health</code> answers, with a valid certificate.</li>
          <li><code>.env</code> can be read only by you (mode 600).</li>
          <li>The <code>agent-firewall</code> service is healthy. Its check confirms the rules that keep agents apart are in place.</li>
          <li><code>docker inspect vixi-agent-&lt;name&gt;</code> shows the runtime an agent uses, <code>runsc</code> with gVisor.</li>
        </ul>
        <p>Check them after you install, upgrade, or change Docker or the kernel.</p>
      </Sec>

      <Sec page={P} id="logs">
        <p>Each part of the server is a Compose service. Follow one with <code>docker compose logs -f &lt;service&gt;</code>:</p>
        <Table label="Where to look" head={["Problem", "Service to check"]} rows={[
          ["Pages don't load, HTTPS certificate errors", c("traefik")],
          ["Sign-up, sign-in, confirmation emails", c("accounts-web")],
          ["A person's Vixi isn't created or doesn't update", c("provisioner")],
          ["A Vixi doesn't wake up", c("sablier")],
          ["Model errors", c("litellm")],
          ["Agents can reach each other or the server", c("agent-firewall")],
        ]} />
        <p>For a problem inside one person&apos;s Vixi, read <code>docker logs vixi-agent-&lt;name&gt;</code>. Check logs for personal data before you share them.</p>
      </Sec>

      <Sec page={P} id="troubleshooting">
        <Table label="Common problems" head={["Message or symptom", "What to do"]} min={680} rows={[
          ["self-hosted Vixi runs on a Linux server", "Use a Linux server. The stack doesn't run on macOS or Windows."],
          ["Docker is not installed", "Install Docker Engine, then run the installer again."],
          ["cannot reach the Docker daemon", "Start Docker, and run as root or add your user to the docker group."],
          ["the Docker Compose plugin is missing, or is too old", "Install or update the Compose plugin to 2.24 or later. The old docker-compose command doesn't work."],
          ["could not enable net.bridge.bridge-nf-call-iptables", <span key="b">Run the installer as root, or run <code>modprobe br_netfilter</code> and <code>sysctl -w net.bridge.bridge-nf-call-iptables=1</code> yourself. The agent firewall needs it.</span>],
          ["the accounts service is not healthy after 3 minutes", <span key="h">Read <code>docker compose logs migrate accounts-web provisioner</code>. The first image download is slow on some connections.</span>],
          ["app.<domain> does not resolve yet", "Add the wildcard DNS record, *.<domain>, pointing at the server. Certificates can't be issued without it."],
          ["Not reachable with a valid certificate", <span key="c">Check DNS, that ports 80 and 443 are open, and <code>docker compose logs traefik</code>.</span>],
          ["No confirmation email arrives", <span key="e">Without <code>RESEND_API_KEY</code>, the link is in <code>docker compose logs accounts-web</code>.</span>],
          ["Sign-up is refused", <span key="s">The address isn&apos;t in <code>VIXI_ALLOWED_EMAILS</code>. Add it and run <code>docker compose up -d</code>.</span>],
          ["Answers fail, or there's no model", <span key="m">Check <code>VIXI_MODEL_API_KEY</code> and the model ids in <code>.env</code>, then <code>docker compose logs litellm</code>. See <Link href="/docs/models">Models</Link>.</span>],
          ["Changes in .env have no effect", <span key="n">Run <code>docker compose up -d</code> in the install folder.</span>],
        ]} />
        <Note title="Still stuck?"><p>Open an issue on GitHub with the output of <code>docker compose ps</code> and the relevant log lines. Remove secrets, addresses and personal data first. Report security problems privately, as <Link href="/docs/contributing#security">Source and contributing</Link> explains.</p></Note>
      </Sec>

      <Sec page={P} id="uninstall">
        <p><code>docker compose down</code> stops Vixi and keeps all data. Vixi never deletes volumes by itself. To remove everything, back up first. Then stop and remove the <code>vixi-agent-</code> containers, run <code>docker compose down --volumes</code>, delete the <code>vixi-agent-&lt;name&gt;-data</code> volumes and the images with Docker&apos;s own commands, and delete the install folder. That can&apos;t be undone.</p>
      </Sec>
    </DocPage>
  );
}
