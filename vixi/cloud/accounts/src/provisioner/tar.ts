/**
 * A minimal ustar archive writer: regular files and their directories, for Docker's
 * `putArchive`. Paths are relative, ASCII and at most 100 bytes (team skill paths are
 * `skills/<name>/SKILL.md` with a validated name).
 */

const BLOCK = 512;

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, "0") + "\0";
}

function header(name: string, size: number, type: "0" | "5", mode: number, mtime: number): Buffer {
  if (Buffer.byteLength(name) > 100) throw new Error(`tar: path too long: ${name}`);
  const h = Buffer.alloc(BLOCK, 0);
  h.write(name, 0, "utf8");
  h.write(octal(mode, 8), 100, "ascii");
  h.write(octal(0, 8), 108, "ascii"); // uid
  h.write(octal(0, 8), 116, "ascii"); // gid
  h.write(octal(size, 12), 124, "ascii");
  h.write(octal(mtime, 12), 136, "ascii");
  h.write("        ", 148, "ascii"); // checksum placeholder
  h.write(type, 156, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(octal(sum, 7) + " ", 148, "ascii");
  return h;
}

export function tarFiles(files: readonly { path: string; content: string }[], dirs: readonly string[] = []): Buffer {
  const mtime = Math.floor(Date.now() / 1000);
  const parts: Buffer[] = [];
  const seen = new Set<string>();
  const addDir = (dir: string) => {
    const segs = dir.split("/").filter(Boolean);
    for (let i = 1; i <= segs.length; i++) {
      const d = `${segs.slice(0, i).join("/")}/`;
      if (seen.has(d)) continue;
      seen.add(d);
      parts.push(header(d, 0, "5", 0o755, mtime));
    }
  };
  for (const d of dirs) addDir(d);
  for (const f of files) {
    if (f.path.startsWith("/") || f.path.split("/").includes("..")) throw new Error(`tar: unsafe path: ${f.path}`);
    addDir(f.path.split("/").slice(0, -1).join("/"));
    const body = Buffer.from(f.content, "utf8");
    parts.push(header(f.path, body.length, "0", 0o644, mtime), body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(parts);
}
