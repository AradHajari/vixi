import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

// nginx sends `file.gz` in place of `file` (gzip_static), smaller than what it could compress per request.
const dist = NodePath.join(
  NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))),
  "dist",
);
const TEXT = /\.(html|css|js|json|svg|xml|txt|md|mdx)$/;

for (const entry of NodeFS.readdirSync(dist, { recursive: true, withFileTypes: true })) {
  // The docs have folders with such names too: a redirect from `page.md` is `page.md/index.html`.
  if (!entry.isFile() || !TEXT.test(entry.name)) continue;
  const file = NodePath.join(entry.parentPath, entry.name);
  // Small files too: an upload keeps what is on the server, and nginx would send the `.gz` of a page that is now a forward.
  NodeFS.writeFileSync(`${file}.gz`, NodeZlib.gzipSync(NodeFS.readFileSync(file), { level: 9 }));
}
