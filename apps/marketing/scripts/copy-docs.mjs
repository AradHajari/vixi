import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// apps/docs builds the user docs for t3.codes/docs; this deployment serves them.
const marketingDir = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const docsDist = NodePath.join(marketingDir, "..", "docs", "dist");
const target = NodePath.join(marketingDir, "dist", "docs");

if (!NodeFS.existsSync(NodePath.join(docsDist, "index.html"))) {
  throw new Error(`Expected a built docs site in ${docsDist}. Run the @t3tools/docs build first.`);
}
NodeFS.rmSync(target, { recursive: true, force: true });
NodeFS.cpSync(docsDist, target, { recursive: true });

// `/docs` once answered with a permanent redirect to a dead address, and browsers that saw it keep it.
// Links use `/docs/`, which they never cached.
for (const name of NodeFS.readdirSync(target, { recursive: true })) {
  if (!name.endsWith(".html")) continue;
  const file = NodePath.join(target, name);
  const html = NodeFS.readFileSync(file, "utf8");
  NodeFS.writeFileSync(file, html.replaceAll('href="/docs"', 'href="/docs/"'));
}
