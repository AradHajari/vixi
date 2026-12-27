import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import sharp from "sharp";

import { POSTER_WIDTHS, posterFile } from "../src/lib/posters.ts";

// A film `name.mp4` has its poster next to it as `name.jpg`. Pages show smaller copies of it, made here
// and not committed, so that a new poster can never go out with old copies.
const scriptPath = NodeURL.fileURLToPath(import.meta.url);
const publicDir = NodePath.join(NodePath.dirname(NodePath.dirname(scriptPath)), "public");
const changed = (path) => NodeFS.statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

for (const folder of NodeFS.readdirSync(publicDir)) {
  if (!folder.startsWith("vixi-") && folder !== "nightbook") continue;
  const dir = NodePath.join(publicDir, folder);
  const wanted = new Set();
  for (const jpg of NodeFS.readdirSync(dir).filter((file) => file.endsWith(".jpg"))) {
    const name = jpg.slice(0, -".jpg".length);
    const source = NodePath.join(dir, jpg);
    if (!NodeFS.existsSync(NodePath.join(dir, `${name}.mp4`))) continue;
    const newest = Math.max(changed(source), changed(scriptPath));
    for (const width of POSTER_WIDTHS) {
      for (const [format, quality] of [
        ["avif", 55],
        ["webp", 78],
      ]) {
        const target = NodePath.join(dir, posterFile(name, width, format));
        wanted.add(NodePath.basename(target));
        if (changed(target) > newest) continue;
        NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
        const image = sharp(source).resize({ width, withoutEnlargement: true });
        // Whole or not at all: a build that is stopped halfway must not leave a broken picture.
        await image.toFormat(format, { quality }).toFile(`${target}.part`);
        NodeFS.renameSync(`${target}.part`, target);
      }
    }
  }
  const posters = NodePath.join(dir, "posters");
  if (!NodeFS.existsSync(posters)) continue;
  for (const file of NodeFS.readdirSync(posters))
    if (!wanted.has(file)) NodeFS.rmSync(NodePath.join(posters, file));
}
