import Link from "@vixi/ui/components/i18n/link";
import { REPO_URL, repoDir, repoFile } from "@/components/docs/constants";
import { Code, DocPage, Ext, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("contributing");
const P = "contributing" as const;

export default function Contributing() {
  return (
    <DocPage page={P}>
      <p>Vixi&apos;s server, agent runtime, apps and connector are open source in one repository, <Ext href={REPO_URL}>AradHajari/vixi</Ext>. This page shows what is in it, which license covers each part, how to build and test it, and how to send a change or report a security problem.</p>

      <Sec page={P} id="layout">
        <Table label="Repository layout" head={["Folder", "What it is"]} min={600} rows={[
          [<Ext key="services/control" href={repoDir("services/control")}><code>services/control</code></Ext>, "The API: accounts, devices, connections, the vault, approvals and starting workspaces"],
          [<Ext key="services/edge" href={repoDir("services/edge")}><code>services/edge</code></Ext>, "Live connections: chat streams, the realtime socket and tunnels to workspaces and computers"],
          [<Ext key="services/model-proxy" href={repoDir("services/model-proxy")}><code>services/model-proxy</code></Ext>, "The model proxy's configuration (LiteLLM)"],
          [<Ext key="python/hermes_cloud" href={repoDir("python/hermes_cloud")}><code>python/hermes_cloud</code></Ext>, "Vixi's plugins for the agent inside each workspace: tools, approvals, memory, skills and helpers"],
          [<Ext key="python/hermes_files" href={repoDir("python/hermes_files")}><code>python/hermes_files</code></Ext>, "The document and media service"],
          [<Ext key="python/hermes_node" href={repoDir("python/hermes_node")}><code>python/hermes_node</code></Ext>, "The computer connector, vixi-node"],
          [<Ext key="packages/protocol" href={repoDir("packages/protocol")}><code>packages/protocol</code></Ext>, "Shared types, the connected-app catalog and the risk table"],
          [<Ext key="packages/client" href={repoDir("packages/client")}><code>packages/client</code></Ext>, "The TypeScript client every app uses"],
          [<Ext key="packages/ui" href={repoDir("packages/ui")}><code>packages/ui</code></Ext>, "The shared interface of the web, desktop and phone apps"],
          [<Ext key="apps" href={repoDir("apps")}><code>apps</code></Ext>, "The web shell, desktop (Tauri), macOS, mobile and browser extension apps"],
          [<Ext key="images" href={repoDir("images")}><code>images</code></Ext>, "The container images, including the workspace image and its patches to Hermes Agent"],
          [<Ext key="deploy" href={repoDir("deploy")}><code>deploy</code></Ext>, "The self-hosting kit: Compose files, installer, vixi-ctl and guides"],
        ]} />
        <p>The website and its docs, internal tools, and the code for Vixi Cloud&apos;s billing and company sign-in aren&apos;t in the repository.</p>
      </Sec>

      <Sec page={P} id="licenses">
        <Table label="Licenses" head={["Part", "License"]} rows={[
          [<span key="a"><code>services/</code>, <code>python/hermes_cloud</code>, <code>python/hermes_files</code>, <code>images/</code> and everything not listed below</span>, <Ext key="l" href={repoFile("LICENSE")}>AGPL-3.0</Ext>],
          [<span key="b"><code>packages/</code>, the code in <code>apps/</code>, <code>python/hermes_node</code></span>, <Ext key="m" href={repoFile("LICENSE-APACHE")}>Apache-2.0</Ext>],
        ]} />
        <p>AGPL-3.0 means that if you run a changed version of the server for other people over a network, you must offer them its source. The apps, SDK, protocol and connector use Apache-2.0, so you can build on them more freely. Vixi&apos;s names and artwork aren&apos;t covered by either license: see <Ext href={repoFile("TRADEMARKS.md")}>TRADEMARKS.md</Ext>.</p>
        <p>The workspace runs <Ext href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Ext> by Nous Research, under the MIT license, with Vixi&apos;s patches. Other third-party software is listed in <Ext href={repoFile("NOTICE")}>NOTICE</Ext> and <Ext href={repoFile("THIRD_PARTY.md")}>THIRD_PARTY.md</Ext>.</p>
      </Sec>

      <Sec page={P} id="build">
        <p>You need Node 22 or newer, pnpm (<code>corepack enable</code>), Python 3.12 or newer and Docker.</p>
        <Code label="Copy build and test commands">{`git clone ${REPO_URL}
cd vixi
pnpm install
pnpm --filter "./services/*" typecheck
pnpm --filter "./services/*" test`}</Code>
        <p>The root <code>package.json</code> also has <code>pnpm typecheck</code> and <code>pnpm test</code>, which run every package that has those scripts. Each Python package has its own <code>pyproject.toml</code> and <code>tests</code> folder.</p>
        <p>To run your own build of the server, build the images and point <code>VIXI_REGISTRY</code> and <code>VIXI_VERSION</code> at them. See the <Link href="/docs/configuration#install">configuration reference</Link>.</p>
      </Sec>

      <Sec page={P} id="pull-requests">
        <ul>
          <li>Bug reports and pull requests are welcome. For a larger change, open an issue first so you can agree on the approach.</li>
          <li>Keep pull requests small, add a test for changed behavior, and never commit secrets or personal data.</li>
          <li>Sign every commit (<code>git commit -s</code>). The <code>Signed-off-by</code> line certifies the <Ext href="https://developercertificate.org/">Developer Certificate of Origin 1.1</Ext>.</li>
          <li>Your contribution is licensed like the folder it is in. A larger contribution may need a contributor license agreement. A maintainer will say so on the pull request before it is merged.</li>
        </ul>
        <p>Read <Ext href={repoFile("CONTRIBUTING.md")}>CONTRIBUTING.md</Ext> and the <Ext href={repoFile("CODE_OF_CONDUCT.md")}>code of conduct</Ext>.</p>
      </Sec>

      <Sec page={P} id="security">
        <Note title="Report vulnerabilities privately">
          <p>Open the repository&apos;s <strong>Security</strong> tab and choose <strong>Report a vulnerability</strong>. Don&apos;t open a public issue. Include what you found, the version, how to reproduce it and what an attacker could do, and test only on your own installation. Security fixes go into the latest release. See <Ext href={repoFile("SECURITY.md")}>SECURITY.md</Ext>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
