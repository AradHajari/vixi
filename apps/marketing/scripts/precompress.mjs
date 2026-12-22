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

for (const name of NodeFS.readdirSync(dist, { recursive: true })) {
  if (!TEXT.test(name)) continue;
  const file = NodePath.join(dist, name);
  const text = NodeFS.readFileSync(file);
  if (text.length > 1000) NodeFS.writeFileSync(`${file}.gz`, NodeZlib.gzipSync(text, { level: 9 }));
}
