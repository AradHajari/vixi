import Link from "@vixi/ui/components/i18n/link";
import { REPO_URL, repoDir, repoFile } from "@/components/docs/constants";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("contributing");
const P = "contributing" as const;

export default function Contributing() {
  return (
    <DocPage page={P}>
      <p>Vixi is open source in one repository, <Ext href={REPO_URL}>AradHajari/vixi</Ext>. It is a fork of <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext> by Nous Research, with Vixi&apos;s own parts in the <code>vixi</code> folder. This page shows what is in it, how it is licensed, how to build and test it, and how to send a change or report a security problem.</p>

      <Sec page={P} id="layout">
        <Table label="Repository layout" head={["Folder", "What it is"]} min={600} rows={[
          [<Ext key="agent" href={repoDir("agent")}><code>agent</code></Ext>, "Hermes Agent's turn loop, context compression and model handling"],
          [<Ext key="tools" href={repoDir("tools")}><code>tools</code></Ext>, "The tools the agent can use: terminal, files, browser, web, memory, delegation and more"],
          [<Ext key="gateway" href={repoDir("gateway")}><code>gateway</code></Ext>, "The gateway: chat apps, the API server, the web app's backend and schedules"],
          [<Ext key="hermes_cli" href={repoDir("hermes_cli")}><code>hermes_cli</code></Ext>, "The hermes command: setup, configuration, updates and the terminal chat"],
          [<Ext key="skills" href={repoDir("skills")}><code>skills</code></Ext>, "The skills that ship with the agent"],
          [<Ext key="apps/desktop" href={repoDir("apps/desktop")}><code>apps/desktop</code></Ext>, "The desktop app for macOS, Windows and Linux (Electron)"],
          [<Ext key="web" href={repoDir("web")}><code>web</code></Ext>, "The web app every Vixi serves"],
          [<Ext key="website/docs" href={repoDir("website/docs")}><code>website/docs</code></Ext>, "The reference docs, served on this site under /docs"],
          [<Ext key="vixi/plugins" href={repoDir("vixi/plugins")}><code>vixi/plugins</code></Ext>, "Vixi's plugins: sign-in with your Vixi account, push notifications and the Vixi model provider"],
          [<Ext key="vixi/cloud" href={repoDir("vixi/cloud")}><code>vixi/cloud</code></Ext>, "Vixi Cloud: the accounts service, the agent image, deployment files and the self-hosting bundle"],
          [<Ext key="vixi/mobile" href={repoDir("vixi/mobile")}><code>vixi/mobile</code></Ext>, "The phone app (Capacitor)"],
          [<Ext key="vixi/brand" href={repoDir("vixi/brand")}><code>vixi/brand</code></Ext>, "Vixi's names, colours and logos, which the desktop and web apps use"],
        ]} />
        <p>The code of this website isn&apos;t in the repository. <Ext href={repoFile("vixi/CONTRACT.md")}>vixi/CONTRACT.md</Ext> describes how Vixi&apos;s parts fit together.</p>
      </Sec>

      <Sec page={P} id="licenses">
        <Table label="Licenses" head={["Part", "License"]} rows={[
          [<span key="a">Hermes Agent: everything outside <code>vixi/</code></span>, <Ext key="l" href={repoFile("LICENSE")}>MIT</Ext>],
          [<span key="b">Vixi&apos;s own code in <code>vixi/</code></span>, <Ext key="m" href={repoFile("LICENSE")}>MIT</Ext>],
        ]} />
        <p>The MIT license lets you use, change and share the code, including in your own products, as long as you keep the copyright and license notice. Hermes Agent is copyright Nous Research.</p>
        <p>Vixi is based on <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext> by Nous Research. Thank you to its authors and contributors: the agent, its tools, memory, skills and chat-app connections are their work.</p>
      </Sec>

      <Sec page={P} id="build">
        <p>You need Git and a POSIX shell. <code>source ./activate</code> sets up the Python and Node tools the repository pins.</p>
        <Code label="Copy build and test commands">{`git clone ${REPO_URL}
cd vixi
source ./activate
just check
just test tests/gateway`}</Code>
        <p><code>just</code> lists every developer command. <code>just check</code> runs the same lint checks as CI, and <code>just test</code> runs the tests for the paths you give it. The Vixi Cloud services in <code>vixi/cloud</code> have their own <code>package.json</code> and tests.</p>
        <p>To run your own build of the self-hosted server, build the images as the <Ext href={repoFile("vixi/cloud/selfhost/README.md")}>self-hosting bundle&apos;s README</Ext> describes, and point <code>docker-compose.yml</code> at them. See the <Link href="/docs/developer-guide/contributing">contributing reference</Link> for the agent itself.</p>
      </Sec>

      <Sec page={P} id="pull-requests">
        <ul>
          <li>Bug reports and pull requests are welcome. For a larger change, open an issue first so you can agree on the approach.</li>
          <li>A fix or feature for the agent itself helps more people upstream: send it to <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext>, and Vixi picks it up when it updates. Changes to Vixi&apos;s own parts go to <Ext href={REPO_URL}>AradHajari/vixi</Ext>.</li>
          <li>Keep pull requests small, add a test for changed behavior, and never commit secrets or personal data.</li>
          <li>Your contribution is licensed under the MIT license, like the rest of the repository.</li>
        </ul>
        <p>Read <Ext href={repoFile("CONTRIBUTING.md")}>CONTRIBUTING.md</Ext> before you start.</p>
      </Sec>

      <Sec page={P} id="security">
        <Note title="Report vulnerabilities privately">
          <p>Email <a href="mailto:security@tavix.dev">security@tavix.dev</a>. Don&apos;t open a public issue. Include what you found, the version, how to reproduce it and what an attacker could do, and test only on your own installation. A problem in Hermes Agent itself can also go to Nous Research, as its <Ext href={repoFile("SECURITY.md")}>SECURITY.md</Ext> explains.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
