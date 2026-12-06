import Link from "@vixi/ui/components/i18n/link";
import { repoFile } from "@/components/docs/constants";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("operations");
const P = "operations" as const;
const c = (s: string) => <code key={s}>{s}</code>;

export default function Operations() {
  return (
    <DocPage page={P}>
      <p>Once your server is running, one script looks after it: <code>vixi-ctl.sh</code> in the install folder. This page covers daily commands, backups, upgrades, and what to do when something goes wrong.</p>

      <Sec page={P} id="commands">
        <p>Run every command from the install folder (<code>~/vixi</code> by default), or call the script by its full path.</p>
        <Table label="vixi-ctl commands" head={["Command", "What it does"]} min={600} rows={[
          [c("./vixi-ctl.sh up"), "Starts everything, or applies changed settings"],
          [c("./vixi-ctl.sh down"), "Stops everything, workspaces included. Data is never deleted."],
          [c("./vixi-ctl.sh status"), "Lists the services and how many workspaces are awake"],
          [c("./vixi-ctl.sh logs [service]"), "Follows the logs, from the last 200 lines"],
          [c("./vixi-ctl.sh backup [folder]"), "Saves the databases, files, every workspace and .env"],
          [c("./vixi-ctl.sh upgrade [version]"), "Backs up, then moves to a version"],
          [c("./vixi-ctl.sh doctor"), "Checks Docker, settings, signing keys, service health and workspace isolation"],
          [c("./vixi-ctl.sh compose …"), "Runs docker compose with this install's settings"],
        ]} />
        <p><code>down</code> gives each workspace up to 75 seconds to save its work before it stops.</p>
      </Sec>

      <Sec page={P} id="backup">
        <Code label="Copy backup command">./vixi-ctl.sh backup</Code>
        <p>Vixi stops control, the edge and the workspaces for a moment, so the copies match each other. It saves both databases, uploaded files, every person&apos;s workspace volume and <code>.env</code> to <code>./backups/&lt;time&gt;</code>, checks that the database dumps can be read, then starts again. Redis isn&apos;t saved: it only holds short-lived state.</p>
        <ul>
          <li>A finished backup has a file called <code>COMPLETE</code>. Don&apos;t use one without it.</li>
          <li>The backup holds every secret. Encrypt it and keep a copy away from the server.</li>
          <li>Schedule it yourself, for example with cron. Vixi doesn&apos;t run backups on a timer.</li>
        </ul>
        <p>To restore, follow the <Ext href={repoFile("deploy/docs/BACKUP.md")}>backup and restore guide</Ext>. It restores onto an empty install of the same version. Try it on a spare machine before you need it.</p>
      </Sec>

      <Sec page={P} id="upgrade">
        <Code label="Copy upgrade command">./vixi-ctl.sh upgrade v0.2.1</Code>
        <p>Replace the version with the release you want. Without a version, it downloads the current one again.</p>
        <ol>
          <li>It downloads the new images first. A version that doesn&apos;t exist stops here, with no downtime.</li>
          <li>It makes a backup. If the backup fails, the upgrade stops.</li>
          <li>It changes <code>VIXI_VERSION</code> and the two tool volume names in <code>.env</code>. Every secret stays as it was.</li>
          <li>It starts the new version. Control updates the database when it starts.</li>
        </ol>
        <p>Read the release notes first. A release may need newer kit files, which are in the <code>deploy</code> folder of that release. To go back to an older version, restore the backup the upgrade made.</p>
      </Sec>

      <Sec page={P} id="doctor">
        <p><code>./vixi-ctl.sh doctor</code> prints <code>ok</code> or <code>FAIL</code> for each check:</p>
        <ul>
          <li>Docker answers, and the Compose configuration is valid.</li>
          <li><code>.env</code> can be read only by you (mode 600).</li>
          <li>The token signing keys match each other.</li>
          <li>Control, the edge, the web app and the model proxy are healthy.</li>
          <li>Workspaces are isolated. It makes real connections from a throwaway workspace position and lists anything it couldn&apos;t test.</li>
        </ul>
        <p>It also says which Docker runtime workspaces use. Run it after you install, upgrade, or change Docker or the kernel.</p>
      </Sec>

      <Sec page={P} id="logs">
        <p>Each part of the server is a Compose service. Follow one with <code>./vixi-ctl.sh logs &lt;service&gt;</code>:</p>
        <Table label="Where to look" head={["Problem", "Service to check"]} rows={[
          ["Pages don't load, HTTPS certificate errors", c("caddy")],
          ["Sign-in, setup, settings, connections, workspaces not starting", c("control")],
          ["Chats don't stream, apps show as offline", c("edge")],
          ["A workspace won't start because of its firewall", c("docker-proxy")],
          ["Model errors", c("model-proxy")],
          ["Document tools", c("files")],
        ]} />
        <p>Control never writes model keys to its logs. Still, check logs for personal data before you share them.</p>
      </Sec>

      <Sec page={P} id="troubleshooting">
        <Table label="Common problems" head={["Message or symptom", "What to do"]} min={680} rows={[
          ["cannot reach Docker", "Start Docker, and make sure your user may use it (for example, it is in the docker group)."],
          ["Docker Compose 2.24 or newer is required", "Update Docker Compose. The Compose plugin, not the old docker-compose command, is needed."],
          ["only Linux and macOS are supported", "On Windows, run the installer inside WSL 2."],
          ["no terminal to ask questions on", <span key="t">You piped the installer where it can&apos;t ask. Add <code>-s -- --non-interactive</code> and pass the options it needs.</span>],
          ["Vixi did not become healthy in 3 minutes", <span key="h">Run <code>./vixi-ctl.sh doctor</code>, then look at the logs of the service that fails. The first image download is slow on some connections.</span>],
          ["JWT_PRIVATE_KEY and JWT_PUBLIC_KEYS … do not match", <span key="j">Your <code>.env</code> was edited or damaged. Restore it from a backup. The installer changes nothing in this case.</span>],
          ["FAIL .env is readable only by you", c("chmod 600 .env")],
          ["FAIL sandboxes are isolated", <span key="s">No workspace will start until this passes. Read <code>./vixi-ctl.sh logs docker-proxy</code>. The kernel needs nftables, and gVisor needs Linux 5.16 or newer.</span>],
          ["The app says there's no model, or answers fail", <span key="m">Add a provider in the owner&apos;s Settings or in <code>.env</code>. See <Link href="/docs/models#add-key">Models</Link>. If saving says the model server didn&apos;t accept it, Vixi tries again when control restarts.</span>],
          ["Ollama doesn't answer", <span key="o">Check that Ollama accepts connections from Docker, that <code>OLLAMA_MODEL</code> is a model you have downloaded, and that the model supports tool calls.</span>],
          ["Workspaces can't reach the gateway with gVisor", <span key="g">A host firewall such as ufw may block containers from the host. Allow <code>172.17.0.0/16</code> to <code>172.17.0.1</code> on ports 8080, 8081, 4000 and 8700.</span>],
          ["Apps can't connect to the server", <span key="a">Apps need HTTPS, except on this device or a private network address. Check that <code>https://&lt;your-domain&gt;/.well-known/vixi.json</code> opens.</span>],
          ["Changes in .env have no effect", <span key="e">Run <code>./vixi-ctl.sh up</code>. Running the installer again keeps the existing <code>.env</code> and ignores options that would change it.</span>],
        ]} />
        <Note title="Still stuck?"><p>Open an issue on GitHub with the output of <code>./vixi-ctl.sh doctor</code> and the relevant log lines. Remove secrets, addresses and personal data first. Report security problems privately, as <Link href="/docs/contributing#security">Source and contributing</Link> explains.</p></Note>
      </Sec>

      <Sec page={P} id="uninstall">
        <p><code>./vixi-ctl.sh down</code> stops Vixi and keeps all data. Vixi never deletes volumes by itself. To remove everything, back up first, then delete this install&apos;s Docker volumes, networks and images with Docker&apos;s own commands, and the install folder. That can&apos;t be undone.</p>
      </Sec>
    </DocPage>
  );
}
